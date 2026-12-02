import { getHcDb } from '../db.js';
import { getHcAuthUser, hasPermission, getClientIp, writeAuditLog } from '../auth.js';
import { isProductionEnv } from '../env.js';
import { resolveClinicId } from './clinic_admin.js';
import {
  getCloudinaryUploadSignature,
  getCloudinarySignedDownloadUrl,
  signDocumentDownloadToken,
  verifyDocumentDownloadToken,
  validateMedicalUpload,
} from '../storage.js';

export default async function recordsRoutes(req, res, subPath) {
  if (!subPath.startsWith('/patients') && !subPath.startsWith('/records')) return null;

  const { sql } = await getHcDb();
  const ip = getClientIp(req);

  // Expiring signed download endpoint (validates HMAC token, ownership & replay limit)
  if (subPath === '/records/documents/download' && req.method === 'GET') {
    const verified = verifyDocumentDownloadToken(req.query?.token);
    if (!verified) return res.status(401).json({ error: 'Invalid or expired download link' });

    const [tokRow] = await sql`
      SELECT * FROM document_access_tokens
      WHERE jti = ${verified.jti}
        AND document_id = ${verified.documentId}
        AND clinic_id = ${verified.clinicId}
        AND patient_id = ${verified.patientId}
        AND revoked_at IS NULL
        AND expires_at > NOW()
        AND used_count < max_uses
      LIMIT 1
    `;
    if (!tokRow) {
      return res.status(401).json({ error: 'Download token expired, revoked, or replay limit exceeded' });
    }

    const [doc] = await sql`
      SELECT id, clinic_id, patient_id, title, file_name, file_mime, file_data_url, storage_key
      FROM patient_documents
      WHERE id = ${verified.documentId}
        AND clinic_id = ${verified.clinicId}
        AND patient_id = ${verified.patientId}
        AND deleted_at IS NULL
      LIMIT 1
    `;
    if (!doc) return res.status(404).json({ error: 'Document not found' });

    await sql`UPDATE document_access_tokens SET used_count = used_count + 1 WHERE jti = ${verified.jti}`;
    await writeAuditLog(sql, {
      clinicId: doc.clinic_id,
      userId: verified.userId || null,
      actorRole: 'authorised_viewer',
      action: 'DOWNLOAD_PATIENT_DOCUMENT',
      entityType: 'patient_document',
      entityId: doc.id,
      patientId: doc.patient_id,
      updatedValue: { jti: verified.jti, usedCount: Number(tokRow.used_count) + 1 },
      ipAddress: ip,
    });

    if (doc.storage_key) {
      const cdnUrl = getCloudinarySignedDownloadUrl(doc.storage_key, 300);
      if (cdnUrl) {
        return res.status(200).json({ redirectUrl: cdnUrl, fileName: doc.file_name, fileMime: doc.file_mime });
      }
    }
    if (!isProductionEnv() && doc.file_data_url && doc.file_data_url.startsWith('data:')) {
      const m = doc.file_data_url.match(/^data:([^;]+);base64,(.+)$/);
      if (m) {
        const buf = Buffer.from(m[2], 'base64');
        res.setHeader('Content-Type', m[1] || doc.file_mime || 'application/octet-stream');
        res.setHeader('Content-Disposition', `attachment; filename="${doc.file_name.replace(/[^a-zA-Z0-9._-]/g, '_')}"`);
        return res.status(200).send(buf);
      }
    }
    return res.status(200).json({ id: doc.id, title: doc.title, fileName: doc.file_name, fileMime: doc.file_mime });
  }

  const authUser = getHcAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Unauthorised' });

  const clinicId = resolveClinicId(req, authUser);
  if (!clinicId) return res.status(403).json({ error: 'Forbidden: cross-clinic access denied' });

  // GET /api/hc/patients
  if (subPath === '/patients' && req.method === 'GET') {
    const q = String(req.query?.q || '').trim().toLowerCase();
    const rows = await sql`
      SELECT p.id, p.patient_code, p.clinic_id, p.full_name, p.dob, p.age, p.gender,
             p.phone, p.email, p.address, p.emergency_contact_name, p.emergency_contact_phone,
             p.blood_group, p.known_allergies, p.chronic_conditions, p.current_medications,
             p.preferred_language, p.created_at,
             (SELECT COUNT(*) FROM appointments a WHERE a.patient_id = p.id) AS visit_count,
             (SELECT MAX(a.appointment_date) FROM appointments a WHERE a.patient_id = p.id) AS last_visit_date
      FROM patients p
      WHERE p.clinic_id = ${clinicId} AND p.deleted_at IS NULL
      ORDER BY p.created_at DESC
    `;
    const filtered = q
      ? rows.filter(
          (r) =>
            r.full_name.toLowerCase().includes(q) ||
            r.phone.toLowerCase().includes(q) ||
            r.patient_code.toLowerCase().includes(q)
        )
      : rows;
    return res.status(200).json({ patients: filtered });
  }

  // POST /api/hc/patients
  if (subPath === '/patients' && req.method === 'POST') {
    if (!hasPermission(authUser, 'register_patients')) {
      return res.status(403).json({ error: 'Permission denied: register_patients required' });
    }
    const {
      fullName,
      dob,
      age,
      gender,
      phone,
      email,
      address,
      emergencyContactName,
      emergencyContactPhone,
      bloodGroup,
      knownAllergies,
      chronicConditions,
      currentMedications,
      preferredLanguage = 'en',
    } = req.body || {};

    if (!fullName || !phone) {
      return res.status(400).json({ error: 'fullName and phone are required' });
    }
    const code = `PAT-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
    const [created] = await sql`
      INSERT INTO patients (
        patient_code, clinic_id, full_name, dob, age, gender, phone, email, address,
        emergency_contact_name, emergency_contact_phone, blood_group, known_allergies,
        chronic_conditions, current_medications, preferred_language, created_by
      ) VALUES (
        ${code}, ${clinicId}, ${fullName.trim()}, ${dob || null}, ${age ? Number(age) : null},
        ${gender || null}, ${phone.trim()}, ${email || null}, ${address || null},
        ${emergencyContactName || null}, ${emergencyContactPhone || null}, ${bloodGroup || null},
        ${knownAllergies || null}, ${chronicConditions || null}, ${currentMedications || null},
        ${preferredLanguage}, ${authUser.userId}
      )
      RETURNING *
    `;
    await writeAuditLog(sql, {
      clinicId,
      userId: authUser.userId,
      actorRole: authUser.role,
      action: 'REGISTER_PATIENT',
      entityType: 'patient',
      entityId: created.id,
      patientId: created.id,
      updatedValue: { patientCode: code, fullName },
      ipAddress: ip,
    });
    return res.status(201).json({ patient: created });
  }

  // PATCH /api/hc/patients
  if (subPath === '/patients' && req.method === 'PATCH') {
    if (!hasPermission(authUser, 'edit_patient_contact')) {
      return res.status(403).json({ error: 'Permission denied: edit_patient_contact required' });
    }
    const { patientId, fullName, phone, email, address, emergencyContactName, emergencyContactPhone, preferredLanguage } =
      req.body || {};
    if (!patientId) return res.status(400).json({ error: 'patientId is required' });
    const [prev] = await sql`SELECT * FROM patients WHERE id = ${patientId} AND clinic_id = ${clinicId} LIMIT 1`;
    if (!prev) return res.status(404).json({ error: 'Patient not found' });

    const [updated] = await sql`
      UPDATE patients
      SET full_name = COALESCE(${fullName || null}, full_name),
          phone = COALESCE(${phone || null}, phone),
          email = COALESCE(${email || null}, email),
          address = COALESCE(${address || null}, address),
          emergency_contact_name = COALESCE(${emergencyContactName || null}, emergency_contact_name),
          emergency_contact_phone = COALESCE(${emergencyContactPhone || null}, emergency_contact_phone),
          preferred_language = COALESCE(${preferredLanguage || null}, preferred_language),
          updated_at = NOW()
      WHERE id = ${patientId} AND clinic_id = ${clinicId}
      RETURNING *
    `;
    await writeAuditLog(sql, {
      clinicId,
      userId: authUser.userId,
      actorRole: authUser.role,
      action: 'EDIT_PATIENT_CONTACT',
      entityType: 'patient',
      entityId: patientId,
      patientId,
      previousValue: { phone: prev.phone, email: prev.email, address: prev.address },
      updatedValue: { phone: updated.phone, email: updated.email, address: updated.address },
      ipAddress: ip,
    });
    return res.status(200).json({ patient: updated });
  }

  // GET /api/hc/patients/timeline?patientId=...
  if (subPath === '/patients/timeline' && req.method === 'GET') {
    const patientId = req.query?.patientId;
    if (!patientId) return res.status(400).json({ error: 'patientId is required' });

    const [patient] = await sql`
      SELECT * FROM patients WHERE id = ${patientId} AND clinic_id = ${clinicId} AND deleted_at IS NULL LIMIT 1
    `;
    if (!patient) return res.status(404).json({ error: 'Patient not found in this clinic' });

    const appointments = await sql`
      SELECT a.*, d.full_name AS doctor_name, d.speciality
      FROM appointments a
      JOIN doctors d ON d.id = a.doctor_id
      WHERE a.patient_id = ${patientId} AND a.clinic_id = ${clinicId}
      ORDER BY a.appointment_date DESC, a.created_at DESC
    `;

    // Receptionists / non-clinical staff are strictly blocked from restricted medical notes & doctor-only history
    const canViewMedical = hasPermission(authUser, 'view_medical_history');
    if (!canViewMedical) {
      const sharedDocs = await sql`
        SELECT id, category, title, document_date, file_name, file_mime, visibility, created_at
        FROM patient_documents
        WHERE patient_id = ${patientId} AND clinic_id = ${clinicId} AND deleted_at IS NULL
          AND visibility = 'clinic_shared'
        ORDER BY document_date DESC, created_at DESC
      `;
      return res.status(200).json({
        patient,
        appointments,
        consultations: [],
        prescriptions: [],
        documents: sharedDocs,
        medicalAccessRestricted: true,
        restrictionMessage: 'Medical history and consultation notes are restricted to authorised doctors.',
      });
    }

    const viewerDoctorId = authUser.doctorId;

    // Fetch active consents granted to this doctor (or clinic-wide ongoing)
    const activeConsents = await sql`
      SELECT * FROM patient_consents
      WHERE clinic_id = ${clinicId}
        AND patient_id = ${patientId}
        AND revoked_at IS NULL
        AND (expires_at IS NULL OR expires_at > NOW())
        AND (
          scope = 'clinic_ongoing'
          OR granted_to_doctor_id = ${viewerDoctorId}
        )
      ORDER BY granted_at DESC
    `;

    const allConsultations = await sql`
      SELECT cr.*, d.full_name AS doctor_name, d.speciality
      FROM consultation_records cr
      JOIN doctors d ON d.id = cr.doctor_id
      WHERE cr.patient_id = ${patientId} AND cr.clinic_id = ${clinicId}
      ORDER BY cr.visit_date DESC, cr.created_at DESC
    `;

    const allPrescriptions = await sql`
      SELECT rx.*, d.full_name AS doctor_name
      FROM prescriptions rx
      JOIN doctors d ON d.id = rx.doctor_id
      WHERE rx.patient_id = ${patientId} AND rx.clinic_id = ${clinicId}
      ORDER BY rx.issued_at DESC
    `;

    const allDocuments = await sql`
      SELECT pd.*, d.full_name AS doctor_name
      FROM patient_documents pd
      LEFT JOIN doctors d ON d.id = pd.doctor_id
      WHERE pd.patient_id = ${patientId} AND pd.clinic_id = ${clinicId} AND pd.deleted_at IS NULL
      ORDER BY pd.document_date DESC, pd.created_at DESC
    `;

    // Check granular record_access_permissions (for one-time vs ongoing)
    const permRows = await sql`
      SELECT rap.*
      FROM record_access_permissions rap
      JOIN patient_consents pc ON pc.id = rap.consent_id
      WHERE rap.clinic_id = ${clinicId}
        AND rap.patient_id = ${patientId}
        AND rap.doctor_id = ${viewerDoctorId}
        AND rap.revoked_at IS NULL
        AND pc.revoked_at IS NULL
        AND (rap.expires_at IS NULL OR rap.expires_at > NOW())
        AND (rap.max_uses IS NULL OR rap.used_count < rap.max_uses)
    `;

    const hasClinicOngoing = activeConsents.some((c) => c.scope === 'clinic_ongoing');
    const hasOneTimeCategory = (cat) =>
      activeConsents.some(
        (c) =>
          c.scope === 'one_time' &&
          (!c.allowed_categories_json?.length || c.allowed_categories_json.includes(cat))
      );
    const hasDocPermission = (docId) =>
      permRows.some((p) => !p.document_id || p.document_id === docId) || hasClinicOngoing;

    const visibleConsultations = [];
    let lockedConsultationsCount = 0;
    for (const c of allConsultations) {
      const isOwn = c.doctor_id === viewerDoctorId;
      const isShared = c.visibility === 'clinic_shared';
      const hasConsent =
        hasClinicOngoing ||
        (c.visibility !== 'restricted' && hasOneTimeCategory('consultation_summaries')) ||
        permRows.some((p) => p.consultation_id === c.id);

      if (isOwn || isShared || hasConsent) {
        visibleConsultations.push(c);
      } else {
        lockedConsultationsCount += 1;
      }
    }

    const visiblePrescriptions = [];
    let lockedPrescriptionsCount = 0;
    for (const rx of allPrescriptions) {
      const isOwn = rx.doctor_id === viewerDoctorId;
      const hasConsent = hasClinicOngoing || hasOneTimeCategory('prescriptions') || permRows.length > 0;
      if (isOwn || hasConsent) {
        visiblePrescriptions.push(rx);
      } else {
        lockedPrescriptionsCount += 1;
      }
    }

    const visibleDocuments = [];
    let lockedDocumentsCount = 0;
    for (const doc of allDocuments) {
      const isOwn = doc.doctor_id === viewerDoctorId;
      const isClinicShared = doc.visibility === 'clinic_shared' || doc.visibility === 'patient_uploaded';
      const hasConsent =
        doc.visibility !== 'restricted' &&
        (hasDocPermission(doc.id) || hasOneTimeCategory('reports'));
      if (isOwn || isClinicShared || hasConsent) {
        visibleDocuments.push(doc);
      } else {
        lockedDocumentsCount += 1;
      }
    }

    // Consume one-time permissions if viewer accessed cross-doctor records
    const accessedCrossDoctor =
      visibleConsultations.some((c) => c.doctor_id !== viewerDoctorId) ||
      visiblePrescriptions.some((r) => r.doctor_id !== viewerDoctorId) ||
      visibleDocuments.some((d) => d.doctor_id && d.doctor_id !== viewerDoctorId);

    if (accessedCrossDoctor && permRows.length > 0) {
      const oneTimePerms = permRows.filter((p) => p.access_mode === 'one_time');
      for (const p of oneTimePerms) {
        await sql`
          UPDATE record_access_permissions SET used_count = used_count + 1 WHERE id = ${p.id}
        `;
      }
      await writeAuditLog(sql, {
        clinicId,
        userId: authUser.userId,
        actorRole: authUser.role,
        action: 'ACCESS_CONSENTED_RECORDS',
        entityType: 'patient_records',
        entityId: patientId,
        patientId,
        updatedValue: {
          viewerDoctorId,
          consultationsCount: visibleConsultations.length,
          prescriptionsCount: visiblePrescriptions.length,
          documentsCount: visibleDocuments.length,
        },
        ipAddress: ip,
      });
    }

    const followUps = await sql`
      SELECT f.*, d.full_name AS doctor_name
      FROM follow_ups f
      JOIN doctors d ON d.id = f.doctor_id
      WHERE f.patient_id = ${patientId} AND f.clinic_id = ${clinicId}
      ORDER BY f.due_date ASC
    `;

    return res.status(200).json({
      patient,
      appointments,
      consultations: visibleConsultations,
      prescriptions: visiblePrescriptions,
      documents: visibleDocuments,
      followUps,
      activeConsents,
      lockedRecordsSummary: {
        consultations: lockedConsultationsCount,
        prescriptions: lockedPrescriptionsCount,
        documents: lockedDocumentsCount,
        requiresPatientConsent:
          lockedConsultationsCount + lockedPrescriptionsCount + lockedDocumentsCount > 0,
      },
    });
  }

  // POST /api/hc/records/consultations (Doctor ONLY)
  if (subPath === '/records/consultations' && req.method === 'POST') {
    if (!hasPermission(authUser, 'add_consultation_notes') || authUser.role !== 'doctor') {
      return res.status(403).json({ error: 'Only authorised doctors can add consultation notes' });
    }
    const {
      patientId,
      appointmentId,
      visitDate,
      chiefComplaint,
      clinicalNotes,
      diagnosis,
      vitals = {},
      advice,
      followUpDate,
      visibility = 'doctor_only',
    } = req.body || {};

    if (!patientId) return res.status(400).json({ error: 'patientId is required' });
    const vDate = visitDate || new Date().toISOString().slice(0, 10);

    const [record] = await sql`
      INSERT INTO consultation_records (
        clinic_id, doctor_id, patient_id, appointment_id, visit_date,
        chief_complaint, clinical_notes, diagnosis, vitals_json, advice,
        follow_up_date, visibility, created_by
      ) VALUES (
        ${clinicId}, ${authUser.doctorId}, ${patientId}, ${appointmentId || null}, ${vDate},
        ${chiefComplaint || null}, ${clinicalNotes || null}, ${diagnosis || null},
        ${JSON.stringify(vitals)}::jsonb, ${advice || null}, ${followUpDate || null},
        ${visibility}, ${authUser.userId}
      )
      RETURNING *
    `;

    if (followUpDate) {
      await sql`
        INSERT INTO follow_ups (clinic_id, doctor_id, patient_id, appointment_id, due_date, reason, status)
        VALUES (${clinicId}, ${authUser.doctorId}, ${patientId}, ${appointmentId || null}, ${followUpDate}, ${advice || chiefComplaint || 'Scheduled follow-up'}, 'pending')
      `;
    }

    await writeAuditLog(sql, {
      clinicId,
      userId: authUser.userId,
      actorRole: authUser.role,
      action: 'ADD_CONSULTATION_NOTE',
      entityType: 'consultation_record',
      entityId: record.id,
      patientId,
      appointmentId: appointmentId || null,
      updatedValue: { visibility, diagnosis, followUpDate },
      ipAddress: ip,
    });

    return res.status(201).json({ consultation: record });
  }

  // POST /api/hc/records/prescriptions
  if (subPath === '/records/prescriptions' && req.method === 'POST') {
    if (!hasPermission(authUser, 'upload_prescriptions')) {
      return res.status(403).json({ error: 'Permission denied: upload_prescriptions required' });
    }
    const {
      patientId,
      doctorId,
      appointmentId,
      consultationId,
      prescriptionType = 'uploaded_photo',
      fileUrl,
      fileMime = 'image/jpeg',
      items = [],
      notes,
    } = req.body || {};
    if (!patientId) return res.status(400).json({ error: 'patientId is required' });
    if (fileUrl) {
      const sUrl = String(fileUrl).trim().toLowerCase();
      if (sUrl.startsWith('javascript:') || sUrl.startsWith('data:text/html') || sUrl.startsWith('data:image/svg')) {
        return res.status(400).json({ error: 'Unsafe prescription file URL rejected' });
      }
    }
    const effectiveDoctorId = authUser.doctorId || doctorId;
    if (!effectiveDoctorId) return res.status(400).json({ error: 'doctorId is required' });

    const [rx] = await sql`
      INSERT INTO prescriptions (
        clinic_id, doctor_id, patient_id, appointment_id, consultation_id,
        prescription_type, file_url, file_mime, items_json, notes, created_by
      ) VALUES (
        ${clinicId}, ${effectiveDoctorId}, ${patientId}, ${appointmentId || null}, ${consultationId || null},
        ${prescriptionType}, ${fileUrl || null}, ${fileMime}, ${JSON.stringify(items)}::jsonb,
        ${notes || null}, ${authUser.userId}
      )
      RETURNING *
    `;
    await writeAuditLog(sql, {
      clinicId,
      userId: authUser.userId,
      actorRole: authUser.role,
      action: 'UPLOAD_PRESCRIPTION',
      entityType: 'prescription',
      entityId: rx.id,
      patientId,
      appointmentId: appointmentId || null,
      updatedValue: { prescriptionType },
      ipAddress: ip,
    });
    return res.status(201).json({ prescription: rx });
  }

  // POST /api/hc/records/documents
  if (subPath === '/records/documents' && req.method === 'POST') {
    if (!hasPermission(authUser, 'upload_reports')) {
      return res.status(403).json({ error: 'Permission denied: upload_reports required' });
    }
    const {
      patientId,
      doctorId,
      category = 'lab_report',
      title,
      documentDate,
      fileName,
      fileMime = 'application/pdf',
      fileSize = 0,
      fileDataUrl,
      notes,
      visibility = 'clinic_shared',
      ocrText,
    } = req.body || {};

    if (!patientId || !title || !fileName) {
      return res.status(400).json({ error: 'patientId, title, and fileName are required' });
    }

    const storageKey = req.body?.storageKey || null;
    const validation = validateMedicalUpload({ fileName, fileMime, fileSize, storageKey, fileDataUrl });
    if (!validation.ok) {
      return res.status(validation.status).json({ error: validation.error });
    }

    const [patientExists] = await sql`
      SELECT id FROM patients WHERE id = ${patientId} AND clinic_id = ${clinicId} AND deleted_at IS NULL LIMIT 1
    `;
    if (!patientExists) return res.status(404).json({ error: 'Patient not found in this clinic' });

    const [doc] = await sql`
      INSERT INTO patient_documents (
        clinic_id, patient_id, uploaded_by_user_id, uploaded_by_role, doctor_id,
        category, title, document_date, file_name, file_mime, file_size,
        storage_key, file_data_url, notes, visibility, ocr_text, ocr_verified
      ) VALUES (
        ${clinicId}, ${patientId}, ${authUser.userId}, ${authUser.role},
        ${authUser.doctorId || doctorId || null}, ${category}, ${title},
        ${documentDate || new Date().toISOString().slice(0, 10)}, ${fileName}, ${fileMime},
        ${Number(fileSize || 0)}, ${storageKey}, ${isProductionEnv() ? null : fileDataUrl || null}, ${notes || null},
        ${visibility}, ${ocrText || null}, FALSE
      )
      RETURNING *
    `;

    await writeAuditLog(sql, {
      clinicId,
      userId: authUser.userId,
      actorRole: authUser.role,
      action: 'UPLOAD_PATIENT_DOCUMENT',
      entityType: 'patient_document',
      entityId: doc.id,
      patientId,
      updatedValue: { category, title, visibility, storageMode: storageKey ? 'cloudinary' : 'dev_inline' },
      ipAddress: ip,
    });

    const signed = signDocumentDownloadToken({ documentId: doc.id, clinicId, patientId, userId: authUser.userId });
    await sql`
      INSERT INTO document_access_tokens (jti, document_id, clinic_id, patient_id, issued_to_user_id, max_uses, expires_at)
      VALUES (${signed.jti}, ${doc.id}, ${clinicId}, ${patientId}, ${authUser.userId}, 3, ${new Date(signed.exp).toISOString()})
    `;
    return res.status(201).json({
      document: { ...doc, signedDownloadUrl: `/api/hc/records/documents/download?token=${signed.token}` },
    });
  }

  // DELETE /api/hc/records/documents (soft delete + revoke outstanding download tokens)
  if (subPath === '/records/documents' && req.method === 'DELETE') {
    const documentId = req.query?.documentId || req.body?.documentId;
    if (!documentId) return res.status(400).json({ error: 'documentId is required' });
    const [doc] = await sql`
      SELECT * FROM patient_documents WHERE id = ${documentId} AND clinic_id = ${clinicId} AND deleted_at IS NULL LIMIT 1
    `;
    if (!doc) return res.status(404).json({ error: 'Document not found' });
    const isAuthor = authUser.role === 'doctor' && doc.doctor_id === authUser.doctorId;
    if (!isAuthor && authUser.role !== 'clinic_admin') {
      return res.status(403).json({ error: 'Only the authoring doctor or clinic admin may delete this document' });
    }
    await sql`UPDATE patient_documents SET deleted_at = NOW(), updated_at = NOW() WHERE id = ${documentId}`;
    await sql`UPDATE document_access_tokens SET revoked_at = NOW() WHERE document_id = ${documentId}`;
    await writeAuditLog(sql, {
      clinicId,
      userId: authUser.userId,
      actorRole: authUser.role,
      action: 'DELETE_PATIENT_DOCUMENT',
      entityType: 'patient_document',
      entityId: documentId,
      patientId: doc.patient_id,
      ipAddress: ip,
    });
    return res.status(200).json({ ok: true });
  }

  // POST /api/hc/records/storage/sign (Cloudinary authenticated upload signature)
  if (subPath === '/records/storage/sign' && req.method === 'POST') {
    if (!hasPermission(authUser, 'upload_reports') && !hasPermission(authUser, 'upload_prescriptions')) {
      return res.status(403).json({ error: 'Permission denied' });
    }
    const { patientId } = req.body || {};
    const sig = getCloudinaryUploadSignature({ clinicId, patientId: patientId || 'general' });
    if (isProductionEnv() && !sig.configured) {
      return res.status(503).json(sig);
    }
    return res.status(200).json(sig);
  }

  // GET /api/hc/records/documents/signed-link?documentId=...
  if (subPath === '/records/documents/signed-link' && req.method === 'GET') {
    const documentId = req.query?.documentId;
    if (!documentId) return res.status(400).json({ error: 'documentId required' });
    const [doc] = await sql`
      SELECT id, clinic_id, patient_id, visibility, doctor_id
      FROM patient_documents
      WHERE id = ${documentId} AND clinic_id = ${clinicId} AND deleted_at IS NULL
      LIMIT 1
    `;
    if (!doc) return res.status(404).json({ error: 'Document not found' });

    const isClinicShared = doc.visibility === 'clinic_shared' || doc.visibility === 'patient_uploaded';
    if (!hasPermission(authUser, 'view_medical_history')) {
      if (doc.visibility !== 'clinic_shared') {
        return res.status(403).json({ error: 'Access restricted: non-clinical staff cannot download restricted records' });
      }
    } else if (doc.doctor_id && doc.doctor_id !== authUser.doctorId && !isClinicShared) {
      // Enforce patient consent for cross-doctor documents!
      const consents = await sql`
        SELECT pc.id FROM patient_consents pc
        WHERE pc.clinic_id = ${clinicId} AND pc.patient_id = ${doc.patient_id}
          AND pc.revoked_at IS NULL AND (pc.expires_at IS NULL OR pc.expires_at > NOW())
          AND (pc.scope = 'clinic_ongoing' OR pc.granted_to_doctor_id = ${authUser.doctorId})
        LIMIT 1
      `;
      if (!consents[0] || doc.visibility === 'restricted') {
        return res.status(403).json({ error: 'Patient consent required to access another doctor’s document' });
      }
    }

    const signed = signDocumentDownloadToken({
      documentId: doc.id,
      clinicId,
      patientId: doc.patient_id,
      userId: authUser.userId,
    });
    await sql`
      INSERT INTO document_access_tokens (jti, document_id, clinic_id, patient_id, issued_to_user_id, max_uses, expires_at)
      VALUES (${signed.jti}, ${doc.id}, ${clinicId}, ${doc.patient_id}, ${authUser.userId}, 3, ${new Date(signed.exp).toISOString()})
    `;
    return res.status(200).json({
      url: `/api/hc/records/documents/download?token=${signed.token}`,
      expiresAt: new Date(signed.exp).toISOString(),
    });
  }

  // POST /api/hc/records/documents/ocr (OCR extraction — strictly unverified until doctor review)
  if (subPath === '/records/documents/ocr' && req.method === 'POST') {
    if (!hasPermission(authUser, 'upload_reports')) {
      return res.status(403).json({ error: 'Permission denied' });
    }
    const { documentId, base64Image, rawHint } = req.body || {};
    if (!documentId) return res.status(400).json({ error: 'documentId is required' });
    const [doc] = await sql`SELECT * FROM patient_documents WHERE id = ${documentId} AND clinic_id = ${clinicId} LIMIT 1`;
    if (!doc) return res.status(404).json({ error: 'Document not found' });

    let extractedText = '';
    let ocrSource = 'local_stub';
    if (process.env.OCR_SPACE_API_KEY && base64Image) {
      try {
        const form = new URLSearchParams();
        form.set('apikey', process.env.OCR_SPACE_API_KEY);
        form.set('base64Image', base64Image);
        form.set('OCREngine', '2');
        const ocrResp = await fetch('https://api.ocr.space/parse/image', { method: 'POST', body: form });
        const ocrJson = await ocrResp.json();
        extractedText = ocrJson?.ParsedResults?.[0]?.ParsedText || '';
        ocrSource = 'ocr_space';
      } catch {}
    }
    if (!extractedText) {
      extractedText =
        rawHint ||
        `[OCR Draft — Unverified] Document: ${doc.title} (${doc.category}) | File: ${doc.file_name} | Date: ${doc.document_date || 'N/A'}. Requires authorised doctor review before clinical reliance.`;
    }

    const [updated] = await sql`
      UPDATE patient_documents
      SET ocr_text = ${extractedText}, ocr_verified = FALSE, updated_at = NOW()
      WHERE id = ${documentId} AND clinic_id = ${clinicId}
      RETURNING *
    `;
    await writeAuditLog(sql, {
      clinicId,
      userId: authUser.userId,
      actorRole: authUser.role,
      action: 'RUN_DOCUMENT_OCR',
      entityType: 'patient_document',
      entityId: documentId,
      patientId: doc.patient_id,
      updatedValue: { ocrSource, ocrVerified: false },
      ipAddress: ip,
    });
    return res.status(200).json({ document: updated, ocrSource, ocrVerified: false });
  }

  // POST /api/hc/records/consultations/summarize (Non-diagnostic summary for doctor review)
  if (subPath === '/records/consultations/summarize' && req.method === 'POST') {
    if (authUser.role !== 'doctor') {
      return res.status(403).json({ error: 'Only doctors may generate consultation summaries for review' });
    }
    const { patientId } = req.body || {};
    if (!patientId) return res.status(400).json({ error: 'patientId is required' });
    const consults = await sql`
      SELECT visit_date, chief_complaint, diagnosis, advice, vitals_json
      FROM consultation_records
      WHERE clinic_id = ${clinicId} AND patient_id = ${patientId} AND doctor_id = ${authUser.doctorId}
      ORDER BY visit_date DESC, created_at DESC LIMIT 3
    `;
    const summaryLines = consults.map(
      (c) => `• ${c.visit_date}: ${c.chief_complaint || 'Visit'}${c.diagnosis ? ` (Dx: ${c.diagnosis})` : ''}${c.advice ? ` — Advice: ${c.advice}` : ''}`
    );
    return res.status(200).json({
      requiresDoctorReview: true,
      disclaimer: 'Draft administrative summary compiled from recorded notes. Must be reviewed by the treating doctor.',
      summaryText: summaryLines.length > 0 ? summaryLines.join('\n') : 'No prior consultation records by you for this patient.',
    });
  }

  // PATCH /api/hc/records/documents/verify-ocr
  if (subPath === '/records/documents/verify-ocr' && req.method === 'PATCH') {
    if (authUser.role !== 'doctor') {
      return res.status(403).json({ error: 'Only doctors can verify OCR extracted clinical text' });
    }
    const { documentId, verifiedText } = req.body || {};
    if (!documentId) return res.status(400).json({ error: 'documentId is required' });
    const [updated] = await sql`
      UPDATE patient_documents
      SET ocr_text = COALESCE(${verifiedText || null}, ocr_text), ocr_verified = TRUE, updated_at = NOW()
      WHERE id = ${documentId} AND clinic_id = ${clinicId}
      RETURNING *
    `;
    return res.status(200).json({ document: updated });
  }

  // GET /api/hc/patients/export?patientId=... (DPDP Act 2023 data export)
  if (subPath === '/patients/export' && req.method === 'GET') {
    const patientId = req.query?.patientId;
    if (!patientId) return res.status(400).json({ error: 'patientId is required' });
    if (!hasPermission(authUser, 'view_medical_history') && authUser.role !== 'clinic_admin') {
      return res.status(403).json({ error: 'Permission denied' });
    }
    const [patient] = await sql`SELECT * FROM patients WHERE id = ${patientId} AND clinic_id = ${clinicId} LIMIT 1`;
    if (!patient) return res.status(404).json({ error: 'Patient not found' });
    const appointments = await sql`SELECT * FROM appointments WHERE patient_id = ${patientId} AND clinic_id = ${clinicId}`;
    const consents = await sql`SELECT * FROM patient_consents WHERE patient_id = ${patientId} AND clinic_id = ${clinicId}`;
    const documents = await sql`SELECT id, category, title, document_date, file_name, created_at FROM patient_documents WHERE patient_id = ${patientId} AND clinic_id = ${clinicId}`;

    await writeAuditLog(sql, {
      clinicId,
      userId: authUser.userId,
      actorRole: authUser.role,
      action: 'EXPORT_PATIENT_DATA_DPDP',
      entityType: 'patient',
      entityId: patientId,
      patientId,
      ipAddress: ip,
    });
    return res.status(200).json({ exportedAt: new Date().toISOString(), patient, appointments, consents, documents });
  }

  return null;
}
