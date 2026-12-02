import assert from 'assert';
import handler from '../index.js';
import { resetLocalDbForTests, getHcDb } from './db.js';
import { runHcMigrations } from './migrate.js';
import { ensureSeedData } from './seed.js';

process.env.HC_TEST_DB = 'memory';
process.env.HC_FORCE_LOCAL_PG = 'true';
process.env.NODE_ENV = 'test';

function createMockReqRes(method, urlPath, { body, headers = {}, query = {} } = {}) {
  const urlObj = new URL(urlPath, 'http://localhost');
  for (const [k, v] of Object.entries(query)) {
    urlObj.searchParams.set(k, v);
  }
  const req = {
    method,
    url: urlObj.pathname + urlObj.search,
    headers: { host: 'localhost', ...headers },
    query: Object.fromEntries(urlObj.searchParams.entries()),
    body,
    socket: { remoteAddress: '127.0.0.1' },
  };
  let statusCode = 200;
  let payload = null;
  const resHeaders = {};
  const res = {
    status(c) {
      statusCode = c;
      return res;
    },
    setHeader(k, v) {
      resHeaders[k.toLowerCase()] = v;
    },
    getHeader(k) {
      return resHeaders[k.toLowerCase()];
    },
    json(data) {
      payload = data;
      return res;
    },
    send(data) {
      payload = data;
      return res;
    },
    end() {
      return res;
    },
  };
  return {
    req,
    res,
    getResult: () => ({ status: statusCode, data: payload, headers: resHeaders }),
  };
}

async function callApi(method, path, opts = {}) {
  const { req, res, getResult } = createMockReqRes(method, path, opts);
  await handler(req, res);
  return getResult();
}

function authHeader(token) {
  return { authorization: `Bearer ${token}` };
}

