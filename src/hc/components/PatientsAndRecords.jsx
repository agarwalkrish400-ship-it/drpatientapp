import React, { useState, useEffect } from 'react';
import {
  Search,
  UserPlus,
  FileText,
  Upload,
  ShieldAlert,
  ShieldCheck,
  Lock,
  Pill,
  CalendarClock,
  PackageCheck,
} from 'lucide-react';
import { hcFetch } from '../apiClient.js';

export default function PatientsAndRecords({ user, initialPatientId, onNavigate }) {
  const [patients, setPatients] = useState([]);
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState(initialPatientId || '');
  const [timeline, setTimeline] = useState(null);
  const [consents, setConsents] = useState({ requests: [], consents: [] });
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [showNewPatient, setShowNewPatient] = useState(false);

  const [newPt, setNewPt] = useState({
    fullName: '',
    phone: '',
    age: '',
    gender: 'Male',
    address: '',
    knownAllergies: '',
    chronicConditions: '',
    preferredLanguage: 'en',
  });

  const [noteForm, setNoteForm] = useState({
    chiefComplaint: '',
    clinicalNotes: '',
    diagnosis: '',
    bp: '120/80',
    temp: '98.6 F',
    advice: '',
    followUpDate: '',
    visibility: 'doctor_only',
  });

  const [rxForm, setRxForm] = useState({
    prescriptionType: 'typed',
    drug: '',
    dose: '',
    duration: '',
    notes: '',
    fileUrl: '',
  });

  const [docForm, setDocForm] = useState({
    category: 'lab_report',
    title: '',
    documentDate: new Date().toISOString().slice(0, 10),
    fileName: '',
    fileMime: 'application/pdf',
    fileSize: 0,
    fileDataUrl: '',
    visibility: 'clinic_shared',
    notes: '',
    ocrText: '',
  });
  const [summaryDraft, setSummaryDraft] = useState(null);

  function handleFileSelect(file, target) {
    if (!file) return;
    if (file.size > 3 * 1024 * 1024) {
      setErr('File size must be under 3 MB for inline upload.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      if (target === 'rx') {
        setRxForm((f) => ({ ...f, fileUrl: dataUrl }));
      } else {
        setDocForm((f) => ({
          ...f,
          fileName: file.name,
          fileMime: file.type || 'application/octet-stream',
          fileSize: file.size,
          fileDataUrl: dataUrl,
          title: f.title || file.name.replace(/\.[^.]+$/, ''),
        }));
      }
    };
    reader.readAsDataURL(file);
  }

  async function loadPatients() {
    const res = await hcFetch(`/patients?q=${encodeURIComponent(search)}`);
    setPatients(res.patients || []);
    if (!selectedId && res.patients?.[0]) {
      setSelectedId(res.patients[0].id);
    }
  }

  async function loadTimeline(ptId) {
    if (!ptId) return;
    setErr('');
    try {
      const res = await hcFetch(`/patients/timeline?patientId=${ptId}`);
      setTimeline(res);
      const cRes = await hcFetch(`/consent/patient-list?patientId=${ptId}`).catch(() => ({ requests: [], consents: [] }));
      setConsents(cRes);
    } catch (e) {
      setErr(e.message);
    }
  }

  useEffect(() => {
    loadPatients();
  }, [search]);

  useEffect(() => {
    if (initialPatientId) setSelectedId(initialPatientId);
  }, [initialPatientId]);

  useEffect(() => {
    if (selectedId) loadTimeline(selectedId);
  }, [selectedId]);

  async function registerPatient(e) {
    e.preventDefault();
    setErr('');
    setMsg('');
    try {
      const res = await hcFetch('/patients', { method: 'POST', body: newPt });
      setMsg(`Patient ${res.patient.full_name} (${res.patient.patient_code}) registered.`);
      setShowNewPatient(false);
      setNewPt({ fullName: '', phone: '', age: '', gender: 'Male', address: '', knownAllergies: '', chronicConditions: '', preferredLanguage: 'en' });
      await loadPatients();
      setSelectedId(res.patient.id);
    } catch (e) {
      setErr(e.message);
    }
  }

  async function saveConsultation(e) {
    e.preventDefault();
    setErr('');
    setMsg('');
    try {
      await hcFetch('/records/consultations', {
        method: 'POST',
        body: {
          patientId: selectedId,
          chiefComplaint: noteForm.chiefComplaint,
          clinicalNotes: noteForm.clinicalNotes,
          diagnosis: noteForm.diagnosis,
          vitals: { bp: noteForm.bp, temp: noteForm.temp },
          advice: noteForm.advice,
          followUpDate: noteForm.followUpDate || null,
          visibility: noteForm.visibility,
        },
      });
      setMsg('Consultation note recorded.');
      setNoteForm({ ...noteForm, chiefComplaint: '', clinicalNotes: '', diagnosis: '', advice: '', followUpDate: '' });
      loadTimeline(selectedId);
    } catch (e) {
      setErr(e.message);
    }
  }

  async function savePrescription(e) {
    e.preventDefault();
    setErr('');
    setMsg('');
    try {
      await hcFetch('/records/prescriptions', {
        method: 'POST',
        body: {
          patientId: selectedId,
          prescriptionType: rxForm.prescriptionType,
          fileUrl: rxForm.fileUrl || null,
          items: rxForm.drug ? [{ drug: rxForm.drug, dose: rxForm.dose, duration: rxForm.duration }] : [],
          notes: rxForm.notes,
        },
      });
      setMsg('Prescription saved.');
      setRxForm({ prescriptionType: 'typed', drug: '', dose: '', duration: '', notes: '', fileUrl: '' });
      loadTimeline(selectedId);
    } catch (e) {
      setErr(e.message);
    }
  }

  async function uploadDocument(e) {
    e.preventDefault();
    setErr('');
    setMsg('');
    try {
      await hcFetch('/records/documents', {
        method: 'POST',
        body: {
          patientId: selectedId,
          ...docForm,
          fileName: docForm.fileName || `${docForm.title.toLowerCase().replace(/\s+/g, '_')}.pdf`,
        },
      });
      setMsg('Medical document uploaded.');
      setDocForm({
        category: 'lab_report',
        title: '',
        documentDate: new Date().toISOString().slice(0, 10),
        fileName: '',
        fileMime: 'application/pdf',
        fileSize: 0,
        fileDataUrl: '',
        visibility: 'clinic_shared',
        notes: '',
        ocrText: '',
      });
      loadTimeline(selectedId);
    } catch (e) {
      setErr(e.message);
    }
  }

  async function requestConsent() {
    setErr('');
    setMsg('');
    try {
      const res = await hcFetch('/consent/request', {
        method: 'POST',
        body: {
          patientId: selectedId,
          requestedCategories: ['prescriptions', 'consultation_summaries', 'reports'],
          purpose: 'Review prior clinic history for continuity of care',
          durationHours: 24,
        },
      });
      setMsg(`Consent request sent via WhatsApp! Patient approval link: ${res.consentLink}`);
      loadTimeline(selectedId);
    } catch (e) {
      setErr(e.message);
    }
  }

  async function revokeConsent(consentId) {
    await hcFetch('/consent/revoke', { method: 'POST', body: { consentId } });
    setMsg('Consent revoked. Future cross-doctor access blocked while retaining legally required clinic records.');
    loadTimeline(selectedId);
  }

  async function generateVisitPack() {
    setErr('');
    setMsg('');
    try {
      const res = await hcFetch('/visit-packs/generate', {
        method: 'POST',
        body: { patientId: selectedId },
      });
      setMsg(`Digital Visit Pack generated & queued for WhatsApp! Patient link: ${res.packLink}`);
    } catch (e) {
      setErr(e.message);
    }
  }

  const isDoctor = user?.role === 'doctor';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">Patient Directory & Medical Records</h1>
          <p className="text-sm text-slate-500">Chronological clinical timeline · Hybrid patient-controlled record sharing · DPDP compliant</p>
        </div>
        <button
          onClick={() => setShowNewPatient(!showNewPatient)}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800"
        >
          <UserPlus className="w-3.5 h-3.5" /> Register Patient
        </button>
      </div>

      {msg && <div className="p-3 rounded-lg bg-teal-50 border border-teal-200 text-xs text-teal-800 font-medium">{msg}</div>}
      {err && <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700 font-medium">{err}</div>}

      {showNewPatient && (
        <form onSubmit={registerPatient} className="bg-white rounded-xl border border-slate-200 p-5 grid grid-cols-1 md:grid-cols-4 gap-3">
          <input required placeholder="Full Name *" value={newPt.fullName} onChange={(e) => setNewPt({ ...newPt, fullName: e.target.value })} className="px-3 py-2 text-sm rounded-lg border border-slate-300" />
          <input required placeholder="Phone *" value={newPt.phone} onChange={(e) => setNewPt({ ...newPt, phone: e.target.value })} className="px-3 py-2 text-sm rounded-lg border border-slate-300" />
          <input type="number" placeholder="Age" value={newPt.age} onChange={(e) => setNewPt({ ...newPt, age: e.target.value })} className="px-3 py-2 text-sm rounded-lg border border-slate-300" />
          <select value={newPt.gender} onChange={(e) => setNewPt({ ...newPt, gender: e.target.value })} className="px-3 py-2 text-sm rounded-lg border border-slate-300">
            <option value="Male">Male</option>
            <option value="Female">Female</option>
            <option value="Other">Other</option>
          </select>
          <input placeholder="Known Allergies" value={newPt.knownAllergies} onChange={(e) => setNewPt({ ...newPt, knownAllergies: e.target.value })} className="px-3 py-2 text-sm rounded-lg border border-slate-300" />
          <input placeholder="Chronic Conditions" value={newPt.chronicConditions} onChange={(e) => setNewPt({ ...newPt, chronicConditions: e.target.value })} className="px-3 py-2 text-sm rounded-lg border border-slate-300" />
          <select value={newPt.preferredLanguage} onChange={(e) => setNewPt({ ...newPt, preferredLanguage: e.target.value })} className="px-3 py-2 text-sm rounded-lg border border-slate-300">
            <option value="en">English</option>
            <option value="hi">Hindi</option>
            <option value="mr">Marathi</option>
          </select>
          <button type="submit" className="px-4 py-2 rounded-lg bg-teal-600 text-white text-sm font-medium">Save Patient</button>
        </form>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left Patient List */}
        <div className="lg:col-span-4 bg-white rounded-xl border border-slate-200 overflow-hidden flex flex-col max-h-[760px]">
          <div className="p-3 border-b border-slate-100">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search name, phone, PAT ID..."
                className="w-full pl-9 pr-3 py-2 text-xs rounded-lg border border-slate-200 bg-slate-50"
              />
            </div>
          </div>
          <div className="divide-y divide-slate-100 overflow-y-auto">
            {patients.map((p) => (
              <button
                key={p.id}
                onClick={() => setSelectedId(p.id)}
                className={`w-full text-left p-3.5 transition ${
                  selectedId === p.id ? 'bg-teal-50/70 border-l-4 border-teal-600' : 'hover:bg-slate-50'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-sm text-slate-900">{p.full_name}</span>
                  <span className="text-[11px] font-mono text-slate-400">{p.patient_code}</span>
                </div>
                <div className="text-xs text-slate-500 mt-0.5">{p.phone} · {p.age ? `${p.age}y` : ''} {p.gender}</div>
                {p.known_allergies && p.known_allergies !== 'None known' && (
                  <div className="text-[11px] text-rose-600 mt-1">Allergy: {p.known_allergies}</div>
                )}
              </button>
            ))}
          </div>
        </div>

        {/* Right Patient Timeline & Records */}
        <div className="lg:col-span-8 space-y-5">
          {timeline?.patient ? (
            <>
              {/* Patient Header Card */}
              <div className="bg-white rounded-xl border border-slate-200 p-5 flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-xl font-semibold text-slate-900">{timeline.patient.full_name}</h2>
                    <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-600 text-xs font-mono">{timeline.patient.patient_code}</span>
                  </div>
                  <div className="text-xs text-slate-500 mt-1">
                    {timeline.patient.phone} · {timeline.patient.age} yrs · {timeline.patient.gender} · {timeline.patient.address || 'Mumbai'}
                  </div>
                  <div className="flex flex-wrap gap-2 mt-3 text-xs">
                    <span className="px-2.5 py-1 rounded-md bg-rose-50 text-rose-700">Allergies: {timeline.patient.known_allergies || 'None'}</span>
                    <span className="px-2.5 py-1 rounded-md bg-slate-100 text-slate-700">Conditions: {timeline.patient.chronic_conditions || 'None'}</span>
                    <span className="px-2.5 py-1 rounded-md bg-sky-50 text-sky-700">Meds: {timeline.patient.current_medications || 'None'}</span>
                  </div>
                </div>
                {isDoctor && (
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={async () => {
                        setErr('');
                        const res = await hcFetch('/records/consultations/summarize', { method: 'POST', body: { patientId: selectedId } });
                        setSummaryDraft(res);
                      }}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-medium"
                    >
                      <FileText className="w-3.5 h-3.5 text-teal-600" /> Consultation Summary Draft
                    </button>
                    <button
                      onClick={generateVisitPack}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-xs font-medium"
                    >
                      <PackageCheck className="w-3.5 h-3.5" /> Issue Digital Visit Pack
                    </button>
                  </div>
                )}
              </div>

              {summaryDraft && (
                <div className="bg-slate-900 text-slate-100 rounded-xl p-4 text-xs space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-teal-400">Consultation Summary Draft (Doctor Review Required)</span>
                    <button type="button" onClick={() => setSummaryDraft(null)} className="text-slate-400 hover:text-white">Dismiss</button>
                  </div>
                  <div className="whitespace-pre-wrap text-slate-200">{summaryDraft.summaryText}</div>
                  <div className="text-[11px] text-slate-400">{summaryDraft.disclaimer}</div>
                </div>
              )}

              {/* Receptionist Privacy Guard Notice */}
              {timeline.medicalAccessRestricted && (
                <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 flex items-center gap-3 text-xs text-amber-900">
                  <Lock className="w-4 h-4 shrink-0" />
                  <div>
                    <div className="font-semibold">Restricted Clinical Records Protected</div>
                    <div>{timeline.restrictionMessage}</div>
                  </div>
                </div>
              )}

              {/* Cross-Doctor Consent Required Banner */}
              {isDoctor && timeline.lockedRecordsSummary?.requiresPatientConsent && (
                <div className="p-4 rounded-xl bg-slate-900 text-white flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <ShieldAlert className="w-5 h-5 text-teal-400 shrink-0 mt-0.5" />
                    <div className="text-xs">
                      <div className="font-semibold text-sm">Prior Records Held by Another Doctor at Clinic</div>
                      <div className="text-slate-300 mt-0.5">
                        {timeline.lockedRecordsSummary.consultations} consultation(s), {timeline.lockedRecordsSummary.prescriptions} prescription(s), and {timeline.lockedRecordsSummary.documents} report(s) require patient consent.
                      </div>
                    </div>
                  </div>
                  <button
                    onClick={requestConsent}
                    className="px-3.5 py-2 rounded-lg bg-teal-600 hover:bg-teal-500 text-xs font-medium whitespace-nowrap"
                  >
                    Request Access via WhatsApp
                  </button>
                </div>
              )}

              {/* Doctor Clinical Entry Forms */}
              {isDoctor && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <form onSubmit={saveConsultation} className="bg-white rounded-xl border border-slate-200 p-4 space-y-2.5">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                      <FileText className="w-4 h-4 text-teal-600" /> Add Consultation Note
                    </div>
                    <input required placeholder="Chief complaint *" value={noteForm.chiefComplaint} onChange={(e) => setNoteForm({ ...noteForm, chiefComplaint: e.target.value })} className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-300" />
                    <textarea required rows={2} placeholder="Clinical notes *" value={noteForm.clinicalNotes} onChange={(e) => setNoteForm({ ...noteForm, clinicalNotes: e.target.value })} className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-300" />
                    <input placeholder="Diagnosis" value={noteForm.diagnosis} onChange={(e) => setNoteForm({ ...noteForm, diagnosis: e.target.value })} className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-300" />
                    <div className="grid grid-cols-2 gap-2">
                      <input placeholder="BP (e.g. 120/80)" value={noteForm.bp} onChange={(e) => setNoteForm({ ...noteForm, bp: e.target.value })} className="px-3 py-1.5 text-xs rounded-lg border border-slate-300" />
                      <input type="date" title="Follow-up date" value={noteForm.followUpDate} onChange={(e) => setNoteForm({ ...noteForm, followUpDate: e.target.value })} className="px-3 py-1.5 text-xs rounded-lg border border-slate-300" />
                    </div>
                    <select value={noteForm.visibility} onChange={(e) => setNoteForm({ ...noteForm, visibility: e.target.value })} className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-300">
                      <option value="doctor_only">Doctor-only (Consent required for peers)</option>
                      <option value="clinic_shared">Clinic-shared summary</option>
                      <option value="restricted">Strictly restricted</option>
                    </select>
                    <button type="submit" className="w-full py-2 rounded-lg bg-slate-900 text-white text-xs font-medium">Save Consultation</button>
                  </form>

                  <form onSubmit={savePrescription} className="bg-white rounded-xl border border-slate-200 p-4 space-y-2.5">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                      <Pill className="w-4 h-4 text-teal-600" /> Upload / Create Prescription
                    </div>
                    <select value={rxForm.prescriptionType} onChange={(e) => setRxForm({ ...rxForm, prescriptionType: e.target.value })} className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-300">
                      <option value="typed">Typed Prescription</option>
                      <option value="uploaded_photo">Paper Prescription Photo</option>
                    </select>
                    {rxForm.prescriptionType === 'uploaded_photo' ? (
                      <div className="space-y-1.5">
                        <input type="file" accept=".pdf,.png,.jpg,.jpeg,image/*,application/pdf" onChange={(e) => handleFileSelect(e.target.files?.[0], 'rx')} className="w-full text-xs text-slate-600" />
                        <input placeholder="Or paste Photo URL / Reference" value={rxForm.fileUrl} onChange={(e) => setRxForm({ ...rxForm, fileUrl: e.target.value })} className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-300" />
                      </div>
                    ) : (
                      <>
                        <input placeholder="Medicine (e.g. Paracetamol 650mg)" value={rxForm.drug} onChange={(e) => setRxForm({ ...rxForm, drug: e.target.value })} className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-300" />
                        <div className="grid grid-cols-2 gap-2">
                          <input placeholder="Dose (e.g. 1-0-1)" value={rxForm.dose} onChange={(e) => setRxForm({ ...rxForm, dose: e.target.value })} className="px-3 py-1.5 text-xs rounded-lg border border-slate-300" />
                          <input placeholder="Duration (e.g. 5 days)" value={rxForm.duration} onChange={(e) => setRxForm({ ...rxForm, duration: e.target.value })} className="px-3 py-1.5 text-xs rounded-lg border border-slate-300" />
                        </div>
                      </>
                    )}
                    <input placeholder="Instructions / Notes" value={rxForm.notes} onChange={(e) => setRxForm({ ...rxForm, notes: e.target.value })} className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-300" />
                    <button type="submit" className="w-full py-2 rounded-lg bg-teal-600 text-white text-xs font-medium">Save Prescription</button>
                  </form>
                </div>
              )}

              {/* Upload Document Form */}
              <form onSubmit={uploadDocument} className="bg-white rounded-xl border border-slate-200 p-4 space-y-2.5">
                <div className="grid grid-cols-1 md:grid-cols-5 gap-2.5 items-end">
                  <div className="md:col-span-2">
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">Upload Report / Scan / Prior Rx (PDF, JPG, PNG)</label>
                    <input required placeholder="Document Title (e.g. CBC Blood Report)" value={docForm.title} onChange={(e) => setDocForm({ ...docForm, title: e.target.value })} className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-300" />
                  </div>
                  <select value={docForm.category} onChange={(e) => setDocForm({ ...docForm, category: e.target.value })} className="px-3 py-1.5 text-xs rounded-lg border border-slate-300">
                    <option value="lab_report">Lab Report</option>
                    <option value="prescription">Previous Rx</option>
                    <option value="diagnostic_scan">Diagnostic Scan</option>
                    <option value="consultation_summary">Consultation Summary</option>
                  </select>
                  <select value={docForm.visibility} onChange={(e) => setDocForm({ ...docForm, visibility: e.target.value })} className="px-3 py-1.5 text-xs rounded-lg border border-slate-300">
                    <option value="clinic_shared">Clinic Shared</option>
                    <option value="doctor_specific">Doctor Specific</option>
                    <option value="patient_uploaded">Patient Uploaded</option>
                  </select>
                  <button type="submit" className="inline-flex items-center justify-center gap-1 py-1.5 px-3 rounded-lg bg-slate-900 text-white text-xs font-medium">
                    <Upload className="w-3.5 h-3.5" /> Upload
                  </button>
                </div>
                <div className="flex flex-wrap items-center gap-3 text-xs">
                  <input type="file" accept=".pdf,.png,.jpg,.jpeg,image/*,application/pdf" onChange={(e) => handleFileSelect(e.target.files?.[0], 'doc')} className="text-xs text-slate-600" />
                  {docForm.fileName && <span className="text-teal-700 font-medium">Selected: {docForm.fileName} ({Math.round((docForm.fileSize || 0) / 1024)} KB)</span>}
                </div>
              </form>

              {/* Chronological History & Consents */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-3">
                  <div className="flex items-center gap-1.5 font-semibold text-sm text-slate-900">
                    <CalendarClock className="w-4 h-4 text-teal-600" /> Chronological Timeline
                  </div>
                  {(timeline.consultations || []).map((c) => (
                    <div key={c.id} className="p-3 rounded-lg bg-slate-50 border border-slate-100 text-xs">
                      <div className="flex justify-between font-semibold text-slate-900">
                        <span>{c.visit_date} · Consultation</span>
                        <span className="text-teal-700">{c.doctor_name}</span>
                      </div>
                      <div className="text-slate-700 mt-1">{c.chief_complaint}</div>
                      {c.diagnosis && <div className="text-slate-500 mt-0.5">Dx: {c.diagnosis}</div>}
                      {c.clinical_notes && <div className="text-slate-600 mt-1 italic">{c.clinical_notes}</div>}
                    </div>
                  ))}
                  {(timeline.prescriptions || []).map((rx) => (
                    <div key={rx.id} className="p-3 rounded-lg bg-teal-50/50 border border-teal-100 text-xs">
                      <div className="flex justify-between font-semibold text-slate-900">
                        <span>Prescription ({rx.prescription_type})</span>
                        <span>{rx.doctor_name}</span>
                      </div>
                      {(rx.items_json || []).map((it, idx) => (
                        <div key={idx} className="text-slate-700 mt-1">• {it.drug} — {it.dose} ({it.duration})</div>
                      ))}
                      {rx.notes && <div className="text-slate-500 mt-1">{rx.notes}</div>}
                    </div>
                  ))}
                  {(timeline.documents || []).map((d) => (
                    <div key={d.id} className="p-3 rounded-lg border border-slate-200 text-xs space-y-1.5">
                      <div className="flex justify-between font-semibold text-slate-800">
                        <span>{d.title}</span>
                        <span className="text-[11px] text-slate-400">{d.document_date}</span>
                      </div>
                      <div className="text-slate-500">{d.category} · {d.file_name} · {d.visibility}</div>
                      {d.ocr_text && (
                        <div className="p-2 rounded bg-slate-50 border border-slate-200 text-[11px] text-slate-700">
                          <span className={`inline-block mr-1.5 px-1.5 py-0.5 rounded font-semibold ${d.ocr_verified ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}`}>
                            {d.ocr_verified ? 'Doctor Verified' : 'OCR Unverified'}
                          </span>
                          {d.ocr_text}
                        </div>
                      )}
                      <div className="flex flex-wrap gap-3">
                        <button
                          type="button"
                          onClick={async () => {
                            const res = await hcFetch(`/records/documents/signed-link?documentId=${d.id}`);
                            window.open(res.url, '_blank', 'noopener,noreferrer');
                          }}
                          className="text-sky-700 hover:underline font-medium"
                        >
                          View / Download
                        </button>
                        {!d.ocr_text && (
                          <button
                            type="button"
                            onClick={async () => {
                              await hcFetch('/records/documents/ocr', {
                                method: 'POST',
                                body: { documentId: d.id, base64Image: d.file_data_url || undefined },
                              });
                              loadTimeline(selectedId);
                            }}
                            className="text-teal-700 hover:underline font-medium"
                          >
                            Extract Text (OCR)
                          </button>
                        )}
                        {isDoctor && d.ocr_text && !d.ocr_verified && (
                          <button
                            type="button"
                            onClick={async () => {
                              await hcFetch('/records/documents/verify-ocr', { method: 'PATCH', body: { documentId: d.id } });
                              loadTimeline(selectedId);
                            }}
                            className="text-emerald-700 hover:underline font-medium"
                          >
                            Mark OCR Verified
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>

                {/* Active Consent History */}
                <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-3">
                  <div className="flex items-center gap-1.5 font-semibold text-sm text-slate-900">
                    <ShieldCheck className="w-4 h-4 text-teal-600" /> Patient Consent & Access History
                  </div>
                  {(consents.requests || []).map((r) => (
                    <div key={r.id} className="p-3 rounded-lg bg-slate-50 border border-slate-100 text-xs space-y-1">
                      <div className="flex justify-between font-semibold">
                        <span>Requested by {r.requesting_doctor_name}</span>
                        <span className="uppercase text-[10px] px-2 py-0.5 rounded bg-white border border-slate-200">{r.status}</span>
                      </div>
                      <div className="text-slate-500">{r.purpose}</div>
                      {r.status === 'pending' && (
                        <button
                          onClick={() => onNavigate(`/consent/${r.request_token}`)}
                          className="text-teal-700 hover:underline font-mono text-[11px]"
                        >
                          Open Patient Consent Link (/consent/{r.request_token.slice(0, 10)}...)
                        </button>
                      )}
                    </div>
                  ))}
                  {(consents.consents || []).map((c) => (
                    <div key={c.id} className="p-3 rounded-lg border border-slate-200 text-xs flex items-center justify-between gap-2">
                      <div>
                        <div className="font-semibold text-slate-800">Scope: {c.scope}</div>
                        <div className="text-slate-500">
                          {c.revoked_at ? `Revoked (${new Date(c.revoked_at).toLocaleDateString()})` : `Active until ${new Date(c.expires_at).toLocaleDateString()}`}
                        </div>
                      </div>
                      {!c.revoked_at && (
                        <button onClick={() => revokeConsent(c.id)} className="px-2.5 py-1 rounded bg-rose-50 text-rose-700 hover:bg-rose-100 font-medium">
                          Revoke
                        </button>
                      )}
                    </div>
                  ))}
                  {(consents.requests || []).length === 0 && (consents.consents || []).length === 0 && (
                    <div className="text-xs text-slate-400">No cross-doctor consent requests recorded yet.</div>
                  )}
                </div>
              </div>
            </>
          ) : (
            <div className="bg-white rounded-xl border border-slate-200 p-8 text-center text-sm text-slate-400">
              Select a patient from the directory to view their timeline and records.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
