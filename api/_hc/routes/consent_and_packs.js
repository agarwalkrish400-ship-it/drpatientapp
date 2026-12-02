import { getHcDb } from '../db.js';
import {
  getHcAuthUser,
  hasPermission,
  generateNumericOtp,
  generateSecureToken,
  hashOtp,
  verifyAndConsumeOtp,
  enforceOtpResendCooldown,
  checkRateLimit,
  getClientIp,
  writeAuditLog,
} from '../auth.js';
import { isProductionEnv } from '../env.js';
import { resolveClinicId } from './clinic_admin.js';
import { sendWhatsAppMessage } from '../whatsapp.js';
import { sendSmsOtp } from '../sms.js';

export default async function consentAndPacksRoutes(req, res, subPath) {
  const { sql } = await getHcDb();
  const ip = getClientIp(req);

  // ── 1. HYBRID PATIENT CONSENT WORKFLOW ─────────────────────────────────

  // POST /api/hc/consent/request (Doctor initiates access request)
  if (subPath === '/consent/request' && req.method === 'POST') {
    const authUser = getHcAuthUser(req);
    if (!authUser) return res.status(401).json({ error: 'Unauthorised' });
    if (authUser.role !== 'doctor' && !hasPermission(authUser, 'request_consent')) {
      return res.status(403).json({ error: 'Only doctors can request cross-doctor medical record consent' });
    }
    const clinicId = resolveClinicId(req, authUser);
    if (!clinicId) return res.status(403).json({ error: 'Clinic access denied' });

    const {
      patientId,
      sourceDoctorId = null,
      requestedCategories = ['prescriptions', 'consultation_summaries', 'reports'],
      purpose = 'Clinical continuity of care for current consultation',
      durationHours = 24,
      channel = 'whatsapp',
    } = req.body || {};

    if (!patientId) return res.status(400).json({ error: 'patientId is required' });

    const [patient] = await sql`SELECT * FROM patients WHERE id = ${patientId} AND clinic_id = ${clinicId} LIMIT 1`;
    const [clinic] = await sql`SELECT * FROM clinics WHERE id = ${clinicId} LIMIT 1`;
    const [reqDoctor] = await sql`SELECT * FROM doctors WHERE id = ${authUser.doctorId} LIMIT 1`;
    if (!patient || !reqDoctor) return res.status(404).json({ error: 'Patient or requesting doctor not found' });

    const requestToken = generateSecureToken(16);
    const expiresAt = new Date(Date.now() + 24 * 60 * 60_000).toISOString();

    const [requestRow] = await sql`
      INSERT INTO consent_requests (
        request_token, clinic_id, patient_id, requesting_doctor_id, source_doctor_id,
        requested_categories_json, purpose, requested_duration_hours, status, channel, expires_at
      ) VALUES (
        ${requestToken}, ${clinicId}, ${patientId}, ${reqDoctor.id}, ${sourceDoctorId},
        ${JSON.stringify(requestedCategories)}::jsonb, ${purpose}, ${Number(durationHours)},
        'pending', ${channel}, ${expiresAt}
      )
      RETURNING *
    `;

    // WhatsApp carries ONLY the notification & secure expiring link, NEVER unprotected medical records
    const msg =
      `${reqDoctor.full_name} at ${clinic.name} has requested access to your previous medical records.\n\n` +
      `Requested information:\n` +
      requestedCategories.map((c) => `- ${c.replace(/_/g, ' ')}`).join('\n') +
      `\n\nPlease review and approve or deny the request securely:\n` +
      `/consent/${requestToken}`;

    await sendWhatsAppMessage(sql, {
      clinicId,
      patientId,
      toPhone: patient.phone,
      title: 'Medical Record Consent Request',
      message: msg,
      payload: { requestToken, consentUrl: `/consent/${requestToken}`, fallbackChannel: 'sms' },
    });

    await writeAuditLog(sql, {
      clinicId,
      userId: authUser.userId,
      actorRole: authUser.role,
      action: 'CREATE_CONSENT_REQUEST',
      entityType: 'consent_request',
      entityId: requestRow.id,
      patientId,
      updatedValue: { requestedCategories, purpose, channel },
      ipAddress: ip,
    });

    return res.status(201).json({
      consentRequest: requestRow,
      consentLink: `/consent/${requestToken}`,
      whatsappPreview: msg,
    });
  }

  // GET /api/hc/consent/public?token=...
  if (subPath === '/consent/public' && req.method === 'GET') {
    const token = req.query?.token;
    if (!token) return res.status(400).json({ error: 'token is required' });
    const rows = await sql`
      SELECT cr.*, c.name AS clinic_name, c.address AS clinic_address,
             d.full_name AS requesting_doctor_name, d.speciality AS requesting_doctor_speciality,
             p.full_name AS patient_name, p.phone AS patient_phone
      FROM consent_requests cr
      JOIN clinics c ON c.id = cr.clinic_id
      JOIN doctors d ON d.id = cr.requesting_doctor_id
      JOIN patients p ON p.id = cr.patient_id
      WHERE cr.request_token = ${token}
      LIMIT 1
    `;
    if (!rows[0]) return res.status(404).json({ error: 'Consent request not found' });
    const cr = rows[0];

    // List only non-sensitive document titles/dates so patient can select specific documents
    const selectableDocs = await sql`
      SELECT id, category, title, document_date
      FROM patient_documents
      WHERE patient_id = ${cr.patient_id} AND clinic_id = ${cr.clinic_id} AND deleted_at IS NULL
      ORDER BY document_date DESC
    `;

    return res.status(200).json({
      consentRequest: {
        id: cr.id,
        request_token: cr.request_token,
        clinic_name: cr.clinic_name,
        clinic_address: cr.clinic_address,
        requesting_doctor_name: cr.requesting_doctor_name,
        requesting_doctor_speciality: cr.requesting_doctor_speciality,
        patient_name: cr.patient_name,
        masked_phone: cr.patient_phone.replace(/.(?=.{4})/g, '*'),
        requested_categories_json: cr.requested_categories_json,
        purpose: cr.purpose,
        requested_duration_hours: cr.requested_duration_hours,
        status: cr.status,
        expires_at: cr.expires_at,
      },
      selectableDocuments: selectableDocs,
    });
  }

  // POST /api/hc/consent/request-otp
  if (subPath === '/consent/request-otp' && req.method === 'POST') {
    const { token } = req.body || {};
    if (!token) return res.status(400).json({ error: 'token is required' });
    const [cr] = await sql`
      SELECT cr.*, p.phone
      FROM consent_requests cr
      JOIN patients p ON p.id = cr.patient_id
      WHERE cr.request_token = ${token}
      LIMIT 1
    `;
    if (!cr) return res.status(404).json({ error: 'Consent request not found' });

    const cooldownSec = Number(process.env.HC_OTP_COOLDOWN_SEC ?? 30);
    if (cooldownSec > 0) {
      const cd = await enforceOtpResendCooldown(sql, { subjectType: 'consent', subjectId: cr.id, cooldownSeconds: cooldownSec });
      if (!cd.allowed) return res.status(429).json({ error: `Please wait ${cd.retryAfterSeconds}s before requesting another OTP.` });
    }

    const otp = generateNumericOtp(6);
    const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
    await sql`
      INSERT INTO otp_verifications (subject_type, subject_id, phone, otp_hash, demo_otp_preview, expires_at)
      VALUES ('consent', ${cr.id}, ${cr.phone}, ${hashOtp(otp)}, ${isProductionEnv() ? null : otp}, ${expiresAt})
    `;
    const smsRes = await sendSmsOtp(sql, {
      clinicId: cr.clinic_id,
      patientId: cr.patient_id,
      phone: cr.phone,
      otp,
      purpose: 'record_consent',
    });
    return res.status(200).json({
      ok: true,
      smsStatus: smsRes.status,
      maskedPhone: cr.phone.replace(/.(?=.{4})/g, '*'),
      demoOtpPreview: !isProductionEnv() ? otp : undefined,
    });
  }

  // POST /api/hc/consent/respond
  if (subPath === '/consent/respond' && req.method === 'POST') {
    const rl = checkRateLimit(`consent-otp:${ip}`, 20, 60_000);
    if (!rl.allowed) return res.status(429).json({ error: 'Too many verification attempts' });

    const { token, otp, decision, selectedDocumentIds = [], selectedCategories } = req.body || {};
    // decision: 'one_time' (A) | 'clinic_ongoing' (B) | 'denied' (C)
    if (!token || !otp || !['one_time', 'clinic_ongoing', 'denied'].includes(decision)) {
      return res.status(400).json({ error: 'token, otp, and valid decision (one_time | clinic_ongoing | denied) required' });
    }
    const [cr] = await sql`SELECT * FROM consent_requests WHERE request_token = ${token} LIMIT 1`;
    if (!cr) return res.status(404).json({ error: 'Consent request not found' });
    if (new Date(cr.expires_at).getTime() < Date.now()) {
      return res.status(400).json({ error: 'Consent request link has expired' });
    }

    const otpCheck = await verifyAndConsumeOtp(sql, { subjectType: 'consent', subjectId: cr.id, otp, maxAttempts: 5 });
    if (!otpCheck.ok) return res.status(otpCheck.status).json({ error: otpCheck.error });

    const reqStatus =
      decision === 'one_time'
        ? 'approved_once'
        : decision === 'clinic_ongoing'
        ? 'approved_clinic'
        : 'denied';

    await sql`
      UPDATE consent_requests SET status = ${reqStatus}, responded_at = NOW() WHERE id = ${cr.id}
    `;

    let consent = null;
    if (decision !== 'denied') {
      const expiresAt =
        decision === 'one_time'
          ? new Date(Date.now() + Number(cr.requested_duration_hours || 24) * 3600_000).toISOString()
          : new Date(Date.now() + 180 * 86400_000).toISOString(); // 180-day bounded clinic consent, never unlimited

      const cats = selectedCategories || cr.requested_categories_json || [];
      const [createdConsent] = await sql`
        INSERT INTO patient_consents (
          clinic_id, patient_id, consent_request_id, granted_to_doctor_id,
          scope, allowed_categories_json, allowed_document_ids_json, purpose, otp_verified, expires_at
        ) VALUES (
          ${cr.clinic_id}, ${cr.patient_id}, ${cr.id},
          ${decision === 'one_time' ? cr.requesting_doctor_id : null},
          ${decision}, ${JSON.stringify(cats)}::jsonb,
          ${JSON.stringify(selectedDocumentIds)}::jsonb, ${cr.purpose}, TRUE, ${expiresAt}
        )
        RETURNING *
      `;
      consent = createdConsent;

      // Create granular record_access_permissions rows
      if (selectedDocumentIds.length > 0) {
        for (const docId of selectedDocumentIds) {
          await sql`
            INSERT INTO record_access_permissions (
              clinic_id, patient_id, consent_id, doctor_id, document_id,
              access_mode, max_uses, expires_at
            ) VALUES (
              ${cr.clinic_id}, ${cr.patient_id}, ${consent.id}, ${cr.requesting_doctor_id}, ${docId},
              ${decision === 'one_time' ? 'one_time' : 'read'},
              ${decision === 'one_time' ? 1 : null}, ${expiresAt}
            )
          `;
        }
      } else {
        await sql`
          INSERT INTO record_access_permissions (
            clinic_id, patient_id, consent_id, doctor_id, access_mode, max_uses, expires_at
          ) VALUES (
            ${cr.clinic_id}, ${cr.patient_id}, ${consent.id}, ${cr.requesting_doctor_id},
            ${decision === 'one_time' ? 'one_time' : 'read'},
            ${decision === 'one_time' ? 1 : null}, ${expiresAt}
          )
        `;
      }
    }

    await writeAuditLog(sql, {
      clinicId: cr.clinic_id,
      actorRole: 'patient',
      action: decision === 'denied' ? 'DENY_CONSENT' : 'APPROVE_CONSENT',
      entityType: 'patient_consent',
      entityId: consent?.id || cr.id,
      patientId: cr.patient_id,
      updatedValue: { decision, selectedDocumentIds, otpVerified: true },
      ipAddress: ip,
    });

    return res.status(200).json({ ok: true, status: reqStatus, consent });
  }

  // POST /api/hc/consent/revoke
  if (subPath === '/consent/revoke' && req.method === 'POST') {
    const { consentId, token, reason = 'Revoked by patient' } = req.body || {};
    let targetConsentId = consentId;
    let clinicId = null;
    let patientId = null;

    if (!targetConsentId && token) {
      const [cr] = await sql`SELECT id, clinic_id, patient_id FROM consent_requests WHERE request_token = ${token} LIMIT 1`;
      if (cr) {
        const [pc] = await sql`SELECT id, clinic_id, patient_id FROM patient_consents WHERE consent_request_id = ${cr.id} ORDER BY created_at DESC LIMIT 1`;
        if (pc) targetConsentId = pc.id;
      }
    }

    if (!targetConsentId) return res.status(400).json({ error: 'consentId or valid token is required' });

    const [prev] = await sql`SELECT * FROM patient_consents WHERE id = ${targetConsentId} LIMIT 1`;
    if (!prev) return res.status(404).json({ error: 'Consent record not found' });
    clinicId = prev.clinic_id;
    patientId = prev.patient_id;

    await sql`
      UPDATE patient_consents SET revoked_at = NOW(), revoke_reason = ${reason} WHERE id = ${targetConsentId}
    `;
    await sql`
      UPDATE record_access_permissions SET revoked_at = NOW() WHERE consent_id = ${targetConsentId}
    `;
    if (prev.consent_request_id) {
      await sql`UPDATE consent_requests SET status = 'revoked' WHERE id = ${prev.consent_request_id}`;
    }

    // Legal compliance: do NOT delete underlying retained medical records; only prevent future cross-doctor access!
    await writeAuditLog(sql, {
      clinicId,
      actorRole: 'patient',
      action: 'REVOKE_CONSENT',
      entityType: 'patient_consent',
      entityId: targetConsentId,
      patientId,
      previousValue: { scope: prev.scope, revokedAt: null },
      updatedValue: { revokedAt: new Date().toISOString(), reason },
      ipAddress: ip,
    });

    return res.status(200).json({ ok: true, revokedConsentId: targetConsentId });
  }

  // GET /api/hc/consent/patient-list?patientId=...
  if (subPath === '/consent/patient-list' && req.method === 'GET') {
    const authUser = getHcAuthUser(req);
    if (!authUser) return res.status(401).json({ error: 'Unauthorised' });
    const clinicId = resolveClinicId(req, authUser);
    const patientId = req.query?.patientId;
    if (!clinicId || !patientId) return res.status(400).json({ error: 'clinicId and patientId required' });

    const requests = await sql`
      SELECT cr.*, d.full_name AS requesting_doctor_name
      FROM consent_requests cr
      JOIN doctors d ON d.id = cr.requesting_doctor_id
      WHERE cr.clinic_id = ${clinicId} AND cr.patient_id = ${patientId}
      ORDER BY cr.created_at DESC
    `;
    const consents = await sql`
      SELECT pc.*, d.full_name AS granted_to_doctor_name
      FROM patient_consents pc
      LEFT JOIN doctors d ON d.id = pc.granted_to_doctor_id
      WHERE pc.clinic_id = ${clinicId} AND pc.patient_id = ${patientId}
      ORDER BY pc.created_at DESC
    `;
    return res.status(200).json({ requests, consents });
  }

  // ── 2. DIGITAL VISIT PACK WORKFLOW ─────────────────────────────────────

  // GET /api/hc/visit-packs
  if (subPath === '/visit-packs' && req.method === 'GET') {
    const authUser = getHcAuthUser(req);
    if (!authUser) return res.status(401).json({ error: 'Unauthorised' });
    const clinicId = resolveClinicId(req, authUser);
    if (!clinicId) return res.status(403).json({ error: 'Forbidden' });

    const rows = await sql`
      SELECT vp.*, p.full_name AS patient_name, p.patient_code, p.phone AS patient_phone,
             d.full_name AS doctor_name
      FROM visit_packs vp
      JOIN patients p ON p.id = vp.patient_id
      JOIN doctors d ON d.id = vp.doctor_id
      WHERE vp.clinic_id = ${clinicId}
      ORDER BY vp.created_at DESC
      LIMIT 60
    `;
    return res.status(200).json({ visitPacks: rows });
  }

  // POST /api/hc/visit-packs/generate
  if (subPath === '/visit-packs/generate' && req.method === 'POST') {
    const authUser = getHcAuthUser(req);
    if (!authUser) return res.status(401).json({ error: 'Unauthorised' });
    const clinicId = resolveClinicId(req, authUser);
    if (!clinicId) return res.status(403).json({ error: 'Forbidden' });

    const { patientId, doctorId, appointmentId, consultationId, prescriptionId, billId, nextAppointmentDate, customSummary } =
      req.body || {};
    if (!patientId) return res.status(400).json({ error: 'patientId is required' });

    const effectiveDoctorId = authUser.doctorId || doctorId;
    if (!effectiveDoctorId) return res.status(400).json({ error: 'doctorId is required' });

    const [patient] = await sql`SELECT * FROM patients WHERE id = ${patientId} AND clinic_id = ${clinicId} LIMIT 1`;
    const [doctor] = await sql`SELECT * FROM doctors WHERE id = ${effectiveDoctorId} LIMIT 1`;
    const [clinic] = await sql`SELECT * FROM clinics WHERE id = ${clinicId} LIMIT 1`;
    if (!patient || !doctor || !clinic) return res.status(404).json({ error: 'Patient, doctor, or clinic not found' });

    const [consultation] = consultationId
      ? await sql`SELECT * FROM consultation_records WHERE id = ${consultationId} LIMIT 1`
      : await sql`SELECT * FROM consultation_records WHERE patient_id = ${patientId} AND doctor_id = ${effectiveDoctorId} ORDER BY created_at DESC LIMIT 1`;
    const [prescription] = prescriptionId
      ? await sql`SELECT * FROM prescriptions WHERE id = ${prescriptionId} LIMIT 1`
      : await sql`SELECT * FROM prescriptions WHERE patient_id = ${patientId} AND doctor_id = ${effectiveDoctorId} ORDER BY created_at DESC LIMIT 1`;
    const [bill] = billId
      ? await sql`SELECT * FROM bills WHERE id = ${billId} LIMIT 1`
      : await sql`SELECT * FROM bills WHERE patient_id = ${patientId} AND clinic_id = ${clinicId} ORDER BY created_at DESC LIMIT 1`;
    const payments = bill
      ? await sql`SELECT * FROM payments WHERE bill_id = ${bill.id} ORDER BY paid_at DESC`
      : [];
    const labReports = await sql`
      SELECT id, title, category, document_date, file_name
      FROM patient_documents
      WHERE patient_id = ${patientId} AND clinic_id = ${clinicId} AND deleted_at IS NULL
      ORDER BY document_date DESC LIMIT 5
    `;

    const summaryJson = {
      clinic: { name: clinic.name, address: clinic.address, phone: clinic.phone, regNo: clinic.registration_number },
      doctor: { name: doctor.full_name, qualifications: doctor.qualifications, speciality: doctor.speciality, regNo: doctor.medical_reg_no },
      patient: { name: patient.full_name, code: patient.patient_code, age: patient.age, gender: patient.gender },
      consultationSummary: customSummary || consultation?.advice || consultation?.diagnosis || 'Consultation completed',
      diagnosis: consultation?.diagnosis || null,
      vitals: consultation?.vitals_json || {},
      prescription: prescription || null,
      bill: bill || null,
      payments,
      labReports,
      nextAppointmentDate: nextAppointmentDate || consultation?.follow_up_date || null,
      generatedAt: new Date().toISOString(),
    };

    const packToken = generateSecureToken(16);
    const expiresAt = new Date(Date.now() + 30 * 86400_000).toISOString();

    const [pack] = await sql`
      INSERT INTO visit_packs (
        pack_token, clinic_id, doctor_id, patient_id, appointment_id,
        consultation_id, prescription_id, bill_id, summary_json, expires_at, sent_via_whatsapp
      ) VALUES (
        ${packToken}, ${clinicId}, ${effectiveDoctorId}, ${patientId}, ${appointmentId || null},
        ${consultation?.id || null}, ${prescription?.id || null}, ${bill?.id || null},
        ${JSON.stringify(summaryJson)}::jsonb, ${expiresAt}, TRUE
      )
      RETURNING *
    `;

    const msg =
      `Your Digital Visit Pack from ${clinic.name} (${doctor.full_name}) is ready.\n` +
      `Includes: Prescription, Consultation Summary, Bill & Receipt.\n` +
      `Download securely with OTP verification:\n/pack/${packToken}`;

    await sendWhatsAppMessage(sql, {
      clinicId,
      patientId,
      toPhone: patient.phone,
      title: 'Digital Visit Pack Ready',
      message: msg,
      payload: { packToken, packUrl: `/pack/${packToken}` },
    });

    await writeAuditLog(sql, {
      clinicId,
      userId: authUser.userId,
      actorRole: authUser.role,
      action: 'GENERATE_VISIT_PACK',
      entityType: 'visit_pack',
      entityId: pack.id,
      patientId,
      appointmentId: appointmentId || null,
      updatedValue: { packToken },
      ipAddress: ip,
    });

    return res.status(201).json({ visitPack: pack, packLink: `/pack/${packToken}`, whatsappPreview: msg });
  }

  // POST /api/hc/visit-packs/request-otp
  if (subPath === '/visit-packs/request-otp' && req.method === 'POST') {
    const { token } = req.body || {};
    if (!token) return res.status(400).json({ error: 'token is required' });
    const [vp] = await sql`
      SELECT vp.id, vp.clinic_id, vp.patient_id, p.phone, c.name AS clinic_name, d.full_name AS doctor_name
      FROM visit_packs vp
      JOIN patients p ON p.id = vp.patient_id
      JOIN clinics c ON c.id = vp.clinic_id
      JOIN doctors d ON d.id = vp.doctor_id
      WHERE vp.pack_token = ${token}
      LIMIT 1
    `;
    if (!vp) return res.status(404).json({ error: 'Visit Pack not found' });
    const cooldownSec = Number(process.env.HC_OTP_COOLDOWN_SEC ?? 30);
    if (cooldownSec > 0) {
      const cd = await enforceOtpResendCooldown(sql, { subjectType: 'visit_pack', subjectId: vp.id, cooldownSeconds: cooldownSec });
      if (!cd.allowed) return res.status(429).json({ error: `Please wait ${cd.retryAfterSeconds}s before requesting another OTP.` });
    }
    const otp = generateNumericOtp(6);
    const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
    await sql`
      INSERT INTO otp_verifications (subject_type, subject_id, phone, otp_hash, demo_otp_preview, expires_at)
      VALUES ('visit_pack', ${vp.id}, ${vp.phone}, ${hashOtp(otp)}, ${isProductionEnv() ? null : otp}, ${expiresAt})
    `;
    const smsRes = await sendSmsOtp(sql, {
      clinicId: vp.clinic_id,
      patientId: vp.patient_id,
      phone: vp.phone,
      otp,
      purpose: 'visit_pack',
    });
    return res.status(200).json({
      ok: true,
      smsStatus: smsRes.status,
      clinicName: vp.clinic_name,
      doctorName: vp.doctor_name,
      maskedPhone: vp.phone.replace(/.(?=.{4})/g, '*'),
      demoOtpPreview: !isProductionEnv() ? otp : undefined,
    });
  }

  // POST /api/hc/visit-packs/access
  if (subPath === '/visit-packs/access' && req.method === 'POST') {
    const rl = checkRateLimit(`vp-otp:${ip}`, 20, 60_000);
    if (!rl.allowed) return res.status(429).json({ error: 'Too many verification attempts' });

    const { token, otp } = req.body || {};
    if (!token || !otp) return res.status(400).json({ error: 'token and otp are required' });
    const [vp] = await sql`SELECT * FROM visit_packs WHERE pack_token = ${token} LIMIT 1`;
    if (!vp) return res.status(404).json({ error: 'Visit Pack not found' });
    if (new Date(vp.expires_at).getTime() < Date.now()) {
      return res.status(400).json({ error: 'Visit Pack link expired' });
    }

    const otpCheck = await verifyAndConsumeOtp(sql, { subjectType: 'visit_pack', subjectId: vp.id, otp, maxAttempts: 5 });
    if (!otpCheck.ok) return res.status(otpCheck.status).json({ error: otpCheck.error });

    const [updated] = await sql`
      UPDATE visit_packs SET download_count = download_count + 1, last_accessed_at = NOW()
      WHERE id = ${vp.id}
      RETURNING *
    `;

    await writeAuditLog(sql, {
      clinicId: vp.clinic_id,
      actorRole: 'patient',
      action: 'ACCESS_VISIT_PACK',
      entityType: 'visit_pack',
      entityId: vp.id,
      patientId: vp.patient_id,
      ipAddress: ip,
    });

    return res.status(200).json({ visitPack: updated });
  }

  return null;
}