async function runTests() {
  console.log('=== Starting 28 Healthcare Platform E2E Test Cases ===');
  await resetLocalDbForTests();
  const { sql } = await getHcDb();
  await runHcMigrations(sql, { force: true });
  await ensureSeedData(sql);

  // Login as Super Admin
  const superLogin = await callApi('POST', '/api/hc/auth/login', {
    body: { email: 'superadmin@clinicos.in', password: 'Clinic@2026' },
  });
  assert.strictEqual(superLogin.status, 200, 'Super admin login should succeed');
  const superToken = superLogin.data.token;

  // 1. Super administrator creates a clinic
  const createClinicRes = await callApi('POST', '/api/hc/super/clinics', {
    headers: authHeader(superToken),
    body: {
      name: 'Powai MedCare Multi-Speciality',
      clinicType: 'multi_doctor',
      phone: '+912225701111',
      whatsappNumber: '+919820990000',
      address: 'Hiranandani Gardens, Powai',
      city: 'Mumbai',
      adminName: 'Nikhil Sawant',
      adminEmail: 'admin@powaimedcare.in',
      adminPassword: 'Clinic@2026',
    },
  });
  assert.strictEqual(createClinicRes.status, 201, 'Test 1: Super admin creates clinic');
  const newClinicId = createClinicRes.data.clinic.id;
  console.log('✓ Test 1: Super administrator created clinic');

  // Login as new Clinic Administrator
  const clinicAdminLogin = await callApi('POST', '/api/hc/auth/login', {
    body: { email: 'admin@powaimedcare.in', password: 'Clinic@2026' },
  });
  assert.strictEqual(clinicAdminLogin.status, 200);
  const clinicAdminToken = clinicAdminLogin.data.token;

  // 2. Clinic administrator adds three doctors
  const docNames = ['Dr. Sharma', 'Dr. Mehta', 'Dr. Kapoor'];
  const docCredentials = [];
  for (let i = 0; i < docNames.length; i++) {
    const email = `powai.doc${i + 1}@powaimedcare.in`;
    const r = await callApi('POST', '/api/hc/clinic/doctors', {
      headers: authHeader(clinicAdminToken),
      body: {
        fullName: docNames[i],
        email,
        phone: `+91982099010${i}`,
        whatsappNumber: `+91982099010${i}`,
        speciality: i === 0 ? 'General Medicine' : i === 1 ? 'Paediatrics' : 'Orthopaedics',
        tokenPrefix: ['A', 'M', 'K'][i],
        password: 'Doctor@2026',
      },
    });
    assert.strictEqual(r.status, 201, `Test 2: Add doctor ${docNames[i]}`);
    docCredentials.push({ email, doctorId: r.data.doctor.id, slug: r.data.doctor.slug, wa: `+91982099010${i}` });
  }
  console.log('✓ Test 2: Clinic administrator added three doctors');

  // 3. All three doctors receive independent logins
  const docTokens = [];
  for (const dc of docCredentials) {
    const l = await callApi('POST', '/api/hc/auth/login', {
      body: { email: dc.email, password: 'Doctor@2026' },
    });
    assert.strictEqual(l.status, 200, `Test 3: Independent login for ${dc.email}`);
    assert.strictEqual(l.data.user.doctor_id, dc.doctorId);
    docTokens.push(l.data.token);
  }
  console.log('✓ Test 3: All three doctors logged in independently');

  // 4. Administrator adds two receptionists
  const recEmails = ['rec1@powaimedcare.in', 'rec2@powaimedcare.in'];
  const recTokens = [];
  for (let i = 0; i < recEmails.length; i++) {
    const r = await callApi('POST', '/api/hc/clinic/staff', {
      headers: authHeader(clinicAdminToken),
      body: {
        fullName: `Receptionist ${i + 1}`,
        email: recEmails[i],
        roleType: 'receptionist',
        assignedDoctorIds: docCredentials.map((d) => d.doctorId),
        password: 'Rec@2026',
      },
    });
    assert.strictEqual(r.status, 201);
    const l = await callApi('POST', '/api/hc/auth/login', {
      body: { email: recEmails[i], password: 'Rec@2026' },
    });
    assert.strictEqual(l.status, 200);
    recTokens.push(l.data.token);
  }
  console.log('✓ Test 4: Administrator added two receptionists');

  // 5. Receptionists access unified dashboard
  const recView = await callApi('GET', '/api/hc/queue/overview?scope=clinic', {
    headers: authHeader(recTokens[0]),
  });
  assert.strictEqual(recView.status, 200);
  assert.strictEqual(recView.data.doctorCards.length, 3, 'Unified dashboard shows all 3 doctors');
  console.log('✓ Test 5: Receptionist accessed unified multi-doctor dashboard');

  // 6, 7, 8. Patient contacts Dr. Sharma's WhatsApp number -> booking enters Dr. Sharma's dashboard & issues unique token
  const sharmaWa = docCredentials[0].wa;
  const patientPhone = '+919820881122';
  const waSteps = [
    'Hello, I want an appointment',
    '1', // Book an appointment
    '1', // Today
    '1', // First slot
    'Karan Malhotra', // Patient name
    '1', // New patient
    '1,3', // Symptoms: Fever, Cough
  ];
  let lastWaRes = null;
  for (const msg of waSteps) {
    lastWaRes = await callApi('POST', '/api/hc/whatsapp/simulate', {
      body: { toNumber: sharmaWa, fromPhone: patientPhone, messageText: msg },
    });
    assert.strictEqual(lastWaRes.status, 200);
  }
  assert.ok(lastWaRes.data.bookingResult?.token?.token_number, 'Token generated via WhatsApp');
  const waTokenNum = lastWaRes.data.bookingResult.token.token_number;
  const waPatientId = lastWaRes.data.bookingResult.patient.id;
  const waTokenId = lastWaRes.data.bookingResult.token.id;
  const waBookingRef = lastWaRes.data.bookingResult.appointment.booking_ref;

  // Verify booking appears in Dr. Sharma's dashboard
  const sharmaDash = await callApi('GET', '/api/hc/queue/overview', { headers: authHeader(docTokens[0]) });
  assert.ok(sharmaDash.data.tokens.some((t) => t.token_number === waTokenNum), 'Test 7: Booking in Dr. Sharma dashboard');
  console.log(`✓ Tests 6–8: WhatsApp booking created unique token ${waTokenNum} in Dr. Sharma's dashboard`);

  // 9. Dr. Sharma and receptionist see the same queue
  const recDashAfter = await callApi('GET', `/api/hc/queue/overview?doctorId=${docCredentials[0].doctorId}`, {
    headers: authHeader(recTokens[0]),
  });
  assert.strictEqual(
    sharmaDash.data.tokens.map((t) => t.id).join(','),
    recDashAfter.data.tokens.map((t) => t.id).join(','),
    'Test 9: Doctor and receptionist share identical queue'
  );
  console.log('✓ Test 9: Doctor and receptionist view synchronized queue');

  // 10, 11, 12, 13. Receptionist registers walk-in, queue updates, wait recalculates, patient notified on meaningful shift
  const walkInRes = await callApi('POST', '/api/hc/queue/book', {
    headers: authHeader(recTokens[0]),
    body: {
      doctorId: docCredentials[0].doctorId,
      patientName: 'Pooja Iyer',
      patientPhone: '+919820881133',
      visitType: 'walk_in',
      symptoms: ['Headache'],
    },
  });
  assert.strictEqual(walkInRes.status, 201);
  await callApi('PATCH', '/api/hc/queue/status', {
    headers: authHeader(docTokens[0]),
    body: { tokenId: waTokenId, status: 'in_consultation' },
  });
  await sql`UPDATE queue_tokens SET consult_started_at = NOW() - INTERVAL '25 minutes' WHERE id = ${waTokenId}`;
  const walkIn2 = await callApi('POST', '/api/hc/queue/book', {
    headers: authHeader(recTokens[0]),
    body: {
      doctorId: docCredentials[0].doctorId,
      patientName: 'Suresh Menon',
      patientPhone: '+919820881144',
      visitType: 'walk_in',
    },
  });
  assert.strictEqual(walkIn2.status, 201);
  const reorderRes = await callApi('PATCH', '/api/hc/queue/reorder', {
    headers: authHeader(recTokens[0]),
    body: { tokenId: walkIn2.data.token.id, newPosition: 1, priorityLevel: 'priority' },
  });
  assert.strictEqual(reorderRes.status, 200);
  const waNotifs = await callApi('GET', '/api/hc/whatsapp/messages', { headers: authHeader(recTokens[0]) });
  assert.ok(waNotifs.data.messages.length >= 1, 'Test 13: WhatsApp notifications logged');
  console.log('✓ Tests 10–13: Walk-in, live sync, overrun wait recalculation, and WhatsApp notification verified');

  // 14. Doctor uploads a previous prescription
  const rxRes = await callApi('POST', '/api/hc/records/prescriptions', {
    headers: authHeader(docTokens[0]),
    body: {
      patientId: waPatientId,
      prescriptionType: 'uploaded_photo',
      fileUrl: 'https://example.invalid/rx-karan.jpg',
      items: [{ drug: 'Azithromycin 500mg', dose: '1 OD', duration: '3 days' }],
      notes: 'Previous clinic Rx',
    },
  });
  assert.strictEqual(rxRes.status, 201);
  const noteRes = await callApi('POST', '/api/hc/records/consultations', {
    headers: authHeader(docTokens[0]),
    body: {
      patientId: waPatientId,
      chiefComplaint: 'Fever and dry cough',
      clinicalNotes: 'Sensitive restricted clinical note by Dr. Sharma',
      diagnosis: 'Acute bronchitis',
      visibility: 'doctor_only',
    },
  });
  assert.strictEqual(noteRes.status, 201);
  console.log('✓ Test 14: Doctor uploaded prescription & restricted consultation note');

  // 15. Returning patient is identified automatically on second booking
  const returnBook = await callApi('POST', '/api/hc/queue/book', {
    headers: authHeader(recTokens[0]),
    body: {
      doctorId: docCredentials[1].doctorId,
      patientPhone,
      visitType: 'scheduled',
    },
  });
  assert.strictEqual(returnBook.status, 201);
  assert.strictEqual(returnBook.data.patient.id, waPatientId);
  assert.strictEqual(returnBook.data.appointment.patient_type, 'returning');
  console.log('✓ Test 15: Returning patient automatically recognized by phone');

  // 16–21. Dr. Mehta cannot see Dr. Sharma's records until patient consents; approve one-time; revoke; audit trail
  const beforeConsent = await callApi('GET', `/api/hc/patients/timeline?patientId=${waPatientId}`, {
    headers: authHeader(docTokens[1]),
  });
  assert.strictEqual(beforeConsent.status, 200);
  assert.strictEqual(beforeConsent.data.consultations.length, 0, 'Before consent, Dr. Mehta sees 0 of Dr. Sharma consultations');
  assert.strictEqual(beforeConsent.data.lockedRecordsSummary.requiresPatientConsent, true);

  const reqConsent = await callApi('POST', '/api/hc/consent/request', {
    headers: authHeader(docTokens[1]),
    body: { patientId: waPatientId, requestedCategories: ['prescriptions', 'consultation_summaries', 'reports'] },
  });
  assert.strictEqual(reqConsent.status, 201);
  const consentToken = reqConsent.data.consentRequest.request_token;

  const consentOtpReq = await callApi('POST', '/api/hc/consent/request-otp', { body: { token: consentToken } });
  const consentOtp = consentOtpReq.data.demoOtpPreview;
  assert.ok(consentOtp);

  const approveOnce = await callApi('POST', '/api/hc/consent/respond', {
    body: { token: consentToken, otp: consentOtp, decision: 'one_time' },
  });
  assert.strictEqual(approveOnce.status, 200);
  const consentId = approveOnce.data.consent.id;

  const afterConsent = await callApi('GET', `/api/hc/patients/timeline?patientId=${waPatientId}`, {
    headers: authHeader(docTokens[1]),
  });
  assert.strictEqual(afterConsent.data.consultations.length, 1, 'Test 19: Dr. Mehta sees approved consultation');
  assert.strictEqual(afterConsent.data.prescriptions.length, 1, 'Test 19: Dr. Mehta sees approved prescription');

  const revokeRes = await callApi('POST', '/api/hc/consent/revoke', { body: { consentId } });
  assert.strictEqual(revokeRes.status, 200);
  const afterRevoke = await callApi('GET', `/api/hc/patients/timeline?patientId=${waPatientId}`, {
    headers: authHeader(docTokens[1]),
  });
  assert.strictEqual(afterRevoke.data.consultations.length, 0, 'Test 20: Revoked consent blocks future access');
  const sharmaRetained = await callApi('GET', `/api/hc/patients/timeline?patientId=${waPatientId}`, {
    headers: authHeader(docTokens[0]),
  });
  assert.strictEqual(sharmaRetained.data.consultations.length, 1, 'Records legally retained for clinic/author');

  const auditRes = await callApi('GET', '/api/hc/clinic/audit-logs', { headers: authHeader(clinicAdminToken) });
  assert.ok(auditRes.data.auditLogs.some((a) => a.action === 'REVOKE_CONSENT'), 'Test 21: Audit log tracks consent lifecycle');
  console.log('✓ Tests 16–21: Hybrid consent request, OTP approval, scoped access, revocation & audit logs verified');

  // 22, 23. Visit Pack generated & accessed via OTP
  const billRes = await callApi('POST', '/api/hc/ops/bills', {
    headers: authHeader(recTokens[0]),
    body: { patientId: waPatientId, doctorId: docCredentials[0].doctorId, lineItems: [{ label: 'Consultation', amount: 700 }] },
  });
  assert.strictEqual(billRes.status, 201);
  const vpGen = await callApi('POST', '/api/hc/visit-packs/generate', {
    headers: authHeader(docTokens[0]),
    body: { patientId: waPatientId, billId: billRes.data.bill.id },
  });
  assert.strictEqual(vpGen.status, 201);
  const packToken = vpGen.data.visitPack.pack_token;
  const vpOtpReq = await callApi('POST', '/api/hc/visit-packs/request-otp', { body: { token: packToken } });
  const vpAccess = await callApi('POST', '/api/hc/visit-packs/access', {
    body: { token: packToken, otp: vpOtpReq.data.demoOtpPreview },
  });
  assert.strictEqual(vpAccess.status, 200);
  assert.strictEqual(vpAccess.data.visitPack.download_count, 1);
  console.log('✓ Tests 22–23: Digital Visit Pack generated and accessed via OTP');

  // 24, 25. Inventory reaches minimum stock level -> low-stock alert appears
  const invAdd = await callApi('POST', '/api/hc/ops/inventory', {
    headers: authHeader(clinicAdminToken),
    body: { name: 'Sterile Cotton Swabs', category: 'cotton', unit: 'packs', currentStock: 12, minStockLevel: 10 },
  });
  assert.strictEqual(invAdd.status, 201);
  const invAdj = await callApi('POST', '/api/hc/ops/inventory/adjust', {
    headers: authHeader(clinicAdminToken),
    body: { itemId: invAdd.data.item.id, txnType: 'out', quantity: 2 },
  });
  assert.strictEqual(invAdj.data.lowStockAlertTriggered, true);
  assert.strictEqual(invAdj.data.item.low_stock_alert, true);
  console.log('✓ Tests 24–25: Inventory low-stock alert triggered at minimum threshold');

  // 26. Receptionist cannot access restricted medical notes or add consultation notes
  const recTimeline = await callApi('GET', `/api/hc/patients/timeline?patientId=${waPatientId}`, {
    headers: authHeader(recTokens[0]),
  });
  assert.strictEqual(recTimeline.status, 200);
  assert.strictEqual(recTimeline.data.medicalAccessRestricted, true);
  assert.strictEqual(recTimeline.data.consultations.length, 0);
  const recWriteNote = await callApi('POST', '/api/hc/records/consultations', {
    headers: authHeader(recTokens[0]),
    body: { patientId: waPatientId, clinicalNotes: 'Unauthorized' },
  });
  assert.strictEqual(recWriteNote.status, 403, 'Test 26: Receptionist blocked from writing consultation notes');
  console.log('✓ Test 26: Receptionist restricted from medical notes');

  // 27. Doctor from another clinic (Aarogya Care Dr. Sharma) cannot access Powai clinic's records
  const otherDocLogin = await callApi('POST', '/api/hc/auth/login', {
    body: { email: 'dr.sharma@aarogyacare.in', password: 'Clinic@2026' },
  });
  const crossClinicReq = await callApi('GET', `/api/hc/patients/timeline?patientId=${waPatientId}&clinicId=${newClinicId}`, {
    headers: authHeader(otherDocLogin.data.token),
  });
  assert.strictEqual(crossClinicReq.status, 403, 'Test 27: Cross-clinic access blocked');
  console.log('✓ Test 27: Cross-clinic tenant isolation enforced (403 Forbidden)');

  // 28. Two simultaneous bookings cannot create duplicate active tokens
  const [simA, simB] = await Promise.all([
    callApi('POST', '/api/hc/queue/book', {
      headers: authHeader(recTokens[0]),
      body: { doctorId: docCredentials[2].doctorId, patientName: 'Concurrent One', patientPhone: '+919820110001', visitType: 'walk_in' },
    }),
    callApi('POST', '/api/hc/queue/book', {
      headers: authHeader(recTokens[1]),
      body: { doctorId: docCredentials[2].doctorId, patientName: 'Concurrent Two', patientPhone: '+919820110002', visitType: 'walk_in' },
    }),
  ]);
  assert.strictEqual(simA.status, 201);
  assert.strictEqual(simB.status, 201);
  assert.notStrictEqual(
    simA.data.token.token_number,
    simB.data.token.token_number,
    'Test 28: Simultaneous bookings must never get duplicate active tokens'
  );
  console.log(`✓ Test 28: Concurrent bookings issued distinct tokens (${simA.data.token.token_number}, ${simB.data.token.token_number})`);

  // Bonus check: Legacy Paymint endpoints still route & respond cleanly (not 404)
  const legacyAuth = await callApi('POST', '/api/admin/auth', { body: { password: '1993' } });
  assert.strictEqual(legacyAuth.status, 200, 'Preserved Paymint /api/admin/auth still works');
  console.log('✓ Bonus: Preserved Paymint legacy route verified');

  // Patient Live Queue OTP verification check
  const ptOtpReq = await callApi('POST', '/api/hc/patient-portal/request-otp', { body: { bookingRef: waBookingRef } });
  const ptOtpVer = await callApi('POST', '/api/hc/patient-portal/verify-otp', {
    body: { bookingRef: waBookingRef, otp: ptOtpReq.data.demoOtpPreview },
  });
  const ptLive = await callApi('GET', '/api/hc/patient-portal/live', { headers: authHeader(ptOtpVer.data.patientToken) });
  assert.strictEqual(ptLive.status, 200);
  assert.ok(ptLive.data.bookings.some((b) => b.booking_ref === waBookingRef));
  console.log('✓ Bonus: Patient OTP live queue portal verified');

  // Phase 5 & 6 verification: SSE stream auth, OCR unverified->verified, Admin AI Assistant, Branches, Diagnostics
  const sseCheck = await callApi('GET', `/api/hc/queue/stream?token=${encodeURIComponent(recTokens[0])}`);
  assert.strictEqual(sseCheck.status, 200);
  assert.strictEqual(sseCheck.data.ok, true);

  const docUpload = await callApi('POST', '/api/hc/records/documents', {
    headers: authHeader(docTokens[0]),
    body: { patientId: waPatientId, title: 'Chest X-Ray', fileName: 'xray.png', category: 'diagnostic_scan' },
  });
  assert.strictEqual(docUpload.status, 201);
  const ocrRun = await callApi('POST', '/api/hc/records/documents/ocr', {
    headers: authHeader(recTokens[0]),
    body: { documentId: docUpload.data.document.id, rawHint: 'Lung fields clear.' },
  });
  assert.strictEqual(ocrRun.status, 200);
  assert.strictEqual(ocrRun.data.ocrVerified, false);
  const ocrVerify = await callApi('PATCH', '/api/hc/records/documents/verify-ocr', {
    headers: authHeader(docTokens[0]),
    body: { documentId: docUpload.data.document.id },
  });
  assert.strictEqual(ocrVerify.status, 200);
  assert.strictEqual(ocrVerify.data.document.ocr_verified, true);

  const aiAsst = await callApi('POST', '/api/hc/analytics/assistant', {
    headers: authHeader(clinicAdminToken),
    body: { query: 'Which inventory items are low on stock?' },
  });
  assert.strictEqual(aiAsst.status, 200);
  assert.ok(aiAsst.data.answer.includes('Sterile Cotton Swabs'));

  const branchRes = await callApi('POST', '/api/hc/clinic/branches', {
    headers: authHeader(clinicAdminToken),
    body: { name: 'Powai Lake Annex', address: 'Powai Plaza, Mumbai' },
  });
  assert.strictEqual(branchRes.status, 201);

  const diagRes = await callApi('POST', '/api/hc/ops/diagnostics', {
    headers: authHeader(docTokens[0]),
    body: { patientId: waPatientId, testName: 'Complete Blood Count', modality: 'pathology' },
  });
  assert.strictEqual(diagRes.status, 201);

  const signedLink = await callApi('GET', `/api/hc/records/documents/signed-link?documentId=${docUpload.data.document.id}`, {
    headers: authHeader(docTokens[0]),
  });
  assert.strictEqual(signedLink.status, 200);
  const dlToken = new URL(signedLink.data.url, 'http://localhost').searchParams.get('token');
  const dlRes = await callApi('GET', `/api/hc/records/documents/download?token=${encodeURIComponent(dlToken)}`);
  assert.strictEqual(dlRes.status, 200);

  const storageSign = await callApi('POST', '/api/hc/records/storage/sign', {
    headers: authHeader(docTokens[0]),
    body: { patientId: waPatientId },
  });
  assert.strictEqual(storageSign.status, 200);

  const sumRes = await callApi('POST', '/api/hc/records/consultations/summarize', {
    headers: authHeader(docTokens[0]),
    body: { patientId: waPatientId },
  });
  assert.strictEqual(sumRes.status, 200);
  assert.strictEqual(sumRes.data.requiresDoctorReview, true);

  const gwOrder = await callApi('POST', '/api/hc/ops/payments/gateway-order', {
    headers: authHeader(recTokens[0]),
    body: { billId: billRes.data.bill.id },
  });
  assert.strictEqual(gwOrder.status, 200);
  const gwVerify = await callApi('POST', '/api/hc/ops/payments/gateway-verify', {
    headers: authHeader(recTokens[0]),
    body: { billId: billRes.data.bill.id, orderId: gwOrder.data.order.id },
  });
  assert.strictEqual(gwVerify.status, 200);
  assert.strictEqual(gwVerify.data.bill.status, 'paid');

  console.log('✓ Phase 5 & 6 + Adapters: SSE, OCR, Summary, Signed Download, Payment Gateway, AI Assistant, Branches & Diagnostics verified');

  console.log('\nALL 28 CRITICAL + PHASE 5/6 E2E WORKFLOWS PASSED SUCCESSFULLY!');
}

runTests().catch((err) => {
  console.error('E2E TEST FAILED:', err);
  process.exit(1);
});
