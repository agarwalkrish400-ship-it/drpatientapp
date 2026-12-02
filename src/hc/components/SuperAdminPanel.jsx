import React, { useState, useEffect } from 'react';
import { Building2, UserPlus, Shield, Activity, CheckCircle2, XCircle, RefreshCw } from 'lucide-react';
import { hcFetch } from '../apiClient.js';

export default function SuperAdminPanel({ onNavigate }) {
  const [data, setData] = useState(null);
  const [tab, setTab] = useState('clinics');
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  const [clinicForm, setClinicForm] = useState({
    name: '',
    clinicType: 'multi_doctor',
    phone: '',
    email: '',
    whatsappNumber: '',
    address: '',
    city: 'Mumbai',
    pincode: '',
    subscriptionPlan: 'growth_multi_doctor',
    adminName: '',
    adminEmail: '',
    adminPassword: '',
  });

  const [docForm, setDocForm] = useState({
    clinicId: '',
    fullName: '',
    qualifications: 'MBBS, MD',
    speciality: 'General Physician',
    medicalRegNo: '',
    phone: '',
    email: '',
    whatsappNumber: '',
    consultationFee: 700,
    avgConsultationMinutes: 12,
    maxDailyCapacity: 40,
    tokenPrefix: 'D',
    password: '',
  });

  const [staffForm, setStaffForm] = useState({
    clinicId: '',
    fullName: '',
    email: '',
    phone: '',
    roleType: 'receptionist',
    designation: 'Front Desk Coordinator',
    password: '',
  });

  async function load() {
    setLoading(true);
    try {
      const res = await hcFetch('/super/overview');
      setData(res);
      if (res.clinics?.[0]) {
        setDocForm((f) => ({ ...f, clinicId: f.clinicId || res.clinics[0].id }));
        setStaffForm((f) => ({ ...f, clinicId: f.clinicId || res.clinics[0].id }));
      }
    } catch (e) {
      setErr(e.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function createClinic(e) {
    e.preventDefault();
    setErr('');
    setMsg('');
    try {
      const res = await hcFetch('/super/clinics', { method: 'POST', body: clinicForm });
      setMsg(`Clinic "${res.clinic.name}" created.${res.adminAccount?.inviteToken ? ` Admin invite token: ${res.adminAccount.inviteToken}` : ''}`);
      setClinicForm({ ...clinicForm, name: '', email: '', phone: '', address: '', adminName: '', adminEmail: '', adminPassword: '' });
      load();
    } catch (e) {
      setErr(e.message);
    }
  }

  async function toggleClinicStatus(c) {
    const next = c.status === 'active' ? 'inactive' : 'active';
    await hcFetch('/super/clinics', { method: 'PATCH', body: { clinicId: c.id, status: next } });
    load();
  }

  async function createDoctor(e) {
    e.preventDefault();
    setErr('');
    setMsg('');
    try {
      const res = await hcFetch('/super/doctors', { method: 'POST', body: docForm });
      setMsg(
        `Doctor "${res.doctor.full_name}" created! Route: ${res.doctorRoute}` +
          (res.inviteToken ? ` · Activation token: ${res.inviteToken}` : '')
      );
      setDocForm({ ...docForm, fullName: '', email: '', phone: '', whatsappNumber: '', medicalRegNo: '', password: '' });
      load();
    } catch (e) {
      setErr(e.message);
    }
  }

  async function resetDoctorAccess(doc) {
    const res = await hcFetch('/super/doctors', {
      method: 'PATCH',
      body: { doctorId: doc.id, resetAccess: true },
    });
    setMsg(`Access reset for ${doc.full_name}. New activation invite token: ${res.inviteToken}`);
  }

  async function toggleDoctorStatus(doc) {
    const next = doc.status === 'active' ? 'inactive' : 'active';
    await hcFetch('/super/doctors', { method: 'PATCH', body: { doctorId: doc.id, status: next } });
    load();
  }

  async function createStaff(e) {
    e.preventDefault();
    setErr('');
    setMsg('');
    try {
      const res = await hcFetch('/super/staff', { method: 'POST', body: staffForm });
      setMsg(`Staff "${res.staff.full_name}" (${res.user.role}) created.${res.inviteToken ? ` Invite token: ${res.inviteToken}` : ''}`);
      setStaffForm({ ...staffForm, fullName: '', email: '', phone: '', password: '' });
      load();
    } catch (e) {
      setErr(e.message);
    }
  }

  if (loading && !data) {
    return <div className="p-8 text-sm text-slate-500">Loading platform overview...</div>;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">Platform Super Administrator</h1>
          <p className="text-sm text-slate-500">Multi-tenant clinics, subscriptions, doctor onboarding & integration health (restricted medical records hidden)</p>
        </div>
        <button onClick={load} className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 bg-white hover:bg-slate-50">
          <RefreshCw className="w-3.5 h-3.5" /> Refresh
        </button>
      </div>

      {msg && <div className="p-3 rounded-lg bg-teal-50 border border-teal-200 text-xs text-teal-800 font-medium">{msg}</div>}
      {err && <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700 font-medium">{err}</div>}

      {/* Summary KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        {[
          { label: 'Total Clinics', val: data?.summary?.totalClinics ?? 0 },
          { label: 'Active Clinics', val: data?.summary?.activeClinics ?? 0 },
          { label: 'Registered Doctors', val: data?.summary?.totalDoctors ?? 0 },
          { label: 'Staff & Receptionists', val: data?.summary?.totalStaff ?? 0 },
          { label: 'WhatsApp Lines', val: data?.summary?.totalIntegrations ?? 0 },
        ].map((k) => (
          <div key={k.label} className="bg-white rounded-xl border border-slate-200 p-4">
            <div className="text-xs text-slate-500">{k.label}</div>
            <div className="text-2xl font-semibold text-slate-900 mt-1">{k.val}</div>
          </div>
        ))}
      </div>

      {/* Sub-tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2">
        {[
          { id: 'clinics', label: 'Clinics & Usage' },
          { id: 'doctors', label: 'Doctor Profiles & Routes' },
          { id: 'staff', label: 'Staff & Permissions' },
          { id: 'integrations', label: 'WhatsApp & Audit Logs' },
        ].map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`px-3.5 py-2 rounded-lg text-xs font-medium transition ${
              tab === t.id ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'clinics' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <form onSubmit={createClinic} className="bg-white rounded-xl border border-slate-200 p-5 space-y-3">
            <div className="flex items-center gap-2 font-semibold text-sm text-slate-900">
              <Building2 className="w-4 h-4 text-teal-600" /> Create Clinic Account
            </div>
            <input required placeholder="Clinic Name *" value={clinicForm.name} onChange={(e) => setClinicForm({ ...clinicForm, name: e.target.value })} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300" />
            <div className="grid grid-cols-2 gap-2">
              <select value={clinicForm.clinicType} onChange={(e) => setClinicForm({ ...clinicForm, clinicType: e.target.value })} className="px-3 py-2 text-sm rounded-lg border border-slate-300">
                <option value="multi_doctor">Multi-Doctor Clinic</option>
                <option value="solo_doctor">Solo Doctor Practice</option>
                <option value="diagnostic">Diagnostic Centre</option>
              </select>
              <select value={clinicForm.subscriptionPlan} onChange={(e) => setClinicForm({ ...clinicForm, subscriptionPlan: e.target.value })} className="px-3 py-2 text-sm rounded-lg border border-slate-300">
                <option value="solo_doctor">Solo Plan</option>
                <option value="growth_multi_doctor">Growth Multi-Doctor</option>
                <option value="enterprise">Enterprise</option>
              </select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <input placeholder="Phone" value={clinicForm.phone} onChange={(e) => setClinicForm({ ...clinicForm, phone: e.target.value })} className="px-3 py-2 text-sm rounded-lg border border-slate-300" />
              <input placeholder="WhatsApp Number" value={clinicForm.whatsappNumber} onChange={(e) => setClinicForm({ ...clinicForm, whatsappNumber: e.target.value })} className="px-3 py-2 text-sm rounded-lg border border-slate-300" />
            </div>
            <input placeholder="Address (e.g. Andheri West, Mumbai)" value={clinicForm.address} onChange={(e) => setClinicForm({ ...clinicForm, address: e.target.value })} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300" />
            <div className="pt-2 border-t border-slate-100 text-xs font-medium text-slate-600">Optional Clinic Administrator</div>
            <input placeholder="Admin Full Name" value={clinicForm.adminName} onChange={(e) => setClinicForm({ ...clinicForm, adminName: e.target.value })} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300" />
            <input type="email" placeholder="Admin Email" value={clinicForm.adminEmail} onChange={(e) => setClinicForm({ ...clinicForm, adminEmail: e.target.value })} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300" />
            <input type="password" placeholder="Admin Password (blank = invite token)" value={clinicForm.adminPassword} onChange={(e) => setClinicForm({ ...clinicForm, adminPassword: e.target.value })} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300" />
            <button type="submit" className="w-full py-2.5 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-sm font-medium">
              Create Clinic
            </button>
          </form>

          <div className="lg:col-span-2 bg-white rounded-xl border border-slate-200 overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 font-semibold text-sm text-slate-900">
              Registered Clinics & Tenant Usage
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Clinic</th>
                    <th className="px-4 py-3">Type / Plan</th>
                    <th className="px-4 py-3">Doctors</th>
                    <th className="px-4 py-3">Staff</th>
                    <th className="px-4 py-3">Appts</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(data?.clinics || []).map((c) => (
                    <tr key={c.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3">
                        <div className="font-semibold text-slate-900">{c.name}</div>
                        <div className="text-slate-500">{c.city} · {c.whatsapp_number || c.phone}</div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="capitalize">{c.clinic_type?.replace('_', ' ')}</div>
                        <div className="text-slate-400">{c.subscription_plan}</div>
                      </td>
                      <td className="px-4 py-3 font-medium">{c.doctor_count}</td>
                      <td className="px-4 py-3 font-medium">{c.staff_count}</td>
                      <td className="px-4 py-3 font-medium">{c.total_appointments}</td>
                      <td className="px-4 py-3">
                        <span className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${c.status === 'active' ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}>
                          {c.status}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <button onClick={() => toggleClinicStatus(c)} className="text-teal-700 hover:underline font-medium">
                          {c.status === 'active' ? 'Deactivate' : 'Activate'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {tab === 'doctors' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <form onSubmit={createDoctor} className="bg-white rounded-xl border border-slate-200 p-5 space-y-2.5">
            <div className="flex items-center gap-2 font-semibold text-sm text-slate-900 mb-1">
              <UserPlus className="w-4 h-4 text-teal-600" /> Onboard Doctor Profile
            </div>
            <select required value={docForm.clinicId} onChange={(e) => setDocForm({ ...docForm, clinicId: e.target.value })} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300">
              {(data?.clinics || []).map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
            <input required placeholder="Full Name (e.g. Dr. Rohan Joshi) *" value={docForm.fullName} onChange={(e) => setDocForm({ ...docForm, fullName: e.target.value })} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300" />
            <div className="grid grid-cols-2 gap-2">
              <input placeholder="Qualifications" value={docForm.qualifications} onChange={(e) => setDocForm({ ...docForm, qualifications: e.target.value })} className="px-3 py-2 text-sm rounded-lg border border-slate-300" />
              <input placeholder="Speciality" value={docForm.speciality} onChange={(e) => setDocForm({ ...docForm, speciality: e.target.value })} className="px-3 py-2 text-sm rounded-lg border border-slate-300" />
            </div>
            <input placeholder="Medical Reg No (MMC-...)" value={docForm.medicalRegNo} onChange={(e) => setDocForm({ ...docForm, medicalRegNo: e.target.value })} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300" />
            <div className="grid grid-cols-2 gap-2">
              <input required type="email" placeholder="Doctor Email *" value={docForm.email} onChange={(e) => setDocForm({ ...docForm, email: e.target.value })} className="px-3 py-2 text-sm rounded-lg border border-slate-300" />
              <input placeholder="Phone" value={docForm.phone} onChange={(e) => setDocForm({ ...docForm, phone: e.target.value })} className="px-3 py-2 text-sm rounded-lg border border-slate-300" />
            </div>
            <div className="grid grid-cols-3 gap-2">
              <input placeholder="WhatsApp #" value={docForm.whatsappNumber} onChange={(e) => setDocForm({ ...docForm, whatsappNumber: e.target.value })} className="px-3 py-2 text-sm rounded-lg border border-slate-300" />
              <input type="number" placeholder="Fee ₹" value={docForm.consultationFee} onChange={(e) => setDocForm({ ...docForm, consultationFee: e.target.value })} className="px-3 py-2 text-sm rounded-lg border border-slate-300" />
              <input placeholder="Token Prefix" maxLength={2} value={docForm.tokenPrefix} onChange={(e) => setDocForm({ ...docForm, tokenPrefix: e.target.value.toUpperCase() })} className="px-3 py-2 text-sm rounded-lg border border-slate-300" />
            </div>
            <input type="password" placeholder="Initial Password (blank = activation token)" value={docForm.password} onChange={(e) => setDocForm({ ...docForm, password: e.target.value })} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300" />
            <button type="submit" className="w-full py-2.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-sm font-medium">
              Create Doctor & Generate Route
            </button>
          </form>

          <div className="lg:col-span-2 bg-white rounded-xl border border-slate-200 overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 font-semibold text-sm text-slate-900">
              Doctor Directory & Independent Login Routes
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Doctor</th>
                    <th className="px-4 py-3">Reg & Speciality</th>
                    <th className="px-4 py-3">Route / WhatsApp</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(data?.doctors || []).map((d) => (
                    <tr key={d.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3">
                        <div className="font-semibold text-slate-900">{d.full_name}</div>
                        <div className="text-slate-500">{d.doctor_code} · {d.email}</div>
                      </td>
                      <td className="px-4 py-3">
                        <div>{d.speciality}</div>
                        <div className="text-slate-400">{d.medical_reg_no}</div>
                      </td>
                      <td className="px-4 py-3">
                        <button onClick={() => onNavigate(`/doctor/${d.slug}`)} className="text-teal-700 hover:underline font-mono">
                          /doctor/{d.slug}
                        </button>
                        <div className="text-slate-500">{d.whatsapp_number}</div>
                      </td>
                      <td className="px-4 py-3">
                        <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium ${d.status === 'active' ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>
                          {d.status === 'active' ? <CheckCircle2 className="w-3 h-3" /> : <XCircle className="w-3 h-3" />}
                          {d.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 space-x-2">
                        <button onClick={() => resetDoctorAccess(d)} className="text-sky-700 hover:underline font-medium">Reset Access</button>
                        <button onClick={() => toggleDoctorStatus(d)} className="text-slate-600 hover:underline">
                          {d.status === 'active' ? 'Deactivate' : 'Activate'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {tab === 'staff' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <form onSubmit={createStaff} className="bg-white rounded-xl border border-slate-200 p-5 space-y-3">
            <div className="flex items-center gap-2 font-semibold text-sm text-slate-900">
              <Shield className="w-4 h-4 text-teal-600" /> Assign Receptionist / Staff
            </div>
            <select required value={staffForm.clinicId} onChange={(e) => setStaffForm({ ...staffForm, clinicId: e.target.value })} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300">
              {(data?.clinics || []).map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
            <input required placeholder="Full Name *" value={staffForm.fullName} onChange={(e) => setStaffForm({ ...staffForm, fullName: e.target.value })} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300" />
            <input required type="email" placeholder="Work Email *" value={staffForm.email} onChange={(e) => setStaffForm({ ...staffForm, email: e.target.value })} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300" />
            <input placeholder="Phone" value={staffForm.phone} onChange={(e) => setStaffForm({ ...staffForm, phone: e.target.value })} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300" />
            <select value={staffForm.roleType} onChange={(e) => setStaffForm({ ...staffForm, roleType: e.target.value })} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300">
              <option value="receptionist">Receptionist (Unified Queue)</option>
              <option value="clinic_admin">Clinic Administrator</option>
              <option value="operations_staff">Operations Staff</option>
            </select>
            <input type="password" placeholder="Initial Password (blank = invite)" value={staffForm.password} onChange={(e) => setStaffForm({ ...staffForm, password: e.target.value })} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300" />
            <button type="submit" className="w-full py-2.5 rounded-lg bg-teal-600 text-white text-sm font-medium">
              Add Staff Member
            </button>
          </form>

          <div className="lg:col-span-2 bg-white rounded-xl border border-slate-200 overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 font-semibold text-sm text-slate-900">
              Platform Staff & Role Assignments
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Name</th>
                    <th className="px-4 py-3">Clinic</th>
                    <th className="px-4 py-3">Role</th>
                    <th className="px-4 py-3">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(data?.staff || []).map((s) => (
                    <tr key={s.id}>
                      <td className="px-4 py-3">
                        <div className="font-semibold text-slate-900">{s.full_name}</div>
                        <div className="text-slate-500">{s.email}</div>
                      </td>
                      <td className="px-4 py-3">{s.clinic_name}</td>
                      <td className="px-4 py-3 capitalize">{s.role_type?.replace('_', ' ')}</td>
                      <td className="px-4 py-3">{s.account_status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {tab === 'integrations' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white rounded-xl border border-slate-200 p-5">
            <div className="flex items-center gap-2 font-semibold text-sm text-slate-900 mb-3">
              <Activity className="w-4 h-4 text-teal-600" /> WhatsApp Integration Status
            </div>
            <div className="space-y-2.5">
              {(data?.integrations || []).map((wi) => (
                <div key={wi.id} className="p-3 rounded-lg border border-slate-200 flex items-center justify-between text-xs">
                  <div>
                    <div className="font-semibold text-slate-900">{wi.clinic_name} {wi.doctor_name ? `· ${wi.doctor_name}` : '(Shared)'}</div>
                    <div className="text-slate-500">{wi.display_phone_number} · Slug: {wi.booking_slug}</div>
                  </div>
                  <span className={`px-2 py-0.5 rounded-full font-medium ${wi.status === 'connected' ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>
                    {wi.status}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="bg-white rounded-xl border border-slate-200 p-5">
            <div className="font-semibold text-sm text-slate-900 mb-3">Recent Platform Audit Trail</div>
            <div className="space-y-2 max-h-80 overflow-y-auto">
              {(data?.auditLogs || []).map((al) => (
                <div key={al.id} className="p-2.5 rounded-lg bg-slate-50 text-xs flex justify-between gap-2">
                  <div>
                    <span className="font-semibold text-slate-800">{al.action}</span> · <span className="text-slate-600">{al.entity_type}</span>
                    <div className="text-[11px] text-slate-400">Role: {al.actor_role}</div>
                  </div>
                  <div className="text-[11px] text-slate-400 whitespace-nowrap">{new Date(al.created_at).toLocaleTimeString()}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
