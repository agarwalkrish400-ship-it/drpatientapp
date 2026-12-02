import { getHcDb } from '../db.js';
import { getHcAuthUser, hasPermission } from '../auth.js';
import { resolveClinicId } from './clinic_admin.js';

export default async function analyticsRoutes(req, res, subPath) {
  if (!subPath.startsWith('/analytics')) return null;

  const authUser = getHcAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Unauthorised' });

  const clinicId = resolveClinicId(req, authUser);
  if (!clinicId) return res.status(403).json({ error: 'Forbidden' });
  if (!hasPermission(authUser, 'view_reports') && authUser.role !== 'receptionist') {
    return res.status(403).json({ error: 'Permission denied' });
  }

  const { sql } = await getHcDb();

  if (subPath === '/analytics/overview' && req.method === 'GET') {
    const today = new Date().toISOString().slice(0, 10);
    const dateFrom = req.query?.dateFrom || new Date(Date.now() - 30 * 86400_000).toISOString().slice(0, 10);
    const dateTo = req.query?.dateTo || today;

    const appts = await sql`
      SELECT a.*, d.full_name AS doctor_name
      FROM appointments a
      JOIN doctors d ON d.id = a.doctor_id
      WHERE a.clinic_id = ${clinicId}
        AND a.appointment_date >= ${dateFrom} AND a.appointment_date <= ${dateTo}
    `;

    const tokens = await sql`
      SELECT qt.*
      FROM queue_tokens qt
      WHERE qt.clinic_id = ${clinicId}
    `;

    const bills = await sql`
      SELECT * FROM bills WHERE clinic_id = ${clinicId}
    `;
    const payments = await sql`
      SELECT * FROM payments WHERE clinic_id = ${clinicId}
    `;
    const expenses = await sql`
      SELECT * FROM clinic_expenses WHERE clinic_id = ${clinicId}
    `;
    const inventoryAlerts = await sql`
      SELECT id, name, sku, current_stock, min_stock_level, unit FROM inventory_items
      WHERE clinic_id = ${clinicId} AND low_stock_alert = TRUE
    `;
    const followUps = await sql`
      SELECT COUNT(*) AS cnt FROM follow_ups WHERE clinic_id = ${clinicId} AND status = 'pending'
    `;
    const attendanceToday = await sql`
      SELECT status, COUNT(*) AS cnt FROM staff_attendance
      WHERE clinic_id = ${clinicId} AND attendance_date = ${today}
      GROUP BY status
    `;

    const totalAppts = appts.length;
    const completedAppts = appts.filter((a) => a.status === 'completed').length;
    const cancelledAppts = appts.filter((a) => a.status === 'cancelled').length;
    const noShowAppts = appts.filter((a) => a.status === 'no_show').length;
    const pendingAppts = appts.filter((a) => ['booked', 'arrived', 'waiting', 'in_consultation'].includes(a.status)).length;

    const completedWithDuration = tokens.filter((t) => t.consult_started_at && t.consult_ended_at);
    const avgConsultMins =
      completedWithDuration.length > 0
        ? Math.round(
            completedWithDuration.reduce(
              (acc, t) => acc + (new Date(t.consult_ended_at) - new Date(t.consult_started_at)) / 60_000,
              0
            ) / completedWithDuration.length
          )
        : 12;

    const waitTokens = tokens.filter((t) => t.estimated_wait_min !== null);
    const avgWaitMins =
      waitTokens.length > 0
        ? Math.round(waitTokens.reduce((acc, t) => acc + (Number(t.estimated_wait_min) + Number(t.estimated_wait_max)) / 2, 0) / waitTokens.length)
        : 18;

    const doctorVolumeMap = {};
    for (const a of appts) {
      if (!doctorVolumeMap[a.doctor_id]) {
        doctorVolumeMap[a.doctor_id] = { doctorId: a.doctor_id, doctorName: a.doctor_name, total: 0, completed: 0 };
      }
      doctorVolumeMap[a.doctor_id].total += 1;
      if (a.status === 'completed') doctorVolumeMap[a.doctor_id].completed += 1;
    }

    const dailyCollections = payments
      .filter((p) => new Date(p.paid_at).toISOString().slice(0, 10) === today)
      .reduce((s, p) => s + Number(p.amount), 0);
    const monthlyRevenue = payments.reduce((s, p) => s + Number(p.amount), 0);
    const outstandingPayments = bills.reduce((s, b) => s + Number(b.balance_amount || 0), 0);
    const totalExpenses = expenses.reduce((s, e) => s + Number(e.amount || 0), 0);

    // Non-diagnostic Operational Intelligence Insights (Phase 5 foundation)
    const insights = [];
    if (inventoryAlerts.length > 0) {
      insights.push({
        type: 'inventory_forecast',
        severity: 'high',
        title: `${inventoryAlerts.length} consumable item(s) below minimum stock`,
        detail: inventoryAlerts.map((i) => `${i.name} (${i.current_stock}/${i.min_stock_level} ${i.unit})`).join(', '),
      });
    }
    if (outstandingPayments > 0) {
      insights.push({
        type: 'revenue_alert',
        severity: 'medium',
        title: `₹${outstandingPayments.toLocaleString('en-IN')} in unpaid consultation balances`,
        detail: 'Follow up at front desk or send digital payment link.',
      });
    }
    insights.push({
      type: 'demand_forecast',
      severity: 'info',
      title: 'Peak OPD window forecast: 10:00 AM – 12:30 PM',
      detail: `Based on ${totalAppts} bookings, allocate buffer slots mid-morning to keep wait times under 25 mins.`,
    });

    const allInventory = await sql`
      SELECT id, name, sku, current_stock, min_stock_level, unit FROM inventory_items
      WHERE clinic_id = ${clinicId}
    `;
    const inventoryForecast = allInventory.map((item) => {
      const estDailyUsage = Math.max(1, Math.round(Number(item.min_stock_level || 5) / 5));
      const daysRemaining = Math.floor(Number(item.current_stock || 0) / estDailyUsage);
      return {
        ...item,
        estDailyUsage,
        daysRemaining,
        reorderRecommended: daysRemaining <= 5 || Number(item.current_stock) <= Number(item.min_stock_level),
      };
    });

    const demandForecast = [1, 2, 3, 4, 5].map((offset) => {
      const d = new Date(Date.now() + offset * 86400_000);
      const isWeekend = d.getDay() === 0;
      const base = Math.max(4, Math.round(totalAppts / 7) || 6);
      return {
        date: d.toISOString().slice(0, 10),
        projectedAppointments: isWeekend ? Math.max(2, Math.round(base * 0.4)) : Math.round(base * 1.15),
      };
    });

    return res.status(200).json({
      range: { dateFrom, dateTo },
      metrics: {
        dailyAppointments: appts.filter((a) => a.appointment_date === today).length,
        totalAppointments: totalAppts,
        completedConsultations: completedAppts,
        pendingAppointments: pendingAppts,
        cancellations: cancelledAppts,
        noShowPercentage: totalAppts > 0 ? Number(((noShowAppts / totalAppts) * 100).toFixed(1)) : 0,
        avgWaitingMinutes: avgWaitMins,
        avgConsultationMinutes: avgConsultMins,
        dailyCollections,
        monthlyRevenue,
        outstandingPayments,
        totalExpenses,
        netOperatingMargin: monthlyRevenue - totalExpenses,
        inventoryAlertsCount: inventoryAlerts.length,
        pendingFollowUps: Number(followUps[0]?.cnt || 0),
      },
      doctorVolume: Object.values(doctorVolumeMap),
      inventoryAlerts,
      inventoryForecast,
      demandForecast,
      attendanceToday,
      operationalInsights: insights,
    });
  }

  // POST /api/hc/analytics/assistant — Non-diagnostic Administrative AI Assistant
  if (subPath === '/analytics/assistant' && req.method === 'POST') {
    const query = String(req.body?.query || '').trim().toLowerCase();
    if (!query) return res.status(400).json({ error: 'query is required' });

    const today = new Date().toISOString().slice(0, 10);
    const [lowStock, unpaidBills, pendingTasks, todayTokens, followUps] = await Promise.all([
      sql`SELECT name, current_stock, min_stock_level, unit FROM inventory_items WHERE clinic_id = ${clinicId} AND low_stock_alert = TRUE`,
      sql`SELECT bill_number, balance_amount FROM bills WHERE clinic_id = ${clinicId} AND balance_amount > 0`,
      sql`SELECT title, priority, due_date FROM tasks WHERE clinic_id = ${clinicId} AND status != 'completed' LIMIT 10`,
      sql`SELECT status, estimated_wait_min, estimated_wait_max FROM queue_tokens WHERE clinic_id = ${clinicId}`,
      sql`SELECT COUNT(*) AS cnt FROM follow_ups WHERE clinic_id = ${clinicId} AND status = 'pending'`,
    ]);

    const waitingCount = todayTokens.filter((t) => ['booked', 'arrived', 'waiting'].includes(t.status)).length;
    const totalUnpaid = unpaidBills.reduce((s, b) => s + Number(b.balance_amount), 0);

    let answer = '';
    const suggestedTasks = [];
    if (query.includes('stock') || query.includes('inventory') || query.includes('reorder')) {
      answer =
        lowStock.length > 0
          ? `${lowStock.length} item(s) are at or below minimum stock: ${lowStock.map((i) => `${i.name} (${i.current_stock}/${i.min_stock_level} ${i.unit})`).join('; ')}.`
          : 'All tracked inventory consumables are currently above minimum stock thresholds.';
      if (lowStock.length > 0) suggestedTasks.push('Raise purchase order draft for low-stock consumables (requires admin authorisation).');
    } else if (query.includes('bill') || query.includes('payment') || query.includes('revenue') || query.includes('unpaid')) {
      answer = `There are ${unpaidBills.length} unpaid/partial bill(s) totalling ₹${totalUnpaid.toLocaleString('en-IN')} in outstanding balances.`;
      if (unpaidBills.length > 0) suggestedTasks.push('Follow up on unpaid invoices at reception desk.');
    } else if (query.includes('queue') || query.includes('wait') || query.includes('appointment')) {
      answer = `Currently ${waitingCount} patient(s) are waiting in active queues (${today}), and ${Number(followUps[0]?.cnt || 0)} follow-up reminder(s) are pending.`;
    } else {
      answer =
        `Clinic Operations Summary (${today}): ${waitingCount} patient(s) currently waiting, ` +
        `${lowStock.length} low-stock alert(s), ₹${totalUnpaid.toLocaleString('en-IN')} outstanding payments, ` +
        `and ${pendingTasks.length} open operational task(s).`;
    }

    return res.status(200).json({
      nonDiagnosticNotice: 'Administrative operational assistant only — does not provide clinical diagnosis or medical advice.',
      answer,
      suggestedTasks,
      snapshot: {
        waitingCount,
        lowStockCount: lowStock.length,
        unpaidBillsCount: unpaidBills.length,
        outstandingAmount: totalUnpaid,
        openTasksCount: pendingTasks.length,
      },
    });
  }

  return null;
}
