import React, { useState, useEffect } from 'react';
import { Clock, ShieldCheck, FileText, MapPin, Globe, ArrowLeft, Printer, CheckCircle2 } from 'lucide-react';
import { hcFetch } from '../apiClient.js';
import { PATIENT_I18N } from '../i18n.js';

export function PatientQueuePortal({ initialRef = '', onNavigate }) {
  const [lang, setLang] = useState('en');
  const t = PATIENT_I18N[lang];
  const [refOrPhone, setRefOrPhone] = useState(initialRef);
  const [otpSent, setOtpSent] = useState(false);
  const [otp, setOtp] = useState('');
  const [demoOtp, setDemoOtp] = useState('');
  const [patientToken, setPatientToken] = useState('');
  const [bookings, setBookings] = useState([]);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');

  async function requestOtp(e) {
    e.preventDefault();
    setErr('');
    try {
      const isPhone = /^\+?\d[\d\s-]{8,}$/.test(refOrPhone.trim());
      const res = await hcFetch('/patient-portal/request-otp', {
        method: 'POST',
        body: isPhone ? { phone: refOrPhone.trim() } : { bookingRef: refOrPhone.trim() },
        token: '',
      });
      setOtpSent(true);
      setDemoOtp(res.demoOtpPreview || '');
      setMsg(`OTP sent to ${res.maskedPhone}`);
    } catch (e) {
      setErr(e.message);
    }
  }

  async function verifyOtp(e) {
    e.preventDefault();
    setErr('');
    try {
      const isPhone = /^\+?\d[\d\s-]{8,}$/.test(refOrPhone.trim());
      const res = await hcFetch('/patient-portal/verify-otp', {
        method: 'POST',
        body: { ...(isPhone ? { phone: refOrPhone.trim() } : { bookingRef: refOrPhone.trim() }), otp },
        token: '',
      });
      setPatientToken(res.patientToken);
      const live = await hcFetch('/patient-portal/live', { token: res.patientToken });
      setBookings(live.bookings || []);
    } catch (e) {
      setErr(e.message);
    }
  }

  async function handleAction(appointmentId, action) {
    let body = { appointmentId, action };
    if (action === 'reschedule') {
      const d = prompt('Enter new date (YYYY-MM-DD):', new Date(Date.now() + 86400000).toISOString().slice(0, 10));
      if (!d) return;
      body.newDate = d;
    }
    await hcFetch('/patient-portal/action', { method: 'POST', body, token: patientToken });
    const live = await hcFetch('/patient-portal/live', { token: patientToken });
    setBookings(live.bookings || []);
  }

  return (
    <div className="min-h-screen bg-slate-50 p-4 md:p-8">
      <div className="max-w-xl mx-auto space-y-5">
        <div className="flex items-center justify-between">
          <button onClick={() => onNavigate('/')} className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900">
            <ArrowLeft className="w-3.5 h-3.5" /> Clinic Login
          </button>
          <div className="flex items-center gap-1.5">
            <Globe className="w-3.5 h-3.5 text-slate-500" />
            {['en', 'hi', 'mr'].map((l) => (
              <button key={l} onClick={() => setLang(l)} className={`px-2 py-1 rounded text-xs font-medium ${lang === l ? 'bg-slate-900 text-white' : 'bg-white border border-slate-200 text-slate-600'}`}>
                {PATIENT_I18N[l].langName}
              </button>
            ))}
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-4">
          <h1 className="text-xl font-semibold text-slate-900">{t.portalTitle}</h1>
          <p className="text-xs text-slate-500">{t.portalSub}</p>

          {err && <div className="p-3 rounded-lg bg-rose-50 text-xs text-rose-700">{err}</div>}
          {msg && <div className="p-3 rounded-lg bg-teal-50 text-xs text-teal-800">{msg}</div>}

          {!patientToken ? (
            <form onSubmit={otpSent ? verifyOtp : requestOtp} className="space-y-3">
              <input
                required
                value={refOrPhone}
                onChange={(e) => setRefOrPhone(e.target.value)}
                placeholder={t.enterRefOrPhone}
                className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-300"
              />
              {otpSent && (
                <div className="space-y-1.5">
                  <input
                    required
                    value={otp}
                    onChange={(e) => setOtp(e.target.value)}
                    placeholder={t.enterOtp}
                    className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-300"
                  />
                  {demoOtp && <div className="text-[11px] text-teal-700 font-mono">Sandbox Demo OTP: {demoOtp}</div>}
                </div>
              )}
              <button type="submit" className="w-full py-2.5 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-sm font-medium">
                {otpSent ? t.verifyOtp : t.sendOtp}
              </button>
            </form>
          ) : (
            <div className="space-y-4">
              {bookings.map((b) => (
                <div key={b.appointment_id} className="p-4 rounded-xl border border-slate-200 bg-slate-50/70 space-y-3">
                  <div className="flex justify-between items-start">
                    <div>
                      <div className="font-semibold text-slate-900">{b.doctor_name}</div>
                      <div className="text-xs text-slate-500">{b.clinic_name} · {b.appointment_date} {b.slot_start}</div>
                    </div>
                    <div className="text-right">
                      <div className="text-[10px] uppercase text-slate-400">{t.tokenLabel}</div>
                      <div className="text-2xl font-bold font-mono text-teal-700">{b.token_number || '—'}</div>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-xs bg-white p-3 rounded-lg border border-slate-200">
                    <div>
                      <div className="text-slate-400">{t.estWait}</div>
                      <div className="font-semibold text-slate-900 flex items-center gap-1 mt-0.5">
                        <Clock className="w-3.5 h-3.5 text-teal-600" /> {b.estimated_wait_min ?? 0}–{b.estimated_wait_max ?? 15} {t.minutes}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-400">{t.status}</div>
                      <div className="font-semibold capitalize text-slate-900 mt-0.5">{(b.queue_status || b.appointment_status).replace('_', ' ')}</div>
                    </div>
                  </div>
                  {b.estimate_stale && <div className="text-[11px] text-amber-700 bg-amber-50 p-2 rounded">{t.staleWarning}</div>}
                  <div className="text-xs text-slate-500 flex items-center gap-1"><MapPin className="w-3.5 h-3.5" /> {b.clinic_address}</div>
                  {['booked', 'arrived', 'waiting'].includes(b.appointment_status) && (
                    <div className="flex gap-2 pt-1">
                      <button onClick={() => handleAction(b.appointment_id, 'reschedule')} className="flex-1 py-2 rounded-lg border border-slate-300 bg-white text-xs font-medium">{t.reschedule}</button>
                      <button onClick={() => handleAction(b.appointment_id, 'cancel')} className="flex-1 py-2 rounded-lg bg-rose-50 text-rose-700 text-xs font-medium">{t.cancelBooking}</button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          <div className="pt-3 border-t border-slate-100 text-[11px] text-slate-500">{t.paperNotice}</div>
        </div>
      </div>
    </div>
  );
}

export function DoctorPublicBookingPage({ slug, onNavigate }) {
  const [doc, setDoc] = useState(null);
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [slots, setSlots] = useState([]);
  const [slotStart, setSlotStart] = useState('');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [result, setResult] = useState(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    hcFetch(`/clinic/doctor-by-slug?slug=${encodeURIComponent(slug)}`, { token: '' })
      .then((res) => setDoc(res.doctor))
      .catch((e) => setErr(e.message));
  }, [slug]);

  useEffect(() => {
    if (!doc) return;
    hcFetch(`/queue/slots?clinicId=${doc.clinic_id}&doctorId=${doc.id}&date=${date}`, { token: '' })
      .then((res) => {
        const open = (res.slots || []).filter((s) => s.available);
        setSlots(open);
        if (open[0]) setSlotStart(open[0].time);
      })
      .catch(() => {});
  }, [doc, date]);

  async function submitBooking(e) {
    e.preventDefault();
    setErr('');
    try {
      const res = await hcFetch('/patient-portal/book', {
        method: 'POST',
        body: { clinicId: doc.clinic_id, doctorId: doc.id, patientName: name, patientPhone: phone, appointmentDate: date, slotStart },
        token: '',
      });
      setResult(res);
    } catch (e) {
      setErr(e.message);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 p-4 md:p-8">
      <div className="max-w-md mx-auto bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-4">
        <button onClick={() => onNavigate('/')} className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-900">
          <ArrowLeft className="w-3.5 h-3.5" /> Back
        </button>
        {err && <div className="p-3 rounded-lg bg-rose-50 text-xs text-rose-700">{err}</div>}
        {doc && !result && (
          <form onSubmit={submitBooking} className="space-y-3">
            <div>
              <div className="text-xs font-semibold text-teal-700 uppercase">Direct Doctor Booking</div>
              <h1 className="text-xl font-semibold text-slate-900 mt-0.5">{doc.full_name}</h1>
              <div className="text-xs text-slate-500">{doc.qualifications} · {doc.speciality}</div>
              <div className="text-xs text-slate-500 mt-1">{doc.clinic_name} · Fee ₹{doc.consultation_fee || doc.default_consultation_fee}</div>
            </div>
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300" />
            <select value={slotStart} onChange={(e) => setSlotStart(e.target.value)} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300">
              {slots.map((s) => <option key={s.time} value={s.time}>{s.time}</option>)}
            </select>
            <input required placeholder="Patient Full Name *" value={name} onChange={(e) => setName(e.target.value)} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300" />
            <input required placeholder="Mobile Number (+91...) *" value={phone} onChange={(e) => setPhone(e.target.value)} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300" />
            <button type="submit" className="w-full py-2.5 rounded-lg bg-teal-600 text-white text-sm font-medium">Confirm Appointment & Get Token</button>
          </form>
        )}
        {result && (
          <div className="space-y-3 text-center py-4">
            <CheckCircle2 className="w-10 h-10 text-emerald-600 mx-auto" />
            <h2 className="text-lg font-semibold text-slate-900">Appointment Confirmed</h2>
            <div className="text-3xl font-bold font-mono text-teal-700">{result.token.token_number}</div>
            <div className="text-xs text-slate-600">Ref: {result.appointment.booking_ref} · Est. wait: {result.token.estimated_wait_min}–{result.token.estimated_wait_max} min</div>
            <button onClick={() => onNavigate(`/patient?ref=${result.appointment.booking_ref}`)} className="w-full py-2.5 rounded-lg bg-slate-900 text-white text-xs font-medium">
              Track Live Queue
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export function PatientConsentPage({ token, onNavigate }) {
  const [info, setInfo] = useState(null);
  const [otp, setOtp] = useState('');
  const [demoOtp, setDemoOtp] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [selectedDocs, setSelectedDocs] = useState([]);
  const [statusMsg, setStatusMsg] = useState('');
  const [err, setErr] = useState('');

  useEffect(() => {
    hcFetch(`/consent/public?token=${encodeURIComponent(token)}`, { token: '' })
      .then((res) => setInfo(res))
      .catch((e) => setErr(e.message));
  }, [token]);

  async function requestOtp() {
    const res = await hcFetch('/consent/request-otp', { method: 'POST', body: { token }, token: '' });
    setOtpSent(true);
    setDemoOtp(res.demoOtpPreview || '');
  }

  async function submitDecision(decision) {
    setErr('');
    try {
      const res = await hcFetch('/consent/respond', {
        method: 'POST',
        body: { token, otp, decision, selectedDocumentIds: selectedDocs },
        token: '',
      });
      setStatusMsg(`Decision recorded: ${res.status}. Audit log updated.`);
    } catch (e) {
      setErr(e.message);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 p-4 md:p-8">
      <div className="max-w-lg mx-auto bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-4">
        <div className="flex items-center gap-2 text-teal-700 font-semibold text-sm">
          <ShieldCheck className="w-5 h-5" /> Medical Record Access Consent
        </div>
        {err && <div className="p-3 rounded-lg bg-rose-50 text-xs text-rose-700">{err}</div>}
        {statusMsg ? (
          <div className="p-4 rounded-xl bg-teal-50 border border-teal-200 text-sm text-teal-900 space-y-3">
            <div className="font-semibold">{statusMsg}</div>
            <button onClick={() => onNavigate('/')} className="px-4 py-2 rounded-lg bg-slate-900 text-white text-xs">Done</button>
          </div>
        ) : info?.consentRequest ? (
          <>
            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-1.5">
              <div><strong>Doctor Requesting:</strong> {info.consentRequest.requesting_doctor_name}</div>
              <div><strong>Clinic:</strong> {info.consentRequest.clinic_name}</div>
              <div><strong>Purpose:</strong> {info.consentRequest.purpose}</div>
              <div><strong>Duration:</strong> {info.consentRequest.requested_duration_hours} hours (for one-time)</div>
              <div><strong>Requested Categories:</strong> {(info.consentRequest.requested_categories_json || []).join(', ')}</div>
            </div>

            {info.selectableDocuments?.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-xs font-semibold text-slate-700">Select Specific Documents (optional — leave unchecked for requested categories):</div>
                {info.selectableDocuments.map((d) => (
                  <label key={d.id} className="flex items-center gap-2 text-xs p-2 rounded border border-slate-200">
                    <input type="checkbox" checked={selectedDocs.includes(d.id)} onChange={(e) => setSelectedDocs(e.target.checked ? [...selectedDocs, d.id] : selectedDocs.filter((x) => x !== d.id))} />
                    <span>{d.title} ({d.document_date})</span>
                  </label>
                ))}
              </div>
            )}

            {!otpSent ? (
              <button onClick={requestOtp} className="w-full py-2.5 rounded-lg bg-slate-900 text-white text-xs font-medium">
                Verify Identity via OTP ({info.consentRequest.masked_phone})
              </button>
            ) : (
              <div className="space-y-3">
                <input value={otp} onChange={(e) => setOtp(e.target.value)} placeholder="Enter 6-digit OTP" className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300" />
                {demoOtp && <div className="text-[11px] text-teal-700 font-mono">Sandbox Demo OTP: {demoOtp}</div>}
                <div className="grid grid-cols-1 gap-2">
                  <button onClick={() => submitDecision('one_time')} className="py-2.5 rounded-lg bg-teal-600 text-white text-xs font-medium">A. Allow One-Time Access</button>
                  <button onClick={() => submitDecision('clinic_ongoing')} className="py-2.5 rounded-lg bg-slate-900 text-white text-xs font-medium">B. Allow Ongoing Access in This Clinic</button>
                  <button onClick={() => submitDecision('denied')} className="py-2.5 rounded-lg bg-rose-50 text-rose-700 text-xs font-medium">C. Deny Access</button>
                </div>
              </div>
            )}
          </>
        ) : (
          <div className="text-xs text-slate-400">Loading consent request...</div>
        )}
      </div>
    </div>
  );
}

export function VisitPackPublicPage({ token, onNavigate }) {
  const [meta, setMeta] = useState(null);
  const [otp, setOtp] = useState('');
  const [demoOtp, setDemoOtp] = useState('');
  const [pack, setPack] = useState(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    hcFetch('/visit-packs/request-otp', { method: 'POST', body: { token }, token: '' })
      .then((res) => {
        setMeta(res);
        setDemoOtp(res.demoOtpPreview || '');
      })
      .catch((e) => setErr(e.message));
  }, [token]);

  async function unlockPack(e) {
    e.preventDefault();
    setErr('');
    try {
      const res = await hcFetch('/visit-packs/access', { method: 'POST', body: { token, otp }, token: '' });
      setPack(res.visitPack);
    } catch (e) {
      setErr(e.message);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 p-4 md:p-8">
      <div className="max-w-2xl mx-auto bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 font-semibold text-sm text-teal-700">
            <FileText className="w-5 h-5" /> Digital Visit Pack
          </div>
          {pack && (
            <button onClick={() => window.print()} className="no-print inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-900 text-white text-xs">
              <Printer className="w-3.5 h-3.5" /> Print / Save PDF
            </button>
          )}
        </div>
        {err && <div className="p-3 rounded-lg bg-rose-50 text-xs text-rose-700">{err}</div>}

        {!pack ? (
          <form onSubmit={unlockPack} className="space-y-3">
            {meta && <div className="text-xs text-slate-600">{meta.clinicName} · {meta.doctorName} · OTP sent to {meta.maskedPhone}</div>}
            <input required value={otp} onChange={(e) => setOtp(e.target.value)} placeholder="Enter 6-digit OTP to download" className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-300" />
            {demoOtp && <div className="text-[11px] text-teal-700 font-mono">Sandbox Demo OTP: {demoOtp}</div>}
            <button type="submit" className="w-full py-2.5 rounded-lg bg-teal-600 text-white text-sm font-medium">Verify OTP & Open Visit Pack</button>
          </form>
        ) : (
          <div className="space-y-4 text-xs">
            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200">
              <div className="font-semibold text-base text-slate-900">{pack.summary_json?.clinic?.name}</div>
              <div className="text-slate-500">{pack.summary_json?.clinic?.address}</div>
              <div className="mt-2 pt-2 border-t border-slate-200 flex justify-between">
                <span><strong>Patient:</strong> {pack.summary_json?.patient?.name} ({pack.summary_json?.patient?.code})</span>
                <span><strong>Doctor:</strong> {pack.summary_json?.doctor?.name} ({pack.summary_json?.doctor?.regNo})</span>
              </div>
            </div>
            <div className="p-4 rounded-xl border border-slate-200 space-y-1">
              <div className="font-semibold text-slate-900">Consultation Summary</div>
              <div>{pack.summary_json?.consultationSummary}</div>
              {pack.summary_json?.diagnosis && <div><strong>Diagnosis:</strong> {pack.summary_json.diagnosis}</div>}
              {pack.summary_json?.nextAppointmentDate && <div><strong>Next Follow-Up:</strong> {pack.summary_json.nextAppointmentDate}</div>}
            </div>
            {pack.summary_json?.prescription && (
              <div className="p-4 rounded-xl border border-teal-200 bg-teal-50/40 space-y-1">
                <div className="font-semibold text-slate-900">Prescription</div>
                {(pack.summary_json.prescription.items_json || []).map((it, i) => (
                  <div key={i}>• {it.drug} — {it.dose} ({it.duration})</div>
                ))}
              </div>
            )}
            {pack.summary_json?.bill && (
              <div className="p-4 rounded-xl border border-slate-200 flex justify-between">
                <span><strong>Bill:</strong> {pack.summary_json.bill.bill_number} ({pack.summary_json.bill.status})</span>
                <span className="font-semibold">Total ₹{pack.summary_json.bill.total_amount} · Paid ₹{pack.summary_json.bill.paid_amount}</span>
              </div>
            )}
            <button onClick={() => onNavigate('/')} className="no-print text-xs text-slate-500 hover:text-slate-900">Return Home</button>
          </div>
        )}
      </div>
    </div>
  );
}
