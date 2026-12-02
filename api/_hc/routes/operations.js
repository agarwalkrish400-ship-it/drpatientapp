import { getHcDb } from '../db.js';
import { getHcAuthUser, hasPermission, getClientIp, writeAuditLog } from '../auth.js';
import { isProductionEnv } from '../env.js';
import { resolveClinicId } from './clinic_admin.js';
import {
  createGatewayOrder,
  verifyGatewaySignature,
  verifyRazorpayWebhookSignature,
  isRazorpayConfigured,
} from '../payments_gateway.js';

export default async function operationsRoutes(req, res, subPath) {
  if (!subPath.startsWith('/ops')) return null;

  const { sql } = await getHcDb();
  const ip = getClientIp(req);

  // Razorpay Webhook (signature-authenticated, idempotent)
  if (subPath === '/ops/payments/razorpay-webhook' && req.method === 'POST') {
    const sig = req.headers?.['x-razorpay-signature'];
    const raw = req.rawBody || req.body;
    if (!verifyRazorpayWebhookSignature(raw, sig)) {
      return res.status(403).json({ error: 'Invalid Razorpay webhook signature' });
    }
    const eventType = req.body?.event || 'unknown';
    const payEntity = req.body?.payload?.payment?.entity;
    const eventId = req.headers?.['x-razorpay-event-id'] || payEntity?.id || `${eventType}:${Date.now()}`;

    const inserted = await sql`
      INSERT INTO razorpay_webhook_events (event_id, event_type)
      VALUES (${String(eventId)}, ${String(eventType)})
      ON CONFLICT (event_id) DO NOTHING
      RETURNING event_id
    `;
    if (inserted.length === 0) {
      return res.status(200).json({ ok: true, duplicateIgnored: true });
    }

    if (eventType === 'payment.captured' && payEntity?.notes?.billId && payEntity?.notes?.clinicId) {
      const { billId, clinicId: noteClinicId } = payEntity.notes;
      const refId = payEntity.id;
      const existingPay = await sql`
        SELECT id FROM payments WHERE clinic_id = ${noteClinicId} AND reference_id = ${refId} LIMIT 1
      `;
      if (!existingPay[0]) {
        const [bill] = await sql`SELECT * FROM bills WHERE id = ${billId} AND clinic_id = ${noteClinicId} LIMIT 1`;
        if (bill && Number(bill.balance_amount) > 0) {
          const amt = Math.min(Number(bill.balance_amount), Number(payEntity.amount || 0) / 100);
          const receiptNumber = `RCPT-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;
          await sql`
            INSERT INTO payments (receipt_number, clinic_id, bill_id, patient_id, amount, method, reference_id, status)
            VALUES (${receiptNumber}, ${noteClinicId}, ${billId}, ${bill.patient_id}, ${amt}, 'online_gateway', ${refId}, 'completed')
          `;
          const newPaid = Number(bill.paid_amount || 0) + amt;
          const newBal = Math.max(0, Number(bill.total_amount) - newPaid);
          await sql`
            UPDATE bills SET paid_amount = ${newPaid}, balance_amount = ${newBal}, status = ${newBal === 0 ? 'paid' : 'partial'}, updated_at = NOW()
            WHERE id = ${billId}
          `;
        }
      }
    }
    return res.status(200).json({ ok: true, eventType });
  }

  const authUser = getHcAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Unauthorised' });

  const clinicId = resolveClinicId(req, authUser);
  if (!clinicId) return res.status(403).json({ error: 'Forbidden: clinic access denied' });

  // ── A. TIMETABLE MANAGEMENT ────────────────────────────────────────────
  if (subPath === '/ops/schedules' && req.method === 'GET') {
    const doctorId = req.query?.doctorId || null;
    const rows = doctorId
      ? await sql`
          SELECT ds.*, d.full_name AS doctor_name
          FROM doctor_schedules ds
          JOIN doctors d ON d.id = ds.doctor_id
          WHERE ds.clinic_id = ${clinicId} AND ds.doctor_id = ${doctorId}
          ORDER BY ds.day_of_week ASC, ds.schedule_date ASC, ds.start_time ASC
        `
      : await sql`
          SELECT ds.*, d.full_name AS doctor_name
          FROM doctor_schedules ds
          JOIN doctors d ON d.id = ds.doctor_id
          WHERE ds.clinic_id = ${clinicId}
          ORDER BY d.full_name ASC, ds.day_of_week ASC, ds.start_time ASC
        `;
    return res.status(200).json({ schedules: rows });
  }

  if (subPath === '/ops/schedules' && req.method === 'POST') {
    if (!hasPermission(authUser, 'manage_timetable')) {
      return res.status(403).json({ error: 'Permission denied: manage_timetable required' });
    }
    const {
      doctorId,
      dayOfWeek,
      scheduleDate,
      sessionName = 'Morning',
      startTime = '09:30',
      endTime = '13:30',
      breakStart = null,
      breakEnd = null,
      slotDurationMinutes = 15,
      capacity = 25,
      isLeave = false,
      notes = '',
    } = req.body || {};
    if (!doctorId) return res.status(400).json({ error: 'doctorId is required' });

    const [created] = await sql`
      INSERT INTO doctor_schedules (
        clinic_id, doctor_id, day_of_week, schedule_date, session_name,
        start_time, end_time, break_start, break_end, slot_duration_minutes,
        capacity, is_leave, notes
      ) VALUES (
        ${clinicId}, ${doctorId}, ${dayOfWeek ?? null}, ${scheduleDate || null}, ${sessionName},
        ${startTime}, ${endTime}, ${breakStart}, ${breakEnd}, ${Number(slotDurationMinutes)},
        ${Number(capacity)}, ${Boolean(isLeave)}, ${notes}
      )
      RETURNING *
    `;
    await writeAuditLog(sql, {
      clinicId,
      userId: authUser.userId,
      actorRole: authUser.role,
      action: isLeave ? 'MARK_DOCTOR_LEAVE' : 'UPSERT_TIMETABLE',
      entityType: 'doctor_schedule',
      entityId: created.id,
      updatedValue: { doctorId, dayOfWeek, scheduleDate, startTime, endTime, isLeave },
      ipAddress: ip,
    });
    return res.status(201).json({ schedule: created });
  }

  // ── B. BILLING AND PAYMENTS ────────────────────────────────────────────
  if (subPath === '/ops/bills' && req.method === 'GET') {
    if (!hasPermission(authUser, 'manage_billing') && authUser.role !== 'doctor') {
      return res.status(403).json({ error: 'Permission denied' });
    }
    const bills = await sql`
      SELECT b.*, p.full_name AS patient_name, p.patient_code, p.phone AS patient_phone,
             d.full_name AS doctor_name
      FROM bills b
      JOIN patients p ON p.id = b.patient_id
      LEFT JOIN doctors d ON d.id = b.doctor_id
      WHERE b.clinic_id = ${clinicId}
      ORDER BY b.created_at DESC
      LIMIT 100
    `;
    const payments = await sql`
      SELECT pay.*, b.bill_number, p.full_name AS patient_name
      FROM payments pay
      JOIN bills b ON b.id = pay.bill_id
      JOIN patients p ON p.id = pay.patient_id
      WHERE pay.clinic_id = ${clinicId}
      ORDER BY pay.paid_at DESC
      LIMIT 100
    `;
    return res.status(200).json({ bills, payments });
  }

  if (subPath === '/ops/bills' && req.method === 'POST') {
    if (!hasPermission(authUser, 'manage_billing')) {
      return res.status(403).json({ error: 'Permission denied: manage_billing required' });
    }
    const { patientId, doctorId, appointmentId, lineItems = [], discount = 0, tax = 0 } = req.body || {};
    if (!patientId || !Array.isArray(lineItems) || lineItems.length === 0) {
      return res.status(400).json({ error: 'patientId and lineItems are required' });
    }
    const subtotal = lineItems.reduce((sum, li) => sum + Number(li.amount || 0) * Number(li.qty || 1), 0);
    const totalAmount = Math.max(0, subtotal - Number(discount) + Number(tax));
    const billNumber = `INV-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;

    const [bill] = await sql`
      INSERT INTO bills (
        bill_number, clinic_id, doctor_id, patient_id, appointment_id,
        line_items_json, subtotal, discount, tax, total_amount, paid_amount, balance_amount, status, created_by
      ) VALUES (
        ${billNumber}, ${clinicId}, ${doctorId || null}, ${patientId}, ${appointmentId || null},
        ${JSON.stringify(lineItems)}::jsonb, ${subtotal}, ${Number(discount)}, ${Number(tax)},
        ${totalAmount}, 0, ${totalAmount}, 'unpaid', ${authUser.userId}
      )
      RETURNING *
    `;
    await writeAuditLog(sql, {
      clinicId,
      userId: authUser.userId,
      actorRole: authUser.role,
      action: 'CREATE_BILL',
      entityType: 'bill',
      entityId: bill.id,
      patientId,
      appointmentId: appointmentId || null,
      updatedValue: { billNumber, totalAmount },
      ipAddress: ip,
    });
    return res.status(201).json({ bill });
  }

  if (subPath === '/ops/payments' && req.method === 'POST') {
    if (!hasPermission(authUser, 'manage_billing')) {
      return res.status(403).json({ error: 'Permission denied: manage_billing required' });
    }
    const { billId, amount, method = 'upi', referenceId = '' } = req.body || {};
    if (!billId || !amount || Number(amount) <= 0) {
      return res.status(400).json({ error: 'billId and positive amount are required' });
    }
    const [bill] = await sql`SELECT * FROM bills WHERE id = ${billId} AND clinic_id = ${clinicId} LIMIT 1`;
    if (!bill) return res.status(404).json({ error: 'Bill not found' });

    const payAmt = Number(amount);
    const receiptNumber = `RCPT-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;
    const [payment] = await sql`
      INSERT INTO payments (receipt_number, clinic_id, bill_id, patient_id, amount, method, reference_id, status, recorded_by)
      VALUES (${receiptNumber}, ${clinicId}, ${billId}, ${bill.patient_id}, ${payAmt}, ${method}, ${referenceId || null}, 'completed', ${authUser.userId})
      RETURNING *
    `;

    const newPaid = Number(bill.paid_amount || 0) + payAmt;
    const newBalance = Math.max(0, Number(bill.total_amount) - newPaid);
    const newStatus = newBalance === 0 ? 'paid' : 'partial';
    const [updatedBill] = await sql`
      UPDATE bills SET paid_amount = ${newPaid}, balance_amount = ${newBalance}, status = ${newStatus}, updated_at = NOW()
      WHERE id = ${billId}
      RETURNING *
    `;

    await writeAuditLog(sql, {
      clinicId,
      userId: authUser.userId,
      actorRole: authUser.role,
      action: 'RECORD_PAYMENT',
      entityType: 'payment',
      entityId: payment.id,
      patientId: bill.patient_id,
      updatedValue: { receiptNumber, amount: payAmt, method, billStatus: newStatus },
      ipAddress: ip,
    });
    return res.status(201).json({ payment, bill: updatedBill });
  }

  // Online Payment Gateway (Razorpay live/test when configured, dev sandbox otherwise)
  if (subPath === '/ops/payments/gateway-order' && req.method === 'POST') {
    if (!hasPermission(authUser, 'manage_billing')) {
      return res.status(403).json({ error: 'Permission denied' });
    }
    if (isProductionEnv() && !isRazorpayConfigured()) {
      return res.status(503).json({ error: 'Razorpay credentials are not configured in production' });
    }
    const { billId } = req.body || {};
    if (!billId) return res.status(400).json({ error: 'billId is required' });
    const [bill] = await sql`SELECT * FROM bills WHERE id = ${billId} AND clinic_id = ${clinicId} LIMIT 1`;
    if (!bill) return res.status(404).json({ error: 'Bill not found' });
    const amount = Number(bill.balance_amount ?? bill.total_amount);
    if (amount <= 0) return res.status(400).json({ error: 'Bill has no outstanding balance' });
    const gw = await createGatewayOrder({ amountInr: amount, receipt: bill.bill_number, notes: { clinicId, billId } });
    return res.status(200).json(gw);
  }

  if (subPath === '/ops/payments/gateway-verify' && req.method === 'POST') {
    if (!hasPermission(authUser, 'manage_billing')) {
      return res.status(403).json({ error: 'Permission denied' });
    }
    if (isProductionEnv() && !isRazorpayConfigured()) {
      return res.status(503).json({ error: 'Razorpay credentials are not configured in production' });
    }
    const { billId, orderId, paymentId, signature } = req.body || {};
    if (!billId || !orderId) return res.status(400).json({ error: 'billId and orderId required' });
    if (!verifyGatewaySignature({ orderId, paymentId: paymentId || 'pay_sbx', signature: signature || '' })) {
      return res.status(400).json({ error: 'Payment gateway signature verification failed' });
    }
    const refId = paymentId || orderId;
    const dup = await sql`
      SELECT p.*, b.status AS bill_status FROM payments p
      JOIN bills b ON b.id = p.bill_id
      WHERE p.clinic_id = ${clinicId} AND p.reference_id = ${refId}
      LIMIT 1
    `;
    if (dup[0]) {
      return res.status(200).json({ ok: true, idempotentDuplicate: true, payment: dup[0], bill: { id: billId, status: dup[0].bill_status } });
    }

    const [bill] = await sql`SELECT * FROM bills WHERE id = ${billId} AND clinic_id = ${clinicId} LIMIT 1`;
    if (!bill) return res.status(404).json({ error: 'Bill not found' });
    const payAmt = Number(bill.balance_amount ?? bill.total_amount);
    if (payAmt <= 0 || bill.status === 'paid') {
      return res.status(409).json({ error: 'Bill is already fully paid' });
    }

    const receiptNumber = `RCPT-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;
    const [payment] = await sql`
      INSERT INTO payments (receipt_number, clinic_id, bill_id, patient_id, amount, method, reference_id, status, recorded_by)
      VALUES (${receiptNumber}, ${clinicId}, ${billId}, ${bill.patient_id}, ${payAmt}, 'online_gateway', ${refId}, 'completed', ${authUser.userId})
      RETURNING *
    `;
    const newPaid = Number(bill.paid_amount || 0) + payAmt;
    const newBalance = Math.max(0, Number(bill.total_amount) - newPaid);
    const [updatedBill] = await sql`
      UPDATE bills SET paid_amount = ${newPaid}, balance_amount = ${newBalance}, status = ${newBalance === 0 ? 'paid' : 'partial'}, updated_at = NOW()
      WHERE id = ${billId}
      RETURNING *
    `;
    await writeAuditLog(sql, {
      clinicId,
      userId: authUser.userId,
      actorRole: authUser.role,
      action: 'GATEWAY_PAYMENT_VERIFIED',
      entityType: 'payment',
      entityId: payment.id,
      patientId: bill.patient_id,
      updatedValue: { receiptNumber, refId, amount: payAmt },
      ipAddress: ip,
    });
    return res.status(200).json({ ok: true, payment, bill: updatedBill });
  }

  // Refund Workflow
  if (subPath === '/ops/payments/refund' && req.method === 'POST') {
    if (!hasPermission(authUser, 'manage_billing')) {
      return res.status(403).json({ error: 'Permission denied' });
    }
    const { paymentId, reason = 'Refund authorised by clinic staff' } = req.body || {};
    if (!paymentId) return res.status(400).json({ error: 'paymentId is required' });
    const [pay] = await sql`SELECT * FROM payments WHERE id = ${paymentId} AND clinic_id = ${clinicId} LIMIT 1`;
    if (!pay) return res.status(404).json({ error: 'Payment not found' });
    if (pay.status === 'refunded') return res.status(409).json({ error: 'Payment already refunded' });

    await sql`UPDATE payments SET status = 'refunded' WHERE id = ${paymentId}`;
    const [bill] = await sql`SELECT * FROM bills WHERE id = ${pay.bill_id} LIMIT 1`;
    if (bill) {
      const nextPaid = Math.max(0, Number(bill.paid_amount) - Number(pay.amount));
      const nextBal = Math.max(0, Number(bill.total_amount) - nextPaid);
      await sql`
        UPDATE bills SET paid_amount = ${nextPaid}, balance_amount = ${nextBal}, status = 'refunded', updated_at = NOW()
        WHERE id = ${bill.id}
      `;
    }
    await writeAuditLog(sql, {
      clinicId,
      userId: authUser.userId,
      actorRole: authUser.role,
      action: 'REFUND_PAYMENT',
      entityType: 'payment',
      entityId: paymentId,
      patientId: pay.patient_id,
      updatedValue: { amount: pay.amount, reason },
      ipAddress: ip,
    });
    return res.status(200).json({ ok: true, refundedPaymentId: paymentId });
  }

  // ── C. INVENTORY MANAGEMENT & LOW-STOCK ALERTS ─────────────────────────
  if (subPath === '/ops/inventory' && req.method === 'GET') {
    const items = await sql`
      SELECT ii.*, s.name AS supplier_name
      FROM inventory_items ii
      LEFT JOIN suppliers s ON s.id = ii.supplier_id
      WHERE ii.clinic_id = ${clinicId}
      ORDER BY ii.low_stock_alert DESC, ii.name ASC
    `;
    const txns = await sql`
      SELECT it.*, ii.name AS item_name, ii.sku
      FROM inventory_transactions it
      JOIN inventory_items ii ON ii.id = it.item_id
      WHERE it.clinic_id = ${clinicId}
      ORDER BY it.created_at DESC
      LIMIT 40
    `;
    return res.status(200).json({ items, transactions: txns });
  }

  if (subPath === '/ops/inventory' && req.method === 'POST') {
    if (!hasPermission(authUser, 'manage_inventory')) {
      return res.status(403).json({ error: 'Permission denied: manage_inventory required' });
    }
    const {
      sku,
      name,
      category = 'medical_disposable',
      unit = 'pcs',
      currentStock = 0,
      minStockLevel = 10,
      batchNumber,
      expiryDate,
      unitCost = 0,
      supplierId = null,
    } = req.body || {};
    if (!name) return res.status(400).json({ error: 'Item name is required' });
    const stockNum = Number(currentStock);
    const minNum = Number(minStockLevel);
    const isLow = stockNum <= minNum;

    const [item] = await sql`
      INSERT INTO inventory_items (
        clinic_id, sku, name, category, unit, current_stock, min_stock_level,
        batch_number, expiry_date, unit_cost, supplier_id, low_stock_alert
      ) VALUES (
        ${clinicId}, ${sku || `SKU-${Math.random().toString(36).slice(2, 7).toUpperCase()}`},
        ${name}, ${category}, ${unit}, ${stockNum}, ${minNum},
        ${batchNumber || null}, ${expiryDate || null}, ${Number(unitCost)}, ${supplierId || null}, ${isLow}
      )
      RETURNING *
    `;
    if (isLow) {
      await sql`
        INSERT INTO notifications (clinic_id, channel, title, message, payload_json)
        VALUES (${clinicId}, 'in_app', 'Low Stock Alert', ${`${name} is at ${stockNum} ${unit} (min: ${minNum}).`}, ${JSON.stringify({ itemId: item.id })}::jsonb)
      `;
    }
    return res.status(201).json({ item });
  }

  if (subPath === '/ops/inventory/adjust' && req.method === 'POST') {
    if (!hasPermission(authUser, 'manage_inventory')) {
      return res.status(403).json({ error: 'Permission denied: manage_inventory required' });
    }
    const { itemId, txnType = 'out', quantity, referenceNote = '' } = req.body || {};
    if (!itemId || !quantity || Number(quantity) <= 0) {
      return res.status(400).json({ error: 'itemId and positive quantity are required' });
    }
    const [item] = await sql`SELECT * FROM inventory_items WHERE id = ${itemId} AND clinic_id = ${clinicId} LIMIT 1`;
    if (!item) return res.status(404).json({ error: 'Inventory item not found' });

    const qty = Number(quantity);
    const prevStock = Number(item.current_stock);
    const newStock =
      txnType === 'in'
        ? prevStock + qty
        : txnType === 'adjustment'
        ? qty
        : Math.max(0, prevStock - qty);

    const lowAlert = newStock <= Number(item.min_stock_level);
    const [updated] = await sql`
      UPDATE inventory_items
      SET current_stock = ${newStock}, low_stock_alert = ${lowAlert}, updated_at = NOW()
      WHERE id = ${itemId}
      RETURNING *
    `;
    await sql`
      INSERT INTO inventory_transactions (
        clinic_id, item_id, txn_type, quantity, previous_stock, new_stock, batch_number, reference_note, performed_by
      ) VALUES (
        ${clinicId}, ${itemId}, ${txnType}, ${qty}, ${prevStock}, ${newStock}, ${item.batch_number}, ${referenceNote}, ${authUser.userId}
      )
    `;

    if (lowAlert) {
      await sql`
        INSERT INTO notifications (clinic_id, channel, title, message, payload_json)
        VALUES (
          ${clinicId}, 'in_app', 'Low Stock Alert',
          ${`${item.name} reached minimum stock level: ${newStock} ${item.unit} remaining (min ${item.min_stock_level}).`},
          ${JSON.stringify({ itemId, newStock, minStock: item.min_stock_level })}::jsonb
        )
      `;
    }

    await writeAuditLog(sql, {
      clinicId,
      userId: authUser.userId,
      actorRole: authUser.role,
      action: 'INVENTORY_ADJUSTMENT',
      entityType: 'inventory_item',
      entityId: itemId,
      previousValue: { stock: prevStock, lowStockAlert: item.low_stock_alert },
      updatedValue: { stock: newStock, lowStockAlert: lowAlert, txnType, qty },
      ipAddress: ip,
    });

    return res.status(200).json({ item: updated, lowStockAlertTriggered: lowAlert });
  }

  // ── D. SUPPLIERS & PROCUREMENT (Explicit authorisation required!) ──────
  if (subPath === '/ops/suppliers' && req.method === 'GET') {
    const suppliers = await sql`SELECT * FROM suppliers WHERE clinic_id = ${clinicId} ORDER BY name ASC`;
    return res.status(200).json({ suppliers });
  }

  if (subPath === '/ops/suppliers' && req.method === 'POST') {
    if (!hasPermission(authUser, 'manage_procurement')) {
      return res.status(403).json({ error: 'Permission denied' });
    }
    const { name, contactPerson, phone, email, gstNumber, address, categories = [], paymentTerms } = req.body || {};
    if (!name) return res.status(400).json({ error: 'Supplier name is required' });
    const [supplier] = await sql`
      INSERT INTO suppliers (clinic_id, name, contact_person, phone, email, gst_number, address, categories_json, payment_terms)
      VALUES (${clinicId}, ${name}, ${contactPerson || null}, ${phone || null}, ${email || null}, ${gstNumber || null}, ${address || null}, ${JSON.stringify(categories)}::jsonb, ${paymentTerms || null})
      RETURNING *
    `;
    return res.status(201).json({ supplier });
  }

  if (subPath === '/ops/purchase-orders' && req.method === 'GET') {
    const pos = await sql`
      SELECT po.*, s.name AS supplier_name,
             COALESCE(json_agg(poi.*) FILTER (WHERE poi.id IS NOT NULL), '[]') AS items
      FROM purchase_orders po
      LEFT JOIN suppliers s ON s.id = po.supplier_id
      LEFT JOIN purchase_order_items poi ON poi.po_id = po.id
      WHERE po.clinic_id = ${clinicId}
      GROUP BY po.id, s.name
      ORDER BY po.created_at DESC
    `;
    return res.status(200).json({ purchaseOrders: pos });
  }

  if (subPath === '/ops/purchase-orders' && req.method === 'POST') {
    if (!hasPermission(authUser, 'manage_procurement')) {
      return res.status(403).json({ error: 'Permission denied' });
    }
    const { supplierId, items = [], quotations = [], notes = '' } = req.body || {};
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'At least one purchase order item is required' });
    }
    const total = items.reduce((s, i) => s + Number(i.quantity || 1) * Number(i.unitPrice || 0), 0);
    const poNumber = `PO-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;

    const [po] = await sql`
      INSERT INTO purchase_orders (po_number, clinic_id, supplier_id, status, quotations_json, total_amount, notes, created_by)
      VALUES (${poNumber}, ${clinicId}, ${supplierId || null}, 'draft', ${JSON.stringify(quotations)}::jsonb, ${total}, ${notes}, ${authUser.userId})
      RETURNING *
    `;
    for (const item of items) {
      await sql`
        INSERT INTO purchase_order_items (po_id, inventory_item_id, item_name, quantity, unit_price, total_price)
        VALUES (${po.id}, ${item.inventoryItemId || null}, ${item.itemName}, ${Number(item.quantity)}, ${Number(item.unitPrice || 0)}, ${Number(item.quantity) * Number(item.unitPrice || 0)})
      `;
    }
    return res.status(201).json({ purchaseOrder: po });
  }

  if (subPath === '/ops/purchase-orders' && req.method === 'PATCH') {
    if (!hasPermission(authUser, 'manage_procurement')) {
      return res.status(403).json({ error: 'Permission denied' });
    }
    const { poId, status, explicitAuthorisation } = req.body || {};
    if (!poId || !status) return res.status(400).json({ error: 'poId and status required' });
    const [po] = await sql`SELECT * FROM purchase_orders WHERE id = ${poId} AND clinic_id = ${clinicId} LIMIT 1`;
    if (!po) return res.status(404).json({ error: 'Purchase order not found' });

    if (status === 'ordered' && !explicitAuthorisation) {
      return res.status(400).json({ error: 'Explicit staff/admin authorisation is required before placing a purchase order' });
    }

    const [updated] = await sql`
      UPDATE purchase_orders
      SET status = ${status},
          authorised_by = ${status === 'approved' || status === 'ordered' ? authUser.userId : po.authorised_by},
          ordered_at = ${status === 'ordered' ? new Date().toISOString() : po.ordered_at},
          received_at = ${status === 'received' ? new Date().toISOString() : po.received_at},
          updated_at = NOW()
      WHERE id = ${poId}
      RETURNING *
    `;

    // If marked received, increment linked inventory items
    if (status === 'received' && po.status !== 'received') {
      const poItems = await sql`SELECT * FROM purchase_order_items WHERE po_id = ${poId}`;
      for (const poi of poItems) {
        if (poi.inventory_item_id) {
          const [inv] = await sql`SELECT * FROM inventory_items WHERE id = ${poi.inventory_item_id} LIMIT 1`;
          if (inv) {
            const nextStock = Number(inv.current_stock) + Number(poi.quantity);
            await sql`
              UPDATE inventory_items
              SET current_stock = ${nextStock}, low_stock_alert = ${nextStock <= Number(inv.min_stock_level)}, updated_at = NOW()
              WHERE id = ${inv.id}
            `;
            await sql`
              INSERT INTO inventory_transactions (clinic_id, item_id, txn_type, quantity, previous_stock, new_stock, reference_note, performed_by)
              VALUES (${clinicId}, ${inv.id}, 'in', ${poi.quantity}, ${inv.current_stock}, ${nextStock}, ${`PO ${po.po_number} received`}, ${authUser.userId})
            `;
          }
        }
      }
    }

    return res.status(200).json({ purchaseOrder: updated });
  }

  // ── E/F/G/H. EXPENSES, ATTENDANCE, CLINIC DOCS, TASKS, FOLLOW-UPS ──────
  if (subPath === '/ops/expenses' && req.method === 'GET') {
    const expenses = await sql`SELECT * FROM clinic_expenses WHERE clinic_id = ${clinicId} ORDER BY expense_date DESC, created_at DESC LIMIT 100`;
    return res.status(200).json({ expenses });
  }

  if (subPath === '/ops/expenses' && req.method === 'POST') {
    if (!hasPermission(authUser, 'manage_expenses') && authUser.role !== 'clinic_admin') {
      return res.status(403).json({ error: 'Permission denied' });
    }
    const { category, description, amount, expenseDate, vendorName, paymentMethod = 'upi', invoiceRef } = req.body || {};
    if (!category || !description || !amount) {
      return res.status(400).json({ error: 'category, description, and amount are required' });
    }
    const [expense] = await sql`
      INSERT INTO clinic_expenses (clinic_id, category, description, amount, expense_date, vendor_name, payment_method, invoice_ref, recorded_by)
      VALUES (${clinicId}, ${category}, ${description}, ${Number(amount)}, ${expenseDate || new Date().toISOString().slice(0, 10)}, ${vendorName || null}, ${paymentMethod}, ${invoiceRef || null}, ${authUser.userId})
      RETURNING *
    `;
    return res.status(201).json({ expense });
  }

  if (subPath === '/ops/attendance' && req.method === 'GET') {
    const date = req.query?.date || new Date().toISOString().slice(0, 10);
    const rows = await sql`
      SELECT sa.*, s.full_name, s.designation, s.staff_code
      FROM staff_attendance sa
      JOIN staff s ON s.id = sa.staff_id
      WHERE sa.clinic_id = ${clinicId} AND sa.attendance_date = ${date}
      ORDER BY s.full_name ASC
    `;
    return res.status(200).json({ date, attendance: rows });
  }

  if (subPath === '/ops/attendance' && req.method === 'POST') {
    const { staffId, attendanceDate, status = 'present', checkInTime, checkOutTime, notes } = req.body || {};
    if (!staffId) return res.status(400).json({ error: 'staffId is required' });
    const d = attendanceDate || new Date().toISOString().slice(0, 10);
    const [row] = await sql`
      INSERT INTO staff_attendance (clinic_id, staff_id, attendance_date, status, check_in_time, check_out_time, notes, marked_by)
      VALUES (${clinicId}, ${staffId}, ${d}, ${status}, ${checkInTime || null}, ${checkOutTime || null}, ${notes || null}, ${authUser.userId})
      ON CONFLICT (clinic_id, staff_id, attendance_date)
      DO UPDATE SET status = ${status}, check_in_time = COALESCE(${checkInTime || null}, staff_attendance.check_in_time),
                    check_out_time = COALESCE(${checkOutTime || null}, staff_attendance.check_out_time),
                    notes = COALESCE(${notes || null}, staff_attendance.notes)
      RETURNING *
    `;
    return res.status(200).json({ attendance: row });
  }

  if (subPath === '/ops/clinic-docs' && req.method === 'GET') {
    const docs = await sql`SELECT * FROM clinic_documents WHERE clinic_id = ${clinicId} ORDER BY created_at DESC`;
    const visible = docs.filter((d) => authUser.role === 'clinic_admin' || (d.allowed_roles_json || []).includes(authUser.role));
    return res.status(200).json({ documents: visible });
  }

  if (subPath === '/ops/clinic-docs' && req.method === 'POST') {
    const { category, title, fileName, fileDataUrl, expiryDate, allowedRoles = ['clinic_admin', 'operations_staff'] } = req.body || {};
    if (!category || !title || !fileName) return res.status(400).json({ error: 'category, title, fileName required' });
    const [doc] = await sql`
      INSERT INTO clinic_documents (clinic_id, category, title, file_name, file_data_url, expiry_date, allowed_roles_json, uploaded_by)
      VALUES (${clinicId}, ${category}, ${title}, ${fileName}, ${fileDataUrl || null}, ${expiryDate || null}, ${JSON.stringify(allowedRoles)}::jsonb, ${authUser.userId})
      RETURNING *
    `;
    return res.status(201).json({ document: doc });
  }

  if (subPath === '/ops/tasks' && req.method === 'GET') {
    const tasks = await sql`
      SELECT t.*, u.full_name AS assigned_to_name, p.full_name AS patient_name
      FROM tasks t
      LEFT JOIN hc_users u ON u.id = t.assigned_to_user_id
      LEFT JOIN patients p ON p.id = t.related_patient_id
      WHERE t.clinic_id = ${clinicId}
      ORDER BY CASE WHEN t.status = 'completed' THEN 1 ELSE 0 END, t.due_date ASC, t.created_at DESC
    `;
    return res.status(200).json({ tasks });
  }

  if (subPath === '/ops/tasks' && req.method === 'POST') {
    const { title, description, category = 'general', dueDate, priority = 'medium', assignedToUserId, relatedPatientId } = req.body || {};
    if (!title) return res.status(400).json({ error: 'Task title is required' });
    const [task] = await sql`
      INSERT INTO tasks (clinic_id, assigned_to_user_id, related_patient_id, category, title, description, due_date, priority, created_by)
      VALUES (${clinicId}, ${assignedToUserId || null}, ${relatedPatientId || null}, ${category}, ${title}, ${description || null}, ${dueDate || new Date().toISOString().slice(0, 10)}, ${priority}, ${authUser.userId})
      RETURNING *
    `;
    return res.status(201).json({ task });
  }

  if (subPath === '/ops/tasks' && req.method === 'PATCH') {
    const { taskId, status } = req.body || {};
    if (!taskId || !status) return res.status(400).json({ error: 'taskId and status required' });
    const [updated] = await sql`
      UPDATE tasks
      SET status = ${status}, completed_at = ${status === 'completed' ? new Date().toISOString() : null}, updated_at = NOW()
      WHERE id = ${taskId} AND clinic_id = ${clinicId}
      RETURNING *
    `;
    return res.status(200).json({ task: updated });
  }

  if (subPath === '/ops/follow-ups' && req.method === 'GET') {
    const rows = await sql`
      SELECT f.*, p.full_name AS patient_name, p.phone AS patient_phone, d.full_name AS doctor_name
      FROM follow_ups f
      JOIN patients p ON p.id = f.patient_id
      JOIN doctors d ON d.id = f.doctor_id
      WHERE f.clinic_id = ${clinicId}
      ORDER BY f.due_date ASC
    `;
    return res.status(200).json({ followUps: rows });
  }

  // Phase 6: Diagnostic Orders
  if (subPath === '/ops/diagnostics' && req.method === 'GET') {
    const orders = await sql`
      SELECT do2.*, p.full_name AS patient_name, p.patient_code, d.full_name AS doctor_name
      FROM diagnostic_orders do2
      JOIN patients p ON p.id = do2.patient_id
      LEFT JOIN doctors d ON d.id = do2.doctor_id
      WHERE do2.clinic_id = ${clinicId}
      ORDER BY do2.created_at DESC
      LIMIT 60
    `;
    return res.status(200).json({ diagnosticOrders: orders });
  }

  if (subPath === '/ops/diagnostics' && req.method === 'POST') {
    const { patientId, doctorId, testName, modality = 'pathology', branchId } = req.body || {};
    if (!patientId || !testName) return res.status(400).json({ error: 'patientId and testName required' });
    const orderNumber = `LAB-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;
    const [order] = await sql`
      INSERT INTO diagnostic_orders (order_number, clinic_id, branch_id, patient_id, doctor_id, test_name, modality, created_by)
      VALUES (${orderNumber}, ${clinicId}, ${branchId || null}, ${patientId}, ${doctorId || authUser.doctorId || null}, ${testName}, ${modality}, ${authUser.userId})
      RETURNING *
    `;
    return res.status(201).json({ diagnosticOrder: order });
  }

  if (subPath === '/ops/diagnostics' && req.method === 'PATCH') {
    const { orderId, sampleStatus, reportSummary } = req.body || {};
    if (!orderId || !sampleStatus) return res.status(400).json({ error: 'orderId and sampleStatus required' });
    const [updated] = await sql`
      UPDATE diagnostic_orders
      SET sample_status = ${sampleStatus}, report_summary = COALESCE(${reportSummary || null}, report_summary), updated_at = NOW()
      WHERE id = ${orderId} AND clinic_id = ${clinicId}
      RETURNING *
    `;
    return res.status(200).json({ diagnosticOrder: updated });
  }

  return null;
}
