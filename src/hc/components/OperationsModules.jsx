import React, { useState, useEffect } from 'react';
import * as XLSX from 'xlsx';
import {
  Receipt,
  Package,
  Truck,
  Users,
  Calendar,
  CheckSquare,
  BarChart3,
  Settings,
  AlertTriangle,
  Download,
  Printer,
  MessageSquare,
  Send,
  QrCode,
  FlaskConical,
} from 'lucide-react';
import { hcFetch } from '../apiClient.js';

function SimpleQrSvg({ value }) {
  // Deterministic visual QR-style matrix for clinic/doctor booking URLs
  const seed = Array.from(String(value || 'clinicos')).reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 997, 7);
  const cells = [];
  for (let r = 0; r < 11; r++) {
    for (let c = 0; c < 11; c++) {
      const corner = (r < 3 && c < 3) || (r < 3 && c > 7) || (r > 7 && c < 3);
      const on = corner || ((r * 13 + c * 7 + seed) % 3 === 0);
      if (on) cells.push(<rect key={`${r}-${c}`} x={c * 6 + 4} y={r * 6 + 4} width="5" height="5" fill="#0F172A" rx="1" />);
    }
  }
  return (
    <svg width="74" height="74" viewBox="0 0 74 74" className="bg-white border border-slate-200 rounded-lg p-1 shrink-0">
      {cells}
    </svg>
  );
}

