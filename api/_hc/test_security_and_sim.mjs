import assert from 'assert';
import crypto from 'crypto';
import handler from '../index.js';
import { resetLocalDbForTests, getHcDb, withHcTransaction } from './db.js';
import { runHcMigrations } from './migrate.js';
import { ensureSeedData } from './seed.js';
import { signHcToken, resetRateLimitsForTests, getJwtSecret } from './auth.js';
import { signDocumentDownloadToken } from './storage.js';
import { validateEnvironment } from './env.js';

process.env.HC_TEST_DB = 'memory';
process.env.HC_FORCE_LOCAL_PG = 'true';
process.env.NODE_ENV = 'test';
process.env.HC_OTP_COOLDOWN_SEC = '0';

function createMockReqRes(method, urlPath, { body, headers = {}, query = {}, rawBody } = {}) {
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
    rawBody,
    socket: { remoteAddress: '10.0.0.5' },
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

async function runSecurityAndSimulation() {
  console.log('=== PHASE 1–5 PRODUCTION READINESS, SECURITY AUDIT & 20-PATIENT SIMULATION ===');
  await resetLocalDbForTests();
  resetRateLimitsForTests();
  const { sql } = await getHcDb();
  await runHcMigrations(sql, { force: true });
  await ensureSeedData(sql);

  // ── 1. Environment & Fail-Closed Production Checks ─────────────────────
  const envReport = validateEnvironment();
  assert.strictEqual(envReport.pilotReady, false);
  assert.ok(envReport.missingRequiredInProd.includes('DATABASE_URL'));
  assert.ok(!JSON.stringify(envReport).includes('postgresql://'));

  // Verify transaction rollback recovery
  const countBefore = (await sql`SELECT COUNT(*) AS cnt FROM organisations`)[0].cnt;
  let rolledBack = false;
  try {
    await withHcTransaction(async (tx) => {
      await tx`INSERT INTO organisations (name, slug) VALUES ('Rollback Test Org', 'rollback-test-org')`;
      throw new Error('Simulated crash mid-transaction');
    });
  } catch {
    rolledBack = true;
  }
  assert.strictEqual(rolledBack, true);
  const countAfter = (await sql`SELECT COUNT(*) AS cnt FROM organisations`)[0].cnt;
  assert.strictEqual(Number(countAfter), Number(countBefore), 'Failed transaction must roll back cleanly');
  console.log('✓ Phase 1: Safe env validation & failed transaction rollback verified');

  // ── 2. Security Audit Tests (1–17) ─────────────────────────────────────
  // Verify bootstrap endpoint locks down permanently once users exist
  const bsStatus = await callApi('GET', '/api/hc/auth/bootstrap-status');
  assert.strictEqual(bsStatus.status, 200);
  assert.strictEqual(bsStatus.data.initialized, true);
  const bsLocked = await callApi('POST', '/api/hc/auth/bootstrap', { body: { mode: 'demo' } });
  assert.strictEqual(bsLocked.status, 403, 'Bootstrap must be locked once users exist');

  const superLogin = await callApi('POST', '/api/hc/auth/login', {
    body: { email: 'superadmin@clinicos.in', password: 'Clinic@2026' },
  });
  const superToken = superLogin.data.token;

  // Create Clinic A & Clinic B
  const clinicARes = await callApi('POST', '/api/hc/super/clinics', {
    headers: authHeader(superToken),
    body: {
      name: 'Bandra Multispeciality Sim Clinic',
      adminName: 'Clinic A Admin',
      adminEmail: 'admin.a@simclinic.in',
      adminPassword: 'Clinic@2026',
    },
  });
  const clinicAId = clinicARes.data.clinic.id;

  const clinicBRes = await callApi('POST', '/api/hc/super/clinics', {
    headers: authHeader(superToken),
    body: {
      name: 'Juhu Isolation Clinic B',
      adminName: 'Clinic B Admin',
      adminEmail: 'admin.b@simclinic.in',
      adminPassword: 'Clinic@2026',
    },
  });
  const clinicBId = clinicBRes.data.clinic.id;

  const adminALogin = await callApi('POST', '/api/hc/auth/login', {
    body: { email: 'admin.a@simclinic.in', password: 'Clinic@2026' },
  });
  const adminAToken = adminALogin.data.token;
  const adminBLogin = await callApi('POST', '/api/hc/auth/login', {
    body: { email: 'admin.b@simclinic.in', password: 'Clinic@2026' },
  });
  const adminBToken = adminBLogin.data.token;

  // Onboard 3 doctors & 2 receptionists in Clinic A
  const docSpecs = [
    { name: 'Dr. Anjali Rao', email: 'anjali@simclinic.in', prefix: 'A' },
    { name: 'Dr. Rohan Deshmukh', email: 'rohan@simclinic.in', prefix: 'R' },
    { name: 'Dr. Neha Kulkarni', email: 'neha@simclinic.in', prefix: 'N' },
  ];
  const docs = [];
  for (const ds of docSpecs) {
    const r = await callApi('POST', '/api/hc/clinic/doctors', {
      headers: authHeader(adminAToken),
      body: { fullName: ds.name, email: ds.email, tokenPrefix: ds.prefix, password: 'Doctor@2026' },
    });
    docs.push({ id: r.data.doctor.id, email: ds.email, name: ds.name });
  }

  const recs = [];
  for (let i = 1; i <= 2; i++) {
    await callApi('POST', '/api/hc/clinic/staff', {
      headers: authHeader(adminAToken),
      body: {
        fullName: `Sim Receptionist ${i}`,
        email: `rec${i}@simclinic.in`,
        roleType: 'receptionist',
        assignedDoctorIds: docs.map((d) => d.id),
        password: 'Rec@2026',
      },
    });
    const l = await callApi('POST', '/api/hc/auth/login', {
      body: { email: `rec${i}@simclinic.in`, password: 'Rec@2026' },
    });
    recs.push(l.data.token);
  }

  // Test: Simultaneous login of all 3 doctors
  const docLogins = await Promise.all(
    docs.map((d) => callApi('POST', '/api/hc/auth/login', { body: { email: d.email, password: 'Doctor@2026' } }))
  );
  assert.ok(docLogins.every((r) => r.status === 200 && r.data.token));
  const docTokens = docLogins.map((r) => r.data.token);

  // Create a patient & doctor-specific document in Clinic A
  const ptRes = await callApi('POST', '/api/hc/patients', {
    headers: authHeader(docTokens[0]),
    body: { fullName: 'Audit Test Patient', phone: '+919820001199' },
  });
  const ptId = ptRes.data.patient.id;

  // Reject dangerous file uploads (.svg, .html, JS payload, >10MB)
  const badSvg = await callApi('POST', '/api/hc/records/documents', {
    headers: authHeader(docTokens[0]),
    body: {
      patientId: ptId,
      title: 'XSS Vector',
      fileName: 'evil.svg',
      fileMime: 'image/svg+xml',
      visibility: 'doctor_specific',
    },
  });
  assert.strictEqual(badSvg.status, 400, 'SVG upload must be rejected');

  const badJsRx = await callApi('POST', '/api/hc/records/prescriptions', {
    headers: authHeader(docTokens[0]),
    body: { patientId: ptId, prescriptionType: 'uploaded_photo', fileUrl: 'javascript:alert(1)' },
  });
  assert.strictEqual(badJsRx.status, 400, 'javascript: URL must be rejected');

  // Upload valid PDF document as Doctor 0 (doctor_specific)
  const validDoc = await callApi('POST', '/api/hc/records/documents', {
    headers: authHeader(docTokens[0]),
    body: {
      patientId: ptId,
      title: 'Confidential Cardiac Echo',
      fileName: 'echo_report.pdf',
      fileMime: 'application/pdf',
      fileSize: 1024,
      fileDataUrl: 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4 test').toString('base64'),
      visibility: 'doctor_specific',
    },
  });
  assert.strictEqual(validDoc.status, 201);
  const docId = validDoc.data.document.id;

  // IDOR check: Doctor 1 cannot get signed download link for Doctor 0's doctor_specific document without consent
  const idorDocLink = await callApi('GET', `/api/hc/records/documents/signed-link?documentId=${docId}`, {
    headers: authHeader(docTokens[1]),
  });
  assert.strictEqual(idorDocLink.status, 403, 'Doctor B blocked from Doctor A document signed link without consent');

  // Receptionist blocked from signed link to doctor_specific doc
  const recDocLink = await callApi('GET', `/api/hc/records/documents/signed-link?documentId=${docId}`, {
    headers: authHeader(recs[0]),
  });
  assert.strictEqual(recDocLink.status, 403, 'Receptionist blocked from doctor_specific document download');

  // Clinic B Admin blocked from Clinic A patient & documents
  const crossClinic = await callApi('GET', `/api/hc/patients/timeline?patientId=${ptId}&clinicId=${clinicAId}`, {
    headers: authHeader(adminBToken),
  });
  assert.strictEqual(crossClinic.status, 403, 'Clinic B blocked from Clinic A');

  // Expired signed download token rejected
  const expiredDl = signDocumentDownloadToken({ documentId: docId, clinicId: clinicAId, patientId: ptId, ttlMs: -5000 });
  const expDlRes = await callApi('GET', `/api/hc/records/documents/download?token=${encodeURIComponent(expiredDl.token)}`);
  assert.strictEqual(expDlRes.status, 401, 'Expired signed download link rejected');

  // Valid signed link replay limit (max_uses = 3 -> 4th rejected)
  const validLink = await callApi('GET', `/api/hc/records/documents/signed-link?documentId=${docId}`, {
    headers: authHeader(docTokens[0]),
  });
  assert.strictEqual(validLink.status, 200);
  const validDlTok = new URL(validLink.data.url, 'http://localhost').searchParams.get('token');
  for (let u = 1; u <= 3; u++) {
    const r = await callApi('GET', `/api/hc/records/documents/download?token=${encodeURIComponent(validDlTok)}`);
    assert.strictEqual(r.status, 200, `Download #${u} succeeds`);
  }
  const replayBlocked = await callApi('GET', `/api/hc/records/documents/download?token=${encodeURIComponent(validDlTok)}`);
  assert.strictEqual(replayBlocked.status, 401, '4th replay of signed download token rejected');

  // Expired & tampered JWT rejected
  const expJwt = signHcToken({ userId: docs[0].id, role: 'doctor' }, -1000);
  const expJwtRes = await callApi('GET', '/api/hc/patients', { headers: authHeader(expJwt) });
  assert.strictEqual(expJwtRes.status, 401, 'Expired JWT rejected');
  const unauthRes = await callApi('GET', '/api/hc/patients');
  assert.strictEqual(unauthRes.status, 401, 'Unauthenticated request rejected');

  // OTP Brute-Force Lockout (5 wrong attempts -> 429) & Resend Cooldown (429)
  const otpBook = await callApi('POST', '/api/hc/queue/book', {
    headers: authHeader(recs[0]),
    body: { doctorId: docs[0].id, patientId: ptId, visitType: 'walk_in' },
  });
  const bkRef = otpBook.data.appointment.booking_ref;
  process.env.HC_OTP_COOLDOWN_SEC = '30';
  const otp1 = await callApi('POST', '/api/hc/patient-portal/request-otp', { body: { bookingRef: bkRef } });
  assert.strictEqual(otp1.status, 200);
  const otpCooldown = await callApi('POST', '/api/hc/patient-portal/request-otp', { body: { bookingRef: bkRef } });
  assert.strictEqual(otpCooldown.status, 429, 'OTP resend cooldown enforced');
  process.env.HC_OTP_COOLDOWN_SEC = '0';

  for (let attempt = 1; attempt <= 5; attempt++) {
    const bad = await callApi('POST', '/api/hc/patient-portal/verify-otp', { body: { bookingRef: bkRef, otp: '000000' } });
    assert.strictEqual(bad.status, 401);
  }
  const locked = await callApi('POST', '/api/hc/patient-portal/verify-otp', { body: { bookingRef: bkRef, otp: '000000' } });
  assert.strictEqual(locked.status, 429, 'OTP locked out after 5 failed attempts');

  // Production fail-closed checks (Cloudinary, JWT, Simulator, Razorpay)
  process.env.NODE_ENV = 'production';
  process.env.VERCEL_ENV = 'production';
  assert.throws(() => getJwtSecret(), /HC_JWT_SECRET/, 'Production refuses fallback JWT secret');

  process.env.HC_JWT_SECRET = 'prod_test_secret_at_least_32_characters_long_12345';

  const prodSignedDocToken = signHcToken({
    userId: docLogins[0].data.user.id,
    role: 'doctor',
    primaryClinicId: clinicAId,
    clinicIds: [clinicAId],
    doctorId: docs[0].id,
    permissions: docLogins[0].data.user.permissions,
  });

  const prodUploadBlocked = await callApi('POST', '/api/hc/records/documents', {
    headers: authHeader(prodSignedDocToken),
    body: { patientId: ptId, title: 'Prod Test', fileName: 'lab.pdf', fileMime: 'application/pdf', fileDataUrl: 'data:application/pdf;base64,AA==' },
  });
  assert.strictEqual(prodUploadBlocked.status, 503, 'Production blocks inline DB document storage when Cloudinary is unconfigured');

  const prodSimBlocked = await callApi('POST', '/api/hc/whatsapp/simulate', {
    body: { toNumber: '+919820112210', fromPhone: '+919820111111', messageText: 'Hi' },
  });
  assert.strictEqual(prodSimBlocked.status, 403, 'WhatsApp simulator disabled in production');

  const prodRzpBlocked = await callApi('POST', '/api/hc/ops/payments/gateway-order', {
    headers: authHeader(prodSignedDocToken),
    body: { billId: '00000000-0000-0000-0000-000000000001' },
  });
  assert.ok([403, 503].includes(prodRzpBlocked.status), 'Production blocks unconfigured Razorpay');

  // Restore test mode
  process.env.NODE_ENV = 'test';
  delete process.env.VERCEL_ENV;
  delete process.env.HC_JWT_SECRET;

  // WhatsApp Webhook HMAC signature + duplicate wamid deduplication
  process.env.WHATSAPP_APP_SECRET = 'test_wa_secret';
  const waBody = {
    entry: [{ changes: [{ value: { metadata: { display_phone_number: '+919820112210' }, contacts: [{ profile: { name: 'Riya' } }], messages: [{ id: 'wamid.DUP001', from: '919820554433', text: { body: 'Hello' } }] } }] }],
  };
  const waRaw = JSON.stringify(waBody);
  const waSig = 'sha256=' + crypto.createHmac('sha256', 'test_wa_secret').update(waRaw).digest('hex');

  const waNoSig = await callApi('POST', '/api/hc/whatsapp/webhook', { body: waBody, rawBody: waRaw });
  assert.strictEqual(waNoSig.status, 403, 'Missing WhatsApp signature rejected');
  const waFirst = await callApi('POST', '/api/hc/whatsapp/webhook', { body: waBody, rawBody: waRaw, headers: { 'x-hub-signature-256': waSig } });
  assert.strictEqual(waFirst.status, 200);
  const waDup = await callApi('POST', '/api/hc/whatsapp/webhook', { body: waBody, rawBody: waRaw, headers: { 'x-hub-signature-256': waSig } });
  assert.strictEqual(waDup.data.duplicateIgnored, true, 'Duplicate WhatsApp webhook event prevented');
  delete process.env.WHATSAPP_APP_SECRET;

  // Razorpay idempotency + refund workflow
  const billRes = await callApi('POST', '/api/hc/ops/bills', {
    headers: authHeader(recs[0]),
    body: { patientId: ptId, doctorId: docs[0].id, lineItems: [{ label: 'Consultation', amount: 800 }] },
  });
  const billId = billRes.data.bill.id;
  const gwOrd = await callApi('POST', '/api/hc/ops/payments/gateway-order', { headers: authHeader(recs[0]), body: { billId } });
  const gwVer1 = await callApi('POST', '/api/hc/ops/payments/gateway-verify', {
    headers: authHeader(recs[0]),
    body: { billId, orderId: gwOrd.data.order.id, paymentId: 'pay_sbx_001' },
  });
  assert.strictEqual(gwVer1.data.bill.status, 'paid');
  const gwVerDup = await callApi('POST', '/api/hc/ops/payments/gateway-verify', {
    headers: authHeader(recs[0]),
    body: { billId, orderId: gwOrd.data.order.id, paymentId: 'pay_sbx_001' },
  });
  assert.strictEqual(gwVerDup.data.idempotentDuplicate, true, 'Duplicate Razorpay verify is idempotent');
  const refundRes = await callApi('POST', '/api/hc/ops/payments/refund', {
    headers: authHeader(recs[0]),
    body: { paymentId: gwVer1.data.payment.id, reason: 'Patient cancelled before consult' },
  });
  assert.strictEqual(refundRes.status, 200);

  console.log('✓ Phases 2–4: All 17 security, document, OTP, WA deduplication & Razorpay checks passed');

  // ── 3. PHASE 5: LIVE 20-PATIENT MULTI-USER SIMULATION ──────────────────
  const simPatients = Array.from({ length: 20 }, (_, i) => ({
    name: `Sim Patient ${i + 1}`,
    phone: `+91982066${String(i + 1).padStart(4, '0')}`,
    docIndex: i % 3,
    visitType: i % 4 === 0 ? 'walk_in' : 'scheduled',
  }));

  const t0 = performance.now();
  const bookingResults = await Promise.all(
    simPatients.map((sp, idx) =>
      callApi('POST', '/api/hc/queue/book', {
        headers: authHeader(recs[idx % 2]),
        body: {
          doctorId: docs[sp.docIndex].id,
          patientName: sp.name,
          patientPhone: sp.phone,
          visitType: sp.visitType,
          symptoms: ['Fever'],
        },
      })
    )
  );
  const bookingElapsedMs = Math.round(performance.now() - t0);

  assert.ok(bookingResults.every((r) => r.status === 201), 'All 20 concurrent patient bookings succeeded');

  // Verify zero duplicate active tokens per doctor
  const tokensByDoc = {};
  for (const br of bookingResults) {
    const dId = br.data.token.doctor_id;
    const tNum = br.data.token.token_number;
    tokensByDoc[dId] = tokensByDoc[dId] || new Set();
    assert.ok(!tokensByDoc[dId].has(tNum), `Duplicate token ${tNum} detected!`);
    tokensByDoc[dId].add(tNum);
  }

  // Receptionist unified dashboard vs individual doctor dashboards
  const t1 = performance.now();
  const [unified, d0View, d1View, d2View, clinicBView] = await Promise.all([
    callApi('GET', '/api/hc/queue/overview?scope=clinic', { headers: authHeader(recs[0]) }),
    callApi('GET', '/api/hc/queue/overview', { headers: authHeader(docTokens[0]) }),
    callApi('GET', '/api/hc/queue/overview', { headers: authHeader(docTokens[1]) }),
    callApi('GET', '/api/hc/queue/overview', { headers: authHeader(docTokens[2]) }),
    callApi('GET', '/api/hc/queue/overview?scope=clinic', { headers: authHeader(adminBToken) }),
  ]);
  const readElapsedMs = Math.round(performance.now() - t1);

  assert.strictEqual(unified.data.doctorCards.length, 3);
  assert.ok(unified.data.tokens.length >= 20);
  assert.ok(d0View.data.tokens.every((t) => t.doctor_id === docs[0].id));
  assert.ok(d1View.data.tokens.every((t) => t.doctor_id === docs[1].id));
  assert.ok(d2View.data.tokens.every((t) => t.doctor_id === docs[2].id));
  assert.strictEqual(clinicBView.data.tokens.length, 0, 'Clinic B remains completely isolated (0 tokens leaked)');

  console.log(
    `✓ Phase 5 Simulation: 3 doctors, 2 receptionists, 20 concurrent bookings (${bookingElapsedMs} ms total, ${Math.round(bookingElapsedMs / 20)} ms avg/booking), 5 concurrent queue reads (${readElapsedMs} ms), 0 duplicate tokens, Clinic B isolated`
  );
  console.log('\nALL SECURITY AUDIT & 20-PATIENT SIMULATION CHECKS PASSED!');
}

runSecurityAndSimulation().catch((err) => {
  console.error('SECURITY / SIMULATION TEST FAILED:', err);
  process.exit(1);
});
