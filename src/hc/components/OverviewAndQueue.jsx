import React, { useState, useEffect, useCallback } from 'react';
import {
  Clock,
  UserPlus,
  PauseCircle,
  PlayCircle,
  ArrowUp,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  RefreshCw,
  Stethoscope,
} from 'lucide-react';
import { hcFetch, getStoredToken } from '../apiClient.js';

const SYMPTOMS = ['Fever', 'Cold', 'Cough', 'Headache', 'Body pain', 'Stomach pain', 'Skin-related issues', 'Other'];

const STATUS_BADGE = {
  booked: 'bg-slate-100 text-slate-700',
  arrived: 'bg-sky-50 text-sky-700',
  waiting: 'bg-amber-50 text-amber-800',
  in_consultation: 'bg-teal-50 text-teal-800 border border-teal-200',
  completed: 'bg-emerald-50 text-emerald-700',
  cancelled: 'bg-rose-50 text-rose-700',
  no_show: 'bg-zinc-100 text-zinc-500',
};

export default function OverviewAndQueue({ user, clinicInfo, mode = 'overview', onOpenPatient }) {
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [selectedDoctor, setSelectedDoctor] = useState(user?.role === 'doctor' ? user.doctor_id : 'all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [patientTypeFilter, setPatientTypeFilter] = useState('all');
  const [queueData, setQueueData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [showBookModal, setShowBookModal] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  const [bookForm, setBookForm] = useState({
    doctorId: user?.doctor_id || clinicInfo?.doctors?.[0]?.id || '',
    patientName: '',
    patientPhone: '',
    patientAge: '',
    patientGender: 'Male',
    visitType: 'walk_in',
    slotStart: '',
    symptoms: [],
    symptomNotes: '',
  });

  const loadQueue = useCallback(async () => {
    try {
      const qs = new URLSearchParams({
        date,
        ...(selectedDoctor && selectedDoctor !== 'all' ? { doctorId: selectedDoctor } : { scope: 'clinic' }),
        status: statusFilter,
        patientType: patientTypeFilter,
      });
      const res = await hcFetch(`/queue/overview?${qs.toString()}`);
      setQueueData(res);
      if (!bookForm.doctorId && res.doctorCards?.[0]) {
        setBookForm((f) => ({ ...f, doctorId: res.doctorCards[0].id }));
      }
    } catch (e) {
      setErr(e.message);
    } finally {
      setLoading(false);
    }
  }, [date, selectedDoctor, statusFilter, patientTypeFilter]);

  useEffect(() => {
    loadQueue();
    const timer = setInterval(loadQueue, 5000); // Fallback polling
    let es = null;
    try {
      const tok = getStoredToken();
      if (tok && typeof EventSource !== 'undefined') {
        es = new EventSource(`/api/hc/queue/stream?token=${encodeURIComponent(tok)}`);
        es.onmessage = (evt) => {
          try {
            const payload = JSON.parse(evt.data);
            if (payload.event === 'queue_updated') loadQueue();
          } catch {}
        };
      }
    } catch {}
    return () => {
      clearInterval(timer);
      es?.close();
    };
  }, [loadQueue]);

  async function updateTokenStatus(tokenId, status) {
    setErr('');
    try {
      await hcFetch('/queue/status', { method: 'PATCH', body: { tokenId, status } });
      await loadQueue();
    } catch (e) {
      setErr(e.message);
    }
  }

  async function prioritizeToken(tokenId) {
    setErr('');
    try {
      await hcFetch('/queue/reorder', {
        method: 'PATCH',
        body: { tokenId, newPosition: 1, priorityLevel: 'priority', reason: 'Staff-authorised priority' },
      });
      await loadQueue();
    } catch (e) {
      setErr(e.message);
    }
  }

  async function togglePause(docCard) {
    const next = docCard.sessionStatus === 'paused' ? 'active' : 'paused';
    await hcFetch('/queue/session', {
      method: 'PATCH',
      body: {
        sessionId: docCard.sessionId,
        doctorId: docCard.id,
        date,
        status: next,
        pausedReason: next === 'paused' ? 'Doctor short break' : null,
      },
    });
    await loadQueue();
  }

  async function handleBookSubmit(e) {
    e.preventDefault();
    setErr('');
    setMsg('');
    try {
      const res = await hcFetch('/queue/book', {
        method: 'POST',
        body: {
          ...bookForm,
          appointmentDate: date,
          bookingSource: user?.role === 'doctor' ? 'doctor' : 'reception',
        },
      });
      setMsg(`Token ${res.token.token_number} generated for ${res.patient.full_name} (Ref: ${res.appointment.booking_ref}).`);
      setShowBookModal(false);
      setBookForm((f) => ({ ...f, patientName: '', patientPhone: '', patientAge: '', symptoms: [], symptomNotes: '' }));
      await loadQueue();
    } catch (e) {
      setErr(e.message);
    }
  }

  const toggleSymptom = (sym) => {
    setBookForm((f) => ({
      ...f,
      symptoms: f.symptoms.includes(sym) ? f.symptoms.filter((s) => s !== sym) : [...f.symptoms, sym],
    }));
  };

  return (
    <div className="space-y-6">
      {/* Header & Controls */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">
            {user?.role === 'doctor'
              ? `${user.full_name} — Doctor Dashboard`
              : mode === 'appointments'
              ? 'Clinic Appointments'
              : 'Unified Multi-Doctor Reception & Live Queue'}
          </h1>
          <p className="text-sm text-slate-500">
            Real-time queue synchronization · Dynamic wait-time estimation · Auto-refreshing every 5s
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <input
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="px-3 py-2 text-xs rounded-lg border border-slate-200 bg-white text-slate-700"
          />
          <button
            onClick={loadQueue}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 bg-white hover:bg-slate-50"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Sync
          </button>
          <button
            onClick={() => setShowBookModal(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg bg-teal-600 hover:bg-teal-700 text-white shadow-sm"
          >
            <UserPlus className="w-3.5 h-3.5" /> Register Walk-In / Booking
          </button>
        </div>
      </div>

      {msg && <div className="p-3 rounded-lg bg-teal-50 border border-teal-200 text-xs text-teal-800 font-medium">{msg}</div>}
      {err && <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700 font-medium">{err}</div>}

      {/* Clinic-wide KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
        {[
          { label: 'Total Today', val: queueData?.stats?.totalAppointments ?? 0 },
          { label: 'Waiting', val: queueData?.stats?.waiting ?? 0, accent: 'text-amber-700' },
          { label: 'Consulting', val: queueData?.stats?.inConsultation ?? 0, accent: 'text-teal-700' },
          { label: 'Completed', val: queueData?.stats?.completed ?? 0, accent: 'text-emerald-700' },
          { label: 'Walk-ins', val: queueData?.stats?.walkIns ?? 0 },
          { label: 'New / Returning', val: `${queueData?.stats?.newRegistrations ?? 0} / ${queueData?.stats?.returningPatients ?? 0}` },
          { label: 'Cancelled', val: queueData?.stats?.cancellations ?? 0 },
          { label: 'No-shows', val: queueData?.stats?.noShows ?? 0 },
        ].map((k) => (
          <div key={k.label} className="bg-white rounded-xl border border-slate-200 p-3.5">
            <div className="text-[11px] text-slate-500">{k.label}</div>
            <div className={`text-xl font-semibold mt-0.5 ${k.accent || 'text-slate-900'}`}>{k.val}</div>
          </div>
        ))}
      </div>

      {/* Multi-Doctor Queue Summary Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {(queueData?.doctorCards || []).map((dc) => {
          const isSelected = selectedDoctor === dc.id;
          return (
            <div
              key={dc.id}
              onClick={() => setSelectedDoctor(isSelected ? 'all' : dc.id)}
              className={`cursor-pointer rounded-xl border p-4 bg-white transition ${
                isSelected ? 'border-teal-600 ring-2 ring-teal-500/20' : 'border-slate-200 hover:border-slate-300'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2">
                    <Stethoscope className="w-4 h-4 text-teal-600" />
                    <span className="font-semibold text-sm text-slate-900">{dc.full_name}</span>
                  </div>
                  <div className="text-xs text-slate-500 mt-0.5">{dc.speciality}</div>
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    togglePause(dc);
                  }}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium ${
                    dc.sessionStatus === 'paused' ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  {dc.sessionStatus === 'paused' ? <PlayCircle className="w-3 h-3" /> : <PauseCircle className="w-3 h-3" />}
                  {dc.sessionStatus === 'paused' ? 'Paused' : 'Active'}
                </button>
              </div>

              <div className="grid grid-cols-3 gap-2 mt-4 pt-3 border-t border-slate-100 text-center">
                <div>
                  <div className="text-[11px] text-slate-400">Waiting</div>
                  <div className="text-base font-semibold text-amber-700">{dc.waitingCount}</div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-400">Consulting</div>
                  <div className="text-base font-semibold text-teal-700">{dc.consultingCount}</div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-400">Active Token</div>
                  <div className="text-base font-semibold text-slate-900 font-mono">{dc.currentToken || '—'}</div>
                </div>
              </div>

              <div className="mt-3 flex items-center justify-between text-xs bg-slate-50 rounded-lg px-3 py-2">
                <span className="text-slate-500 flex items-center gap-1">
                  <Clock className="w-3.5 h-3.5 text-teal-600" /> Next wait:
                </span>
                <span className="font-semibold text-slate-900">
                  {dc.estimatedNextWaitMin}–{dc.estimatedNextWaitMax} min
                  {dc.isStale && <AlertTriangle className="inline w-3.5 h-3.5 text-amber-500 ml-1" title="Estimate potentially stale" />}
                </span>
              </div>
            </div>
          );
        })}
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3 bg-white p-3.5 rounded-xl border border-slate-200">
        {user?.role !== 'doctor' && (
          <select
            value={selectedDoctor}
            onChange={(e) => setSelectedDoctor(e.target.value)}
            className="px-3 py-1.5 text-xs rounded-lg border border-slate-200 bg-slate-50"
          >
            <option value="all">All Doctors</option>
            {(queueData?.doctorCards || []).map((d) => (
              <option key={d.id} value={d.id}>{d.full_name}</option>
            ))}
          </select>
        )}
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="px-3 py-1.5 text-xs rounded-lg border border-slate-200 bg-slate-50"
        >
          <option value="all">All Statuses</option>
          <option value="booked">Booked</option>
          <option value="arrived">Arrived</option>
          <option value="waiting">Waiting</option>
          <option value="in_consultation">In Consultation</option>
          <option value="completed">Completed</option>
          <option value="cancelled">Cancelled</option>
          <option value="no_show">No-show</option>
        </select>
        <select
          value={patientTypeFilter}
          onChange={(e) => setPatientTypeFilter(e.target.value)}
          className="px-3 py-1.5 text-xs rounded-lg border border-slate-200 bg-slate-50"
        >
          <option value="all">New & Returning</option>
          <option value="new">New Patients</option>
          <option value="returning">Returning Patients</option>
        </select>
      </div>

      {/* Live Queue Table */}
      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
              <tr>
                <th className="px-4 py-3">Token</th>
                <th className="px-4 py-3">Patient</th>
                <th className="px-4 py-3">Doctor</th>
                <th className="px-4 py-3">Source / Type</th>
                <th className="px-4 py-3">Est. Wait</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Queue Controls</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading && !queueData ? (
                <tr><td colSpan={7} className="px-4 py-8 text-center text-slate-400">Loading queue...</td></tr>
              ) : (queueData?.tokens || []).length === 0 ? (
                <tr><td colSpan={7} className="px-4 py-8 text-center text-slate-400">No appointments or queue tokens for selected filters.</td></tr>
              ) : (
                (queueData?.tokens || []).map((t) => (
                  <tr key={t.id} className="hover:bg-slate-50/80">
                    <td className="px-4 py-3">
                      <span className="font-mono font-bold text-sm text-slate-900">{t.token_number}</span>
                      {t.priority_level === 'priority' && (
                        <span className="ml-1.5 px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 text-[10px] font-semibold">PRIORITY</span>
                      )}
                      <div className="text-[10px] text-slate-400">{t.booking_ref}</div>
                    </td>
                    <td className="px-4 py-3">
                      <button
                        type="button"
                        onClick={() => onOpenPatient?.(t.patient_id)}
                        className="font-semibold text-slate-900 hover:text-teal-700 text-left"
                      >
                        {t.patient_name}
                      </button>
                      <div className="text-slate-500">{t.patient_phone} · {t.patient_type}</div>
                      {Array.isArray(t.symptoms_json) && t.symptoms_json.length > 0 && (
                        <div className="text-[11px] text-slate-400 mt-0.5">Symptoms: {t.symptoms_json.join(', ')}</div>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-slate-800">{t.doctor_name}</div>
                      <div className="text-slate-400">{t.slot_start || 'Walk-in'}</div>
                    </td>
                    <td className="px-4 py-3 capitalize">
                      <div>{t.booking_source}</div>
                      <div className="text-slate-400">{t.visit_type?.replace('_', ' ')}</div>
                    </td>
                    <td className="px-4 py-3">
                      {t.status === 'completed' || t.status === 'cancelled' || t.status === 'no_show' ? (
                        <span className="text-slate-400">—</span>
                      ) : t.status === 'in_consultation' ? (
                        <span className="text-teal-700 font-medium">In room</span>
                      ) : (
                        <span className="font-semibold text-slate-800">
                          {t.estimated_wait_min}–{t.estimated_wait_max} min
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <span className={`px-2 py-1 rounded-full text-[11px] font-medium capitalize ${STATUS_BADGE[t.status] || 'bg-slate-100'}`}>
                        {t.status.replace('_', ' ')}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {['booked', 'arrived'].includes(t.status) && (
                          <button onClick={() => updateTokenStatus(t.id, 'waiting')} className="px-2 py-1 rounded bg-amber-50 text-amber-800 hover:bg-amber-100 font-medium">
                            Check-in
                          </button>
                        )}
                        {['booked', 'arrived', 'waiting'].includes(t.status) && (
                          <>
                            <button onClick={() => updateTokenStatus(t.id, 'in_consultation')} className="px-2 py-1 rounded bg-teal-600 text-white hover:bg-teal-700 font-medium">
                              Start Consult
                            </button>
                            <button onClick={() => prioritizeToken(t.id)} title="Move to front (authorised)" className="p-1 rounded border border-slate-200 hover:bg-slate-100">
                              <ArrowUp className="w-3.5 h-3.5 text-slate-600" />
                            </button>
                          </>
                        )}
                        {t.status === 'in_consultation' && (
                          <button onClick={() => updateTokenStatus(t.id, 'completed')} className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-600 text-white hover:bg-emerald-700 font-medium">
                            <CheckCircle2 className="w-3 h-3" /> Complete
                          </button>
                        )}
                        {['booked', 'arrived', 'waiting'].includes(t.status) && (
                          <>
                            <button onClick={() => updateTokenStatus(t.id, 'no_show')} className="px-2 py-1 rounded border border-slate-200 text-slate-600 hover:bg-slate-100">
                              No-show
                            </button>
                            <button onClick={() => updateTokenStatus(t.id, 'cancelled')} className="p-1 rounded text-rose-600 hover:bg-rose-50" title="Cancel">
                              <XCircle className="w-3.5 h-3.5" />
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Register Walk-In / Appointment Modal */}
      {showBookModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form onSubmit={handleBookSubmit} className="bg-white rounded-2xl border border-slate-200 shadow-xl w-full max-w-lg p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-semibold text-slate-900">New Walk-In / Appointment</h3>
              <button type="button" onClick={() => setShowBookModal(false)} className="text-xs text-slate-500 hover:text-slate-800">Close</button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Doctor</label>
                <select required value={bookForm.doctorId} onChange={(e) => setBookForm({ ...bookForm, doctorId: e.target.value })} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300">
                  {(queueData?.doctorCards || []).map((d) => (
                    <option key={d.id} value={d.id}>{d.full_name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Visit Type</label>
                <select value={bookForm.visitType} onChange={(e) => setBookForm({ ...bookForm, visitType: e.target.value })} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300">
                  <option value="walk_in">Walk-in (Immediate Queue)</option>
                  <option value="scheduled">Scheduled Appointment</option>
                  <option value="follow_up">Follow-up Visit</option>
                </select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <input required placeholder="Patient Full Name *" value={bookForm.patientName} onChange={(e) => setBookForm({ ...bookForm, patientName: e.target.value })} className="px-3 py-2 text-sm rounded-lg border border-slate-300" />
              <input required placeholder="Phone (+91...) *" value={bookForm.patientPhone} onChange={(e) => setBookForm({ ...bookForm, patientPhone: e.target.value })} className="px-3 py-2 text-sm rounded-lg border border-slate-300" />
            </div>
            <div className="grid grid-cols-3 gap-3">
              <input type="number" placeholder="Age" value={bookForm.patientAge} onChange={(e) => setBookForm({ ...bookForm, patientAge: e.target.value })} className="px-3 py-2 text-sm rounded-lg border border-slate-300" />
              <select value={bookForm.patientGender} onChange={(e) => setBookForm({ ...bookForm, patientGender: e.target.value })} className="px-3 py-2 text-sm rounded-lg border border-slate-300">
                <option value="Male">Male</option>
                <option value="Female">Female</option>
                <option value="Other">Other</option>
              </select>
              <input type="time" value={bookForm.slotStart} onChange={(e) => setBookForm({ ...bookForm, slotStart: e.target.value })} className="px-3 py-2 text-sm rounded-lg border border-slate-300" />
            </div>
            <div>
              <div className="text-xs font-medium text-slate-700 mb-1.5">Symptoms (Doctor preparation only — non-diagnostic)</div>
              <div className="flex flex-wrap gap-1.5">
                {SYMPTOMS.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => toggleSymptom(s)}
                    className={`px-2.5 py-1 rounded-full text-xs border ${
                      bookForm.symptoms.includes(s) ? 'bg-teal-600 text-white border-teal-600' : 'bg-slate-50 text-slate-600 border-slate-200'
                    }`}
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
            <input placeholder="Additional symptom notes (optional)" value={bookForm.symptomNotes} onChange={(e) => setBookForm({ ...bookForm, symptomNotes: e.target.value })} className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300" />
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setShowBookModal(false)} className="px-4 py-2 text-xs rounded-lg border border-slate-200">Cancel</button>
              <button type="submit" className="px-5 py-2 text-xs font-medium rounded-lg bg-teal-600 text-white hover:bg-teal-700">Confirm & Issue Token</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