export default function OperationsModules({ activeModule, user, clinicInfo, onNavigate }) {
  const [data, setData] = useState({});
  const [patients, setPatients] = useState([]);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  // Forms
  const [billForm, setBillForm] = useState({ patientId: '', label: 'Consultation Fee', amount: 700 });
  const [payForm, setPayForm] = useState({ billId: '', amount: '', method: 'upi', referenceId: '' });
  const [invForm, setInvForm] = useState({ name: '', category: 'gloves', unit: 'boxes', currentStock: 20, minStockLevel: 10, batchNumber: '', expiryDate: '', unitCost: 250 });
  const [supForm, setSupForm] = useState({ name: '', contactPerson: '', phone: '', email: '', paymentTerms: 'Net 15 days' });
  const [poForm, setPoForm] = useState({ supplierId: '', inventoryItemId: '', itemName: '', quantity: 10, unitPrice: 200 });
  const [expForm, setExpForm] = useState({ category: 'consumables', description: '', amount: '', vendorName: '' });
  const [schedForm, setSchedForm] = useState({ doctorId: clinicInfo?.doctors?.[0]?.id || '', dayOfWeek: 1, startTime: '09:30', endTime: '13:30', breakStart: '11:30', breakEnd: '11:45', isLeave: false });
  const [taskForm, setTaskForm] = useState({ title: '', category: 'follow_up_call', priority: 'medium', dueDate: new Date().toISOString().slice(0, 10) });
  const [staffForm, setStaffForm] = useState({ fullName: '', email: '', phone: '', roleType: 'receptionist', password: '' });

  // WhatsApp simulator & Admin AI Assistant state
  const [waTarget, setWaTarget] = useState(clinicInfo?.integrations?.[0]?.display_phone_number || '+919820112210');
  const [waFrom, setWaFrom] = useState('+919820778899');
  const [waInput, setWaInput] = useState('Hello, I want an appointment');
  const [waChat, setWaChat] = useState([]);
  const [aiQuery, setAiQuery] = useState('Give me today clinic operations summary');
  const [aiReply, setAiReply] = useState(null);
  const [branchName, setBranchName] = useState('');
  const [branchAddress, setBranchAddress] = useState('');
  const [diagForm, setDiagForm] = useState({ patientId: '', testName: '', modality: 'pathology' });

  async function loadModule() {
    setErr('');
    try {
      const ptRes = await hcFetch('/patients').catch(() => ({ patients: [] }));
      setPatients(ptRes.patients || []);
      if (!billForm.patientId && ptRes.patients?.[0]) {
        setBillForm((f) => ({ ...f, patientId: ptRes.patients[0].id }));
      }
      if (!diagForm.patientId && ptRes.patients?.[0]) {
        setDiagForm((f) => ({ ...f, patientId: ptRes.patients[0].id }));
      }

      if (activeModule === 'visit_packs') {
        const res = await hcFetch('/visit-packs');
        setData(res);
      } else if (activeModule === 'diagnostics') {
        const res = await hcFetch('/ops/diagnostics');
        setData(res);
      } else if (activeModule === 'billing') {
        const res = await hcFetch('/ops/bills');
        setData(res);
      } else if (activeModule === 'inventory') {
        const res = await hcFetch('/ops/inventory');
        setData(res);
      } else if (activeModule === 'procurement') {
        const [sRes, pRes, iRes] = await Promise.all([
          hcFetch('/ops/suppliers'),
          hcFetch('/ops/purchase-orders'),
          hcFetch('/ops/inventory'),
        ]);
        setData({ suppliers: sRes.suppliers, purchaseOrders: pRes.purchaseOrders, inventory: iRes.items });
      } else if (activeModule === 'staff') {
        const [cRes, aRes] = await Promise.all([hcFetch('/clinic/overview'), hcFetch('/ops/attendance')]);
        setData({ ...cRes, attendance: aRes.attendance });
      } else if (activeModule === 'timetable') {
        const res = await hcFetch('/ops/schedules');
        setData(res);
      } else if (activeModule === 'tasks') {
        const [tRes, fRes, eRes] = await Promise.all([
          hcFetch('/ops/tasks'),
          hcFetch('/ops/follow-ups'),
          hcFetch('/ops/expenses'),
        ]);
        setData({ tasks: tRes.tasks, followUps: fRes.followUps, expenses: eRes.expenses });
      } else if (activeModule === 'reports') {
        const res = await hcFetch('/analytics/overview');
        setData(res);
      } else if (activeModule === 'settings') {
        const [cRes, wRes, alRes] = await Promise.all([
          hcFetch('/clinic/overview'),
          hcFetch('/whatsapp/messages'),
          hcFetch('/clinic/audit-logs'),
        ]);
        setData({ ...cRes, waMessages: wRes.messages, auditLogs: alRes.auditLogs });
      }
    } catch (e) {
      setErr(e.message);
    }
  }

  useEffect(() => {
    loadModule();
  }, [activeModule]);

  async function createBill(e) {
    e.preventDefault();
    const res = await hcFetch('/ops/bills', {
      method: 'POST',
      body: { patientId: billForm.patientId, lineItems: [{ label: billForm.label, amount: Number(billForm.amount) }] },
    });
    setMsg(`Invoice ${res.bill.bill_number} created.`);
    loadModule();
  }

  async function recordPayment(e) {
    e.preventDefault();
    const res = await hcFetch('/ops/payments', {
      method: 'POST',
      body: { ...payForm, amount: Number(payForm.amount) },
    });
    setMsg(`Receipt ${res.payment.receipt_number} recorded (${res.bill.status}).`);
    setPayForm({ billId: '', amount: '', method: 'upi', referenceId: '' });
    loadModule();
  }

  async function createInventoryItem(e) {
    e.preventDefault();
    await hcFetch('/ops/inventory', { method: 'POST', body: invForm });
    setMsg('Inventory item created.');
    setInvForm({ name: '', category: 'gloves', unit: 'boxes', currentStock: 20, minStockLevel: 10, batchNumber: '', expiryDate: '', unitCost: 250 });
    loadModule();
  }

  async function adjustInventory(itemId, txnType, quantity) {
    const res = await hcFetch('/ops/inventory/adjust', {
      method: 'POST',
      body: { itemId, txnType, quantity, referenceNote: `Manual ${txnType}` },
    });
    if (res.lowStockAlertTriggered) {
      setMsg(`Low-stock alert triggered for ${res.item.name} (${res.item.current_stock} remaining)!`);
    } else {
      setMsg(`Stock updated: ${res.item.name} -> ${res.item.current_stock} ${res.item.unit}`);
    }
    loadModule();
  }

  async function addSupplier(e) {
    e.preventDefault();
    await hcFetch('/ops/suppliers', { method: 'POST', body: supForm });
    setMsg('Supplier added.');
    setSupForm({ name: '', contactPerson: '', phone: '', email: '', paymentTerms: 'Net 15 days' });
    loadModule();
  }

  async function createPo(e) {
    e.preventDefault();
    await hcFetch('/ops/purchase-orders', {
      method: 'POST',
      body: {
        supplierId: poForm.supplierId || null,
        items: [{ inventoryItemId: poForm.inventoryItemId || null, itemName: poForm.itemName, quantity: Number(poForm.quantity), unitPrice: Number(poForm.unitPrice) }],
      },
    });
    setMsg('Purchase order draft created (requires explicit authorisation before ordering).');
    loadModule();
  }

  async function updatePo(poId, status) {
    await hcFetch('/ops/purchase-orders', {
      method: 'PATCH',
      body: { poId, status, explicitAuthorisation: status === 'ordered' },
    });
    setMsg(`PO updated to ${status}.`);
    loadModule();
  }

  async function sendWaSim(e) {
    e.preventDefault();
    if (!waInput.trim()) return;
    const text = waInput;
    setWaChat((c) => [...c, { from: 'patient', text }]);
    setWaInput('');
    const res = await hcFetch('/whatsapp/simulate', {
      method: 'POST',
      body: { toNumber: waTarget, fromPhone: waFrom, messageText: text },
    });
    setWaChat((c) => [...c, { from: 'bot', text: res.reply }]);
    loadModule();
  }

  function exportExcelReport() {
    const rows = [
      { Metric: 'Daily Appointments', Value: data?.metrics?.dailyAppointments },
      { Metric: 'Completed Consultations', Value: data?.metrics?.completedConsultations },
      { Metric: 'Pending Appointments', Value: data?.metrics?.pendingAppointments },
      { Metric: 'Cancellations', Value: data?.metrics?.cancellations },
      { Metric: 'No-Show %', Value: data?.metrics?.noShowPercentage },
      { Metric: 'Average Wait (min)', Value: data?.metrics?.avgWaitingMinutes },
      { Metric: 'Average Consult (min)', Value: data?.metrics?.avgConsultationMinutes },
      { Metric: 'Daily Collections (INR)', Value: data?.metrics?.dailyCollections },
      { Metric: 'Monthly Revenue (INR)', Value: data?.metrics?.monthlyRevenue },
      { Metric: 'Outstanding Payments (INR)', Value: data?.metrics?.outstandingPayments },
      { Metric: 'Total Expenses (INR)', Value: data?.metrics?.totalExpenses },
    ];
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Clinic Analytics');
    XLSX.writeFile(wb, `clinicos_report_${new Date().toISOString().slice(0, 10)}.xlsx`);
  }

  return (
    <div className="space-y-6">
      {msg && <div className="p-3 rounded-lg bg-teal-50 border border-teal-200 text-xs text-teal-800 font-medium">{msg}</div>}
      {err && <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700 font-medium">{err}</div>}

      {/* ── VISIT PACKS ── */}
      {activeModule === 'visit_packs' && (
        <div className="space-y-4">
          <div>
            <h1 className="text-2xl font-semibold text-slate-900">Digital Visit Packs</h1>
            <p className="text-sm text-slate-500">OTP-protected post-consultation bundles sent via WhatsApp (Prescription, Summary, Bill, Receipt, Lab Reports)</p>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-500">
                <tr>
                  <th className="px-4 py-3">Patient</th>
                  <th className="px-4 py-3">Doctor</th>
                  <th className="px-4 py-3">Downloads</th>
                  <th className="px-4 py-3">Expires</th>
                  <th className="px-4 py-3">Patient OTP Link</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(data.visitPacks || []).map((vp) => (
                  <tr key={vp.id}>
                    <td className="px-4 py-3 font-medium text-slate-900">{vp.patient_name} ({vp.patient_code})</td>
                    <td className="px-4 py-3">{vp.doctor_name}</td>
                    <td className="px-4 py-3">{vp.download_count}</td>
                    <td className="px-4 py-3">{new Date(vp.expires_at).toLocaleDateString()}</td>
                    <td className="px-4 py-3">
                      <button onClick={() => onNavigate(`/pack/${vp.pack_token}`)} className="text-teal-700 hover:underline font-mono">
                        Open /pack/{vp.pack_token.slice(0, 12)}...
                      </button>
                    </td>
                  </tr>
                ))}
                {(data.visitPacks || []).length === 0 && (
                  <tr><td colSpan={5} className="px-4 py-8 text-center text-slate-400">No Visit Packs generated yet. Open a patient in Medical Records to issue one.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ── DIAGNOSTIC LAB ORDERS ── */}
      {activeModule === 'diagnostics' && (
        <div className="space-y-6">
          <div className="flex items-center gap-2">
            <FlaskConical className="w-5 h-5 text-teal-600" />
            <h1 className="text-2xl font-semibold text-slate-900">Diagnostic Lab & Imaging Orders</h1>
          </div>

          <form
            onSubmit={async (e) => {
              e.preventDefault();
              await hcFetch('/ops/diagnostics', { method: 'POST', body: diagForm });
              setMsg(`Diagnostic order created for ${diagForm.testName}.`);
              setDiagForm((f) => ({ ...f, testName: '' }));
              loadModule();
            }}
            className="bg-white rounded-xl border border-slate-200 p-4 grid grid-cols-1 md:grid-cols-4 gap-2.5 items-end"
          >
            <select required value={diagForm.patientId} onChange={(e) => setDiagForm({ ...diagForm, patientId: e.target.value })} className="px-3 py-2 text-xs rounded-lg border border-slate-300">
              {patients.map((p) => <option key={p.id} value={p.id}>{p.full_name} ({p.patient_code})</option>)}
            </select>
            <input required placeholder="Test Name (e.g. CBC, Lipid Profile, X-Ray)" value={diagForm.testName} onChange={(e) => setDiagForm({ ...diagForm, testName: e.target.value })} className="px-3 py-2 text-xs rounded-lg border border-slate-300" />
            <select value={diagForm.modality} onChange={(e) => setDiagForm({ ...diagForm, modality: e.target.value })} className="px-3 py-2 text-xs rounded-lg border border-slate-300">
              <option value="pathology">Pathology / Blood</option>
              <option value="radiology">Radiology / X-Ray / USG</option>
              <option value="cardiology">Cardiology / ECG / Echo</option>
            </select>
            <button type="submit" className="px-4 py-2 rounded-lg bg-teal-600 text-white text-xs font-medium">Create Lab Order</button>
          </form>

          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-500">
                <tr>
                  <th className="px-4 py-3">Order #</th>
                  <th className="px-4 py-3">Patient</th>
                  <th className="px-4 py-3">Test / Modality</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Workflow</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(data.diagnosticOrders || []).map((ord) => (
                  <tr key={ord.id}>
                    <td className="px-4 py-3 font-mono font-semibold">{ord.order_number}</td>
                    <td className="px-4 py-3">{ord.patient_name} ({ord.patient_code})</td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-slate-900">{ord.test_name}</div>
                      <div className="text-slate-400 capitalize">{ord.modality}</div>
                    </td>
                    <td className="px-4 py-3">
                      <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 capitalize">{ord.sample_status.replace('_', ' ')}</span>
                    </td>
                    <td className="px-4 py-3 space-x-1.5">
                      {ord.sample_status === 'ordered' && (
                        <button onClick={async () => { await hcFetch('/ops/diagnostics', { method: 'PATCH', body: { orderId: ord.id, sampleStatus: 'sample_collected' } }); loadModule(); }} className="px-2 py-1 rounded bg-sky-50 text-sky-700">Sample Collected</button>
                      )}
                      {ord.sample_status === 'sample_collected' && (
                        <button onClick={async () => { await hcFetch('/ops/diagnostics', { method: 'PATCH', body: { orderId: ord.id, sampleStatus: 'reported', reportSummary: 'Report ready for doctor review' } }); loadModule(); }} className="px-2 py-1 rounded bg-emerald-50 text-emerald-700">Mark Reported</button>
                      )}
                    </td>
                  </tr>
                ))}
                {(data.diagnosticOrders || []).length === 0 && (
                  <tr><td colSpan={5} className="px-4 py-8 text-center text-slate-400">No diagnostic orders created yet.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ── BILLING & PAYMENTS ── */}
      {activeModule === 'billing' && (
        <div className="space-y-6">
          <div className="flex items-center gap-2">
            <Receipt className="w-5 h-5 text-teal-600" />
            <h1 className="text-2xl font-semibold text-slate-900">Billing & Payment Collection</h1>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <form onSubmit={createBill} className="bg-white rounded-xl border border-slate-200 p-5 space-y-3">
              <div className="font-semibold text-sm text-slate-900">Create Invoice</div>
              <select required value={billForm.patientId} onChange={(e) => setBillForm({ ...billForm, patientId: e.target.value })} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300">
                {patients.map((p) => <option key={p.id} value={p.id}>{p.full_name} ({p.patient_code})</option>)}
              </select>
              <div className="grid grid-cols-2 gap-2">
                <input required placeholder="Service Description" value={billForm.label} onChange={(e) => setBillForm({ ...billForm, label: e.target.value })} className="px-3 py-2 text-sm rounded-lg border border-slate-300" />
                <input required type="number" placeholder="Amount ₹" value={billForm.amount} onChange={(e) => setBillForm({ ...billForm, amount: e.target.value })} className="px-3 py-2 text-sm rounded-lg border border-slate-300" />
              </div>
              <button type="submit" className="px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium">Generate Bill</button>
            </form>

            <form onSubmit={recordPayment} className="bg-white rounded-xl border border-slate-200 p-5 space-y-3">
              <div className="font-semibold text-sm text-slate-900">Record Payment (UPI / Cash / Card)</div>
              <select required value={payForm.billId} onChange={(e) => {
                const b = (data.bills || []).find((x) => x.id === e.target.value);
                setPayForm({ ...payForm, billId: e.target.value, amount: b ? b.balance_amount : '' });
              }} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300">
                <option value="">Select Unpaid/Partial Invoice</option>
                {(data.bills || []).filter((b) => b.status !== 'paid').map((b) => (
                  <option key={b.id} value={b.id}>{b.bill_number} · {b.patient_name} (Bal: ₹{b.balance_amount})</option>
                ))}
              </select>
              <div className="grid grid-cols-3 gap-2">
                <input required type="number" placeholder="Amount ₹" value={payForm.amount} onChange={(e) => setPayForm({ ...payForm, amount: e.target.value })} className="px-3 py-2 text-sm rounded-lg border border-slate-300" />
                <select value={payForm.method} onChange={(e) => setPayForm({ ...payForm, method: e.target.value })} className="px-3 py-2 text-sm rounded-lg border border-slate-300">
                  <option value="upi">UPI</option>
                  <option value="cash">Cash</option>
                  <option value="card">Card</option>
                  <option value="online_gateway">Online Gateway</option>
                </select>
                <input placeholder="UPI Ref / Txn ID" value={payForm.referenceId} onChange={(e) => setPayForm({ ...payForm, referenceId: e.target.value })} className="px-3 py-2 text-sm rounded-lg border border-slate-300" />
              </div>
              <button type="submit" className="px-4 py-2 rounded-lg bg-teal-600 text-white text-xs font-medium">Record Payment & Issue Receipt</button>
            </form>
          </div>

          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-500">
                <tr>
                  <th className="px-4 py-3">Bill #</th>
                  <th className="px-4 py-3">Patient</th>
                  <th className="px-4 py-3">Total</th>
                  <th className="px-4 py-3">Paid</th>
                  <th className="px-4 py-3">Balance</th>
                  <th className="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(data.bills || []).map((b) => (
                  <tr key={b.id}>
                    <td className="px-4 py-3 font-mono font-semibold">{b.bill_number}</td>
                    <td className="px-4 py-3">{b.patient_name}</td>
                    <td className="px-4 py-3">₹{b.total_amount}</td>
                    <td className="px-4 py-3 text-emerald-700">₹{b.paid_amount}</td>
                    <td className="px-4 py-3 text-rose-700">₹{b.balance_amount}</td>
                    <td className="px-4 py-3 uppercase text-[11px] font-semibold">{b.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ── INVENTORY ── */}
      {activeModule === 'inventory' && (
        <div className="space-y-6">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Package className="w-5 h-5 text-teal-600" />
              <h1 className="text-2xl font-semibold text-slate-900">Clinic Consumables & Inventory</h1>
            </div>
          </div>

          {(data.items || []).some((i) => i.low_stock_alert) && (
            <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 flex items-center gap-3 text-xs text-rose-900">
              <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0" />
              <div>
                <div className="font-semibold">Low-Stock Alerts Active</div>
                <div>
                  {(data.items || []).filter((i) => i.low_stock_alert).map((i) => `${i.name} (${i.current_stock}/${i.min_stock_level} ${i.unit})`).join(' · ')}
                </div>
              </div>
            </div>
          )}

          <form onSubmit={createInventoryItem} className="bg-white rounded-xl border border-slate-200 p-4 grid grid-cols-2 md:grid-cols-6 gap-2.5 items-end">
            <div className="col-span-2"><input required placeholder="Item Name (e.g. Surgical Gloves) *" value={invForm.name} onChange={(e) => setInvForm({ ...invForm, name: e.target.value })} className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300" /></div>
            <select value={invForm.category} onChange={(e) => setInvForm({ ...invForm, category: e.target.value })} className="px-3 py-2 text-xs rounded-lg border border-slate-300">
              <option value="gloves">Gloves</option>
              <option value="masks">Masks</option>
              <option value="syringes">Syringes</option>
              <option value="cotton">Cotton / Bandages</option>
              <option value="sanitisation">Sanitisation</option>
            </select>
            <input type="number" placeholder="Initial Stock" value={invForm.currentStock} onChange={(e) => setInvForm({ ...invForm, currentStock: e.target.value })} className="px-3 py-2 text-xs rounded-lg border border-slate-300" />
            <input type="number" placeholder="Min Level" value={invForm.minStockLevel} onChange={(e) => setInvForm({ ...invForm, minStockLevel: e.target.value })} className="px-3 py-2 text-xs rounded-lg border border-slate-300" />
            <button type="submit" className="py-2 px-3 rounded-lg bg-slate-900 text-white text-xs font-medium">Add Item</button>
          </form>

          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-500">
                <tr>
                  <th className="px-4 py-3">Item</th>
                  <th className="px-4 py-3">Batch / Expiry</th>
                  <th className="px-4 py-3">Current Stock</th>
                  <th className="px-4 py-3">Min Level</th>
                  <th className="px-4 py-3">Alert</th>
                  <th className="px-4 py-3">Quick Adjust</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(data.items || []).map((it) => (
                  <tr key={it.id} className={it.low_stock_alert ? 'bg-rose-50/40' : ''}>
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-900">{it.name}</div>
                      <div className="text-slate-400">{it.sku} · {it.category}</div>
                    </td>
                    <td className="px-4 py-3">{it.batch_number || '—'} · {it.expiry_date || '—'}</td>
                    <td className="px-4 py-3 font-semibold">{it.current_stock} {it.unit}</td>
                    <td className="px-4 py-3">{it.min_stock_level} {it.unit}</td>
                    <td className="px-4 py-3">
                      {it.low_stock_alert ? (
                        <span className="px-2 py-0.5 rounded-full bg-rose-100 text-rose-700 font-semibold">LOW STOCK</span>
                      ) : (
                        <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700">OK</span>
                      )}
                    </td>
                    <td className="px-4 py-3 space-x-2">
                      <button onClick={() => adjustInventory(it.id, 'out', 1)} className="px-2 py-1 rounded bg-slate-100 hover:bg-slate-200 font-medium">-1 Used</button>
                      <button onClick={() => adjustInventory(it.id, 'in', 5)} className="px-2 py-1 rounded bg-teal-50 text-teal-800 hover:bg-teal-100 font-medium">+5 In</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ── PROCUREMENT & SUPPLIERS ── */}
      {activeModule === 'procurement' && (
        <div className="space-y-6">
          <div className="flex items-center gap-2">
            <Truck className="w-5 h-5 text-teal-600" />
            <h1 className="text-2xl font-semibold text-slate-900">Suppliers & Purchase Orders</h1>
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <form onSubmit={addSupplier} className="bg-white rounded-xl border border-slate-200 p-4 space-y-2.5">
              <div className="font-semibold text-sm">Add Supplier</div>
              <input required placeholder="Supplier Name *" value={supForm.name} onChange={(e) => setSupForm({ ...supForm, name: e.target.value })} className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300" />
              <div className="grid grid-cols-2 gap-2">
                <input placeholder="Contact Person" value={supForm.contactPerson} onChange={(e) => setSupForm({ ...supForm, contactPerson: e.target.value })} className="px-3 py-2 text-xs rounded-lg border border-slate-300" />
                <input placeholder="Phone" value={supForm.phone} onChange={(e) => setSupForm({ ...supForm, phone: e.target.value })} className="px-3 py-2 text-xs rounded-lg border border-slate-300" />
              </div>
              <button type="submit" className="px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium">Save Supplier</button>
            </form>

            <form onSubmit={createPo} className="bg-white rounded-xl border border-slate-200 p-4 space-y-2.5">
              <div className="font-semibold text-sm">Create Purchase Order (Manual Authorisation Required)</div>
              <select value={poForm.supplierId} onChange={(e) => setPoForm({ ...poForm, supplierId: e.target.value })} className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300">
                <option value="">Select Supplier</option>
                {(data.suppliers || []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
              <div className="grid grid-cols-3 gap-2">
                <input required placeholder="Item Name" value={poForm.itemName} onChange={(e) => setPoForm({ ...poForm, itemName: e.target.value })} className="px-3 py-2 text-xs rounded-lg border border-slate-300" />
                <input required type="number" placeholder="Qty" value={poForm.quantity} onChange={(e) => setPoForm({ ...poForm, quantity: e.target.value })} className="px-3 py-2 text-xs rounded-lg border border-slate-300" />
                <input required type="number" placeholder="Unit ₹" value={poForm.unitPrice} onChange={(e) => setPoForm({ ...poForm, unitPrice: e.target.value })} className="px-3 py-2 text-xs rounded-lg border border-slate-300" />
              </div>
              <button type="submit" className="px-4 py-2 rounded-lg bg-teal-600 text-white text-xs font-medium">Create Draft PO</button>
            </form>
          </div>

          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-500">
                <tr><th className="px-4 py-3">PO #</th><th className="px-4 py-3">Supplier</th><th className="px-4 py-3">Total</th><th className="px-4 py-3">Status</th><th className="px-4 py-3">Actions</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(data.purchaseOrders || []).map((po) => (
                  <tr key={po.id}>
                    <td className="px-4 py-3 font-mono font-semibold">{po.po_number}</td>
                    <td className="px-4 py-3">{po.supplier_name || '—'}</td>
                    <td className="px-4 py-3">₹{po.total_amount}</td>
                    <td className="px-4 py-3 uppercase font-semibold">{po.status}</td>
                    <td className="px-4 py-3 space-x-2">
                      {po.status === 'draft' && (
                        <button onClick={() => updatePo(po.id, 'ordered')} className="px-2.5 py-1 rounded bg-slate-900 text-white font-medium">Authorise & Order</button>
                      )}
                      {po.status === 'ordered' && (
                        <button onClick={() => updatePo(po.id, 'received')} className="px-2.5 py-1 rounded bg-emerald-600 text-white font-medium">Mark Stock Received</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ── STAFF & ATTENDANCE ── */}
      {activeModule === 'staff' && (
        <div className="space-y-6">
          <div className="flex items-center gap-2">
            <Users className="w-5 h-5 text-teal-600" />
            <h1 className="text-2xl font-semibold text-slate-900">Clinic Staff, Permissions & Attendance</h1>
          </div>
          <form onSubmit={async (e) => {
            e.preventDefault();
            await hcFetch('/clinic/staff', { method: 'POST', body: staffForm });
            setMsg('Staff member added.');
            setStaffForm({ fullName: '', email: '', phone: '', roleType: 'receptionist', password: '' });
            loadModule();
          }} className="bg-white rounded-xl border border-slate-200 p-4 grid grid-cols-1 md:grid-cols-5 gap-2.5">
            <input required placeholder="Full Name *" value={staffForm.fullName} onChange={(e) => setStaffForm({ ...staffForm, fullName: e.target.value })} className="px-3 py-2 text-xs rounded-lg border border-slate-300" />
            <input required type="email" placeholder="Email *" value={staffForm.email} onChange={(e) => setStaffForm({ ...staffForm, email: e.target.value })} className="px-3 py-2 text-xs rounded-lg border border-slate-300" />
            <select value={staffForm.roleType} onChange={(e) => setStaffForm({ ...staffForm, roleType: e.target.value })} className="px-3 py-2 text-xs rounded-lg border border-slate-300">
              <option value="receptionist">Receptionist</option>
              <option value="operations_staff">Operations Staff</option>
              <option value="clinic_admin">Clinic Admin</option>
            </select>
            <input type="password" placeholder="Password" value={staffForm.password} onChange={(e) => setStaffForm({ ...staffForm, password: e.target.value })} className="px-3 py-2 text-xs rounded-lg border border-slate-300" />
            <button type="submit" className="px-4 py-2 rounded-lg bg-teal-600 text-white text-xs font-medium">Add Staff</button>
          </form>

          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-500">
                <tr><th className="px-4 py-3">Staff</th><th className="px-4 py-3">Role</th><th className="px-4 py-3">Today Attendance</th><th className="px-4 py-3">Mark</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(data.staff || []).map((s) => {
                  const att = (data.attendance || []).find((a) => a.staff_id === s.id);
                  return (
                    <tr key={s.id}>
                      <td className="px-4 py-3"><div className="font-semibold">{s.full_name}</div><div className="text-slate-400">{s.email}</div></td>
                      <td className="px-4 py-3 capitalize">{s.role_type?.replace('_', ' ')}</td>
                      <td className="px-4 py-3 font-medium">{att ? `${att.status} (${att.check_in_time || ''})` : 'Unmarked'}</td>
                      <td className="px-4 py-3 space-x-1.5">
                        <button onClick={async () => { await hcFetch('/ops/attendance', { method: 'POST', body: { staffId: s.id, status: 'present', checkInTime: '09:00' } }); loadModule(); }} className="px-2 py-1 rounded bg-emerald-50 text-emerald-700">Present</button>
                        <button onClick={async () => { await hcFetch('/ops/attendance', { method: 'POST', body: { staffId: s.id, status: 'leave' } }); loadModule(); }} className="px-2 py-1 rounded bg-amber-50 text-amber-700">Leave</button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ── TIMETABLE ── */}
      {activeModule === 'timetable' && (
        <div className="space-y-6">
          <div className="flex items-center gap-2">
            <Calendar className="w-5 h-5 text-teal-600" />
            <h1 className="text-2xl font-semibold text-slate-900">Doctor Timetables, Breaks & Leave</h1>
          </div>
          <form onSubmit={async (e) => {
            e.preventDefault();
            await hcFetch('/ops/schedules', { method: 'POST', body: schedForm });
            setMsg('Timetable slot saved.');
            loadModule();
          }} className="bg-white rounded-xl border border-slate-200 p-4 grid grid-cols-2 md:grid-cols-6 gap-2.5 items-end">
            <select value={schedForm.doctorId} onChange={(e) => setSchedForm({ ...schedForm, doctorId: e.target.value })} className="px-3 py-2 text-xs rounded-lg border border-slate-300">
              {(clinicInfo?.doctors || []).map((d) => <option key={d.id} value={d.id}>{d.full_name}</option>)}
            </select>
            <select value={schedForm.dayOfWeek} onChange={(e) => setSchedForm({ ...schedForm, dayOfWeek: Number(e.target.value) })} className="px-3 py-2 text-xs rounded-lg border border-slate-300">
              {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d, i) => <option key={d} value={i}>{d}</option>)}
            </select>
            <input type="time" value={schedForm.startTime} onChange={(e) => setSchedForm({ ...schedForm, startTime: e.target.value })} className="px-3 py-2 text-xs rounded-lg border border-slate-300" />
            <input type="time" value={schedForm.endTime} onChange={(e) => setSchedForm({ ...schedForm, endTime: e.target.value })} className="px-3 py-2 text-xs rounded-lg border border-slate-300" />
            <label className="flex items-center gap-1.5 text-xs"><input type="checkbox" checked={schedForm.isLeave} onChange={(e) => setSchedForm({ ...schedForm, isLeave: e.target.checked })} /> On Leave</label>
            <button type="submit" className="px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium">Save Slot</button>
          </form>

          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-500">
                <tr><th className="px-4 py-3">Doctor</th><th className="px-4 py-3">Day</th><th className="px-4 py-3">Session</th><th className="px-4 py-3">Hours</th><th className="px-4 py-3">Break</th><th className="px-4 py-3">Status</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(data.schedules || []).map((s) => (
                  <tr key={s.id}>
                    <td className="px-4 py-3 font-semibold">{s.doctor_name}</td>
                    <td className="px-4 py-3">{s.schedule_date || ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][s.day_of_week]}</td>
                    <td className="px-4 py-3">{s.session_name}</td>
                    <td className="px-4 py-3">{s.start_time} – {s.end_time}</td>
                    <td className="px-4 py-3">{s.break_start ? `${s.break_start}–${s.break_end}` : '—'}</td>
                    <td className="px-4 py-3">{s.is_leave ? 'LEAVE' : 'Active'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ── TASKS & EXPENSES ── */}
      {activeModule === 'tasks' && (
        <div className="space-y-6">
          <div className="flex items-center gap-2">
            <CheckSquare className="w-5 h-5 text-teal-600" />
            <h1 className="text-2xl font-semibold text-slate-900">Operational Tasks, Follow-Ups & Expenses</h1>
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-3">
              <div className="font-semibold text-sm">Clinic Tasks</div>
              <form onSubmit={async (e) => {
                e.preventDefault();
                await hcFetch('/ops/tasks', { method: 'POST', body: taskForm });
                setTaskForm({ ...taskForm, title: '' });
                loadModule();
              }} className="flex gap-2">
                <input required placeholder="New task (e.g. Follow-up call, Licence renewal)" value={taskForm.title} onChange={(e) => setTaskForm({ ...taskForm, title: e.target.value })} className="flex-1 px-3 py-1.5 text-xs rounded-lg border border-slate-300" />
                <button type="submit" className="px-3 py-1.5 rounded-lg bg-teal-600 text-white text-xs font-medium">Add</button>
              </form>
              <div className="space-y-2">
                {(data.tasks || []).map((t) => (
                  <div key={t.id} className="p-2.5 rounded-lg bg-slate-50 flex items-center justify-between text-xs">
                    <div>
                      <div className={`font-medium ${t.status === 'completed' ? 'line-through text-slate-400' : 'text-slate-800'}`}>{t.title}</div>
                      <div className="text-[11px] text-slate-400">Due: {t.due_date} · {t.priority}</div>
                    </div>
                    {t.status !== 'completed' && (
                      <button onClick={async () => { await hcFetch('/ops/tasks', { method: 'PATCH', body: { taskId: t.id, status: 'completed' } }); loadModule(); }} className="px-2 py-1 rounded bg-emerald-50 text-emerald-700 font-medium">Done</button>
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-3">
              <div className="font-semibold text-sm">Clinic Expense Ledger</div>
              <form onSubmit={async (e) => {
                e.preventDefault();
                await hcFetch('/ops/expenses', { method: 'POST', body: expForm });
                setExpForm({ category: 'consumables', description: '', amount: '', vendorName: '' });
                loadModule();
              }} className="grid grid-cols-3 gap-2">
                <select value={expForm.category} onChange={(e) => setExpForm({ ...expForm, category: e.target.value })} className="px-2 py-1.5 text-xs rounded-lg border border-slate-300">
                  <option value="rent">Rent</option><option value="salaries">Salaries</option><option value="electricity">Electricity</option><option value="consumables">Consumables</option><option value="maintenance">Maintenance</option>
                </select>
                <input required placeholder="Description" value={expForm.description} onChange={(e) => setExpForm({ ...expForm, description: e.target.value })} className="px-2 py-1.5 text-xs rounded-lg border border-slate-300" />
                <div className="flex gap-1">
                  <input required type="number" placeholder="₹" value={expForm.amount} onChange={(e) => setExpForm({ ...expForm, amount: e.target.value })} className="w-full px-2 py-1.5 text-xs rounded-lg border border-slate-300" />
                  <button type="submit" className="px-3 rounded-lg bg-slate-900 text-white text-xs">Add</button>
                </div>
              </form>
              <div className="space-y-2">
                {(data.expenses || []).map((ex) => (
                  <div key={ex.id} className="p-2.5 rounded-lg bg-slate-50 flex justify-between text-xs">
                    <div><div className="font-medium">{ex.description}</div><div className="text-slate-400 capitalize">{ex.category} · {ex.expense_date}</div></div>
                    <div className="font-semibold text-slate-900">₹{Number(ex.amount).toLocaleString('en-IN')}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── REPORTS & ANALYTICS ── */}
      {activeModule === 'reports' && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-2">
              <BarChart3 className="w-5 h-5 text-teal-600" />
              <h1 className="text-2xl font-semibold text-slate-900">Clinic Analytics & Reports</h1>
            </div>
            <div className="flex gap-2 no-print">
              <button onClick={exportExcelReport} className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 bg-white text-xs font-medium hover:bg-slate-50">
                <Download className="w-3.5 h-3.5" /> Export Excel (.xlsx)
              </button>
              <button onClick={() => window.print()} className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium">
                <Printer className="w-3.5 h-3.5" /> Print / PDF Report
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            {[
              { label: 'Daily Appointments', val: data?.metrics?.dailyAppointments ?? 0 },
              { label: 'Completed Consults', val: data?.metrics?.completedConsultations ?? 0 },
              { label: 'Avg Wait Time', val: `${data?.metrics?.avgWaitingMinutes ?? 0} min` },
              { label: 'No-Show Rate', val: `${data?.metrics?.noShowPercentage ?? 0}%` },
              { label: 'Daily Collections', val: `₹${(data?.metrics?.dailyCollections ?? 0).toLocaleString('en-IN')}` },
              { label: 'Monthly Revenue', val: `₹${(data?.metrics?.monthlyRevenue ?? 0).toLocaleString('en-IN')}` },
              { label: 'Outstanding Dues', val: `₹${(data?.metrics?.outstandingPayments ?? 0).toLocaleString('en-IN')}` },
              { label: 'Inventory Alerts', val: data?.metrics?.inventoryAlertsCount ?? 0 },
            ].map((m) => (
              <div key={m.label} className="bg-white rounded-xl border border-slate-200 p-4">
                <div className="text-xs text-slate-500">{m.label}</div>
                <div className="text-xl font-semibold text-slate-900 mt-1">{m.val}</div>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-white rounded-xl border border-slate-200 p-5">
              <div className="font-semibold text-sm text-slate-900 mb-4">Doctor-wise Appointment Volume</div>
              <div className="space-y-3">
                {(data?.doctorVolume || []).map((dv) => {
                  const pct = Math.min(100, Math.max(15, dv.total * 18));
                  return (
                    <div key={dv.doctorId}>
                      <div className="flex justify-between text-xs mb-1">
                        <span className="font-medium">{dv.doctorName}</span>
                        <span className="text-slate-500">{dv.total} total ({dv.completed} completed)</span>
                      </div>
                      <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
                        <div className="h-full bg-teal-600 rounded-full" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-3">
              <div className="font-semibold text-sm text-slate-900">Operational Intelligence & Forecasts</div>
              {(data?.operationalInsights || []).map((ins, i) => (
                <div key={i} className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs">
                  <div className="font-semibold text-slate-900">{ins.title}</div>
                  <div className="text-slate-600 mt-0.5">{ins.detail}</div>
                </div>
              ))}
              <div className="pt-2 border-t border-slate-100">
                <div className="text-xs font-semibold text-slate-800 mb-2">Administrative AI Assistant (Non-Diagnostic)</div>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const res = await hcFetch('/analytics/assistant', { method: 'POST', body: { query: aiQuery } });
                    setAiReply(res);
                  }}
                  className="flex gap-2"
                >
                  <input value={aiQuery} onChange={(e) => setAiQuery(e.target.value)} placeholder="Ask about stock, unpaid bills, queue..." className="flex-1 px-3 py-1.5 text-xs rounded-lg border border-slate-300" />
                  <button type="submit" className="px-3 py-1.5 rounded-lg bg-teal-600 text-white text-xs font-medium">Ask</button>
                </form>
                {aiReply && (
                  <div className="mt-2 p-2.5 rounded-lg bg-teal-50/70 border border-teal-200 text-xs text-slate-800">
                    <div>{aiReply.answer}</div>
                    <div className="text-[10px] text-slate-500 mt-1">{aiReply.nonDiagnosticNotice}</div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── SETTINGS, WHATSAPP ROUTING & QR CODES ── */}
      {activeModule === 'settings' && (
        <div className="space-y-6">
          <div className="flex items-center gap-2">
            <Settings className="w-5 h-5 text-teal-600" />
            <h1 className="text-2xl font-semibold text-slate-900">WhatsApp Routing, Booking QR Codes & Audit Log</h1>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Booking Links & QR */}
            <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-3">
              <div className="flex items-center gap-2 font-semibold text-sm"><QrCode className="w-4 h-4 text-teal-600" /> Doctor & Clinic WhatsApp Endpoints</div>
              {(data.integrations || []).map((wi) => (
                <div key={wi.id} className="p-3 rounded-xl border border-slate-200 flex items-center justify-between gap-3">
                  <div className="text-xs space-y-1">
                    <div className="font-semibold text-slate-900">{wi.doctor_name || 'Shared Clinic Line'}</div>
                    <div className="text-slate-500">WhatsApp: {wi.display_phone_number} ({wi.mode})</div>
                    <div className="flex gap-2 pt-1">
                      <button onClick={() => onNavigate(`/book/${wi.booking_slug}`)} className="text-teal-700 hover:underline font-mono">
                        /book/{wi.booking_slug}
                      </button>
                      <span className="px-2 py-0.5 rounded bg-amber-50 text-amber-800 text-[10px]">{wi.status}</span>
                    </div>
                  </div>
                  <SimpleQrSvg value={`${window.location.origin}/book/${wi.booking_slug}`} />
                </div>
              ))}
            </div>

            {/* Interactive WhatsApp Booking Simulator */}
            <div className="bg-white rounded-xl border border-slate-200 p-5 flex flex-col">
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2 font-semibold text-sm"><MessageSquare className="w-4 h-4 text-teal-600" /> WhatsApp Booking Simulator</div>
                <select value={waTarget} onChange={(e) => setWaTarget(e.target.value)} className="px-2 py-1 text-xs rounded border border-slate-200">
                  {(data.integrations || []).map((wi) => (
                    <option key={wi.id} value={wi.display_phone_number}>
                      {wi.doctor_name || 'Shared Clinic'} ({wi.display_phone_number})
                    </option>
                  ))}
                </select>
              </div>
              <div className="text-[11px] text-slate-500 mb-2">
                Patient phone: <input value={waFrom} onChange={(e) => setWaFrom(e.target.value)} className="px-2 py-0.5 rounded border border-slate-200 text-xs" />
              </div>
              <div className="flex-1 min-h-[240px] max-h-[300px] overflow-y-auto bg-slate-50 rounded-xl p-3 space-y-2 border border-slate-200">
                {waChat.length === 0 && (
                  <div className="text-xs text-slate-400">Send "Hello, I want an appointment" to test automated doctor-specific or shared-clinic WhatsApp booking!</div>
                )}
                {waChat.map((m, idx) => (
                  <div key={idx} className={`flex ${m.from === 'patient' ? 'justify-end' : 'justify-start'}`}>
                    <div className={`max-w-[85%] rounded-xl px-3 py-2 text-xs whitespace-pre-wrap ${
                      m.from === 'patient' ? 'bg-teal-600 text-white' : 'bg-white border border-slate-200 text-slate-800'
                    }`}>
                      {m.text}
                    </div>
                  </div>
                ))}
              </div>
              <form onSubmit={sendWaSim} className="flex gap-2 mt-3">
                <input value={waInput} onChange={(e) => setWaInput(e.target.value)} placeholder="Type reply (e.g. 1, 2, Skip)..." className="flex-1 px-3 py-2 text-xs rounded-lg border border-slate-300" />
                <button type="submit" className="px-3.5 py-2 rounded-lg bg-teal-600 text-white text-xs font-medium inline-flex items-center gap-1">
                  <Send className="w-3.5 h-3.5" /> Send
                </button>
              </form>
            </div>
          </div>

          <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-3">
            <div className="font-semibold text-sm text-slate-900">Clinic Branches (Multi-Branch Support)</div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                await hcFetch('/clinic/branches', { method: 'POST', body: { name: branchName, address: branchAddress } });
                setBranchName('');
                setBranchAddress('');
                setMsg('New clinic branch added.');
                loadModule();
              }}
              className="flex flex-wrap gap-2"
            >
              <input required placeholder="Branch Name (e.g. Andheri West)" value={branchName} onChange={(e) => setBranchName(e.target.value)} className="px-3 py-1.5 text-xs rounded-lg border border-slate-300" />
              <input placeholder="Address" value={branchAddress} onChange={(e) => setBranchAddress(e.target.value)} className="flex-1 px-3 py-1.5 text-xs rounded-lg border border-slate-300" />
              <button type="submit" className="px-3.5 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-medium">Add Branch</button>
            </form>
            <div className="flex flex-wrap gap-2">
              {(clinicInfo?.branches || []).map((b) => (
                <div key={b.id} className="px-3 py-2 rounded-lg bg-slate-50 border border-slate-200 text-xs">
                  <span className="font-semibold">{b.name}</span> ({b.code}) · {b.city}
                </div>
              ))}
            </div>
          </div>

          <div className="bg-white rounded-xl border border-slate-200 p-5">
            <div className="font-semibold text-sm text-slate-900 mb-3">Clinic Security & Change Audit Logs</div>
            <div className="max-h-64 overflow-y-auto space-y-2">
              {(data.auditLogs || []).map((al) => (
                <div key={al.id} className="p-2.5 rounded-lg bg-slate-50 text-xs flex justify-between">
                  <div>
                    <span className="font-semibold">{al.action}</span> · {al.entity_type} · <span className="text-slate-500">{al.actor_name || al.actor_role}</span>
                  </div>
                  <span className="text-slate-400">{new Date(al.created_at).toLocaleString()}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
