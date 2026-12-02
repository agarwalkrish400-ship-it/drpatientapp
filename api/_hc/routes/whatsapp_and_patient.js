import crypto from 'crypto';
import { getHcDb } from '../db.js';
import {
  getHcAuthUser,
  signHcToken,
  verifyHcToken,
  generateNumericOtp,
  hashOtp,
  verifyAndConsumeOtp,
  enforceOtpResendCooldown,
  checkRateLimit,
  getClientIp,
  writeAuditLog,
} from '../auth.js';
import { isProductionEnv } from '../env.js';
import { resolveClinicId } from './clinic_admin.js';
import { handleIncomingWhatsAppMessage } from '../whatsapp.js';
import { createBookingAndToken } from './queue.js';
import { recalculateDoctorQueue } from '../waitEngine.js';
import { sendSmsOtp } from '../sms.js';

export default async function whatsappAndPatientRoutes(req, res, subPath) {
  const { sql } = await getHcDb();
  const ip = getClientIp(req);

  // ── 1. OFFICIAL WHATSAPP CLOUD API WEBHOOK ─────────────────────────────
  if (subPath === '/whatsapp/webhook' && req.method === 'GET') {
    const mode = req.query?.['hub.mode'];
    const token = req.query?.['hub.verify_token'];
    const challenge = req.query?.['hub.challenge'];
    const expected = process.env.WHATSAPP_VERIFY_TOKEN || 'clinicos-wa-verify';
    if (mode === 'subscribe' && token === expected) {
      return res.status(200).send(challenge || 'ok');
    }
    return res.status(403).json({ error: 'Webhook verification failed' });
  }

  if (subPath === '/whatsapp/webhook' && req.method === 'POST') {
    const appSecret = process.env.WHATSAPP_APP_SECRET;
    if (appSecret) {
      const sigHeader = req.headers?.['x-hub-signature-256'];
      if (!sigHeader) {
        return res.status(403).json({ error: 'Missing Meta webhook signature' });
      }
      const raw = req.rawBody || (typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {}));
      const expectedSig = 'sha256=' + crypto.createHmac('sha256', appSecret).update(raw).digest('hex');
      const a = Buffer.from(expectedSig);
      const b = Buffer.from(String(sigHeader));
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        return res.status(403).json({ error: 'Invalid Meta webhook signature' });
      }
    }

    // Parse Meta Cloud API webhook envelope
    const entry = req.body?.entry?.[0]?.changes?.[0]?.value;
    if (entry?.messages?.[0]) {
      const msg = entry.messages[0];
      const msgId = msg.id;
      if (msgId) {
        const dup = await sql`
          INSERT INTO whatsapp_webhook_events (message_id)
          VALUES (${String(msgId)})
          ON CONFLICT (message_id) DO NOTHING
          RETURNING message_id
        `;
        if (dup.length === 0) {
          return res.status(200).json({ ok: true, duplicateIgnored: true, messageId: msgId });
        }
      }
      const toNumber = entry.metadata?.display_phone_number || '';
      const fromPhone = msg.from;
      const messageText = msg.text?.body || msg.interactive?.list_reply?.title || '';
      const patientName = entry.contacts?.[0]?.profile?.name || '';
      const result = await handleIncomingWhatsAppMessage(sql, {
        toNumber,
        fromPhone,
        messageText,
        patientName,
      });
      return res.status(200).json(result);
    }
    return res.status(200).json({ ok: true, ignored: true });
  }

  // Interactive simulator for local/demo WhatsApp flows (disabled in production unless explicitly enabled)
  if (subPath === '/whatsapp/simulate' && req.method === 'POST') {
    if (isProductionEnv() && process.env.ALLOW_WHATSAPP_SIMULATOR !== 'true') {
      return res.status(403).json({ error: 'WhatsApp simulator is disabled in production' });
    }
    const { toNumber, bookingSlug, fromPhone, messageText, patientName } = req.body || {};
    if ((!toNumber && !bookingSlug) || !fromPhone || !messageText) {
      return res.status(400).json({ error: 'toNumber/bookingSlug, fromPhone, and messageText are required' });
    }
    const result = await handleIncomingWhatsAppMessage(sql, {
      toNumber,
      bookingSlug,
      fromPhone,
      messageText,
      patientName,
    });
    return res.status(200).json(result);
  }

  if (subPath === '/whatsapp/messages' && req.method === 'GET') {
    const authUser = getHcAuthUser(req);
    if (!authUser) return res.status(401).json({ error: 'Unauthorised' });
    const clinicId = resolveClinicId(req, authUser);
    if (!clinicId) return res.status(403).json({ error: 'Forbidden' });
    const rows = await sql`
      SELECT * FROM notifications
      WHERE clinic_id = ${clinicId} AND channel = 'whatsapp'
      ORDER BY created_at DESC LIMIT 60
    `;
    return res.status(200).json({ messages: rows });
  }

  // ── 2. PUBLIC DOCTOR BOOKING LINK (/book/:slug) ────────────────────────
  if (subPath === '/patient-portal/book' && req.method === 'POST') {
    const rl = checkRateLimit(`pub-book:${ip}`, 20, 60_000);
    if (!rl.allowed) return res.status(429).json({ error: 'Rate limit exceeded' });

    const {
      clinicId,
      doctorId,
      patientName,
      patientPhone,
      appointmentDate,
      slotStart,
      symptoms = [],
      symptomNotes = '',
      preferredLanguage = 'en',
    } = req.body || {};
    if (!clinicId || !doctorId || !patientName || !patientPhone) {
      return res.status(400).json({ error: 'clinicId, doctorId, patientName, and patientPhone are required' });
    }
    const created = await createBookingAndToken(sql, {
      clinicId,
      doctorId,
      patientName,
      patientPhone,
      preferredLanguage,
      appointmentDate,
      slotStart,
      visitType: 'scheduled',
      bookingSource: 'web',
      symptoms,
      symptomNotes,
    });
    return res.status(201).json(created);
  }

  // ── 3. PATIENT OTP VERIFICATION & LIVE QUEUE PORTAL ────────────────────
  if (subPath === '/patient-portal/request-otp' && req.method === 'POST') {
    const rl = checkRateLimit(`otp:${ip}`, 15, 60_000);
    if (!rl.allowed) return res.status(429).json({ error: 'Too many OTP requests' });

    const { bookingRef, phone } = req.body || {};
    if (!bookingRef && !phone) {
      return res.status(400).json({ error: 'Booking reference or phone number is required' });
    }

    let appt = null;
    if (bookingRef) {
      const rows = await sql`
        SELECT a.id, a.patient_id, p.phone, p.full_name, a.clinic_id
        FROM appointments a
        JOIN patients p ON p.id = a.patient_id
        WHERE UPPER(a.booking_ref) = UPPER(${bookingRef.trim()})
        LIMIT 1
      `;
      appt = rows[0] || null;
    } else if (phone) {
      const cleanLast10 = String(phone).replace(/\D/g, '').slice(-10);
      const rows = await sql`
        SELECT a.id, a.patient_id, p.phone, p.full_name, a.clinic_id
        FROM appointments a
        JOIN patients p ON p.id = a.patient_id
        WHERE RIGHT(REGEXP_REPLACE(p.phone, '\\D', '', 'g'), 10) = ${cleanLast10}
        ORDER BY a.created_at DESC LIMIT 1
      `;
      appt = rows[0] || null;
    }

    if (!appt) return res.status(404).json({ error: 'Booking not found' });

    const cooldownSec = Number(process.env.HC_OTP_COOLDOWN_SEC ?? 30);
    if (cooldownSec > 0) {
      const cd = await enforceOtpResendCooldown(sql, {
        subjectType: 'patient_queue',
        subjectId: appt.patient_id,
        cooldownSeconds: cooldownSec,
      });
      if (!cd.allowed) {
        return res.status(429).json({ error: `Please wait ${cd.retryAfterSeconds}s before requesting another OTP.` });
      }
    }

    const otp = generateNumericOtp(6);
    const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
    await sql`
      INSERT INTO otp_verifications (subject_type, subject_id, phone, otp_hash, demo_otp_preview, expires_at)
      VALUES ('patient_queue', ${appt.patient_id}, ${appt.phone}, ${hashOtp(otp)}, ${isProductionEnv() ? null : otp}, ${expiresAt})
    `;
    const smsRes = await sendSmsOtp(sql, {
      clinicId: appt.clinic_id,
      patientId: appt.patient_id,
      phone: appt.phone,
      otp,
      purpose: 'live_queue',
    });

    return res.status(200).json({
      ok: true,
      maskedPhone: appt.phone.replace(/.(?=.{4})/g, '*'),
      smsStatus: smsRes.status,
      message: 'OTP sent to registered mobile number.',
      demoOtpPreview: !isProductionEnv() ? otp : undefined,
    });
  }

  if (subPath === '/patient-portal/verify-otp' && req.method === 'POST') {
    const rl = checkRateLimit(`otp-verify:${ip}`, 20, 60_000);
    if (!rl.allowed) return res.status(429).json({ error: 'Too many OTP verification attempts' });

    const { bookingRef, phone, otp } = req.body || {};
    if ((!bookingRef && !phone) || !otp) {
      return res.status(400).json({ error: 'Booking reference/phone and OTP are required' });
    }

    let patientId = null;
    if (bookingRef) {
      const rows = await sql`SELECT patient_id FROM appointments WHERE UPPER(booking_ref) = UPPER(${bookingRef.trim()}) LIMIT 1`;
      patientId = rows[0]?.patient_id || null;
    } else {
      const cleanLast10 = String(phone).replace(/\D/g, '').slice(-10);
      const rows = await sql`
        SELECT id FROM patients WHERE RIGHT(REGEXP_REPLACE(phone, '\\D', '', 'g'), 10) = ${cleanLast10} LIMIT 1
      `;
      patientId = rows[0]?.id || null;
    }
    if (!patientId) return res.status(404).json({ error: 'Patient booking not found' });

    const check = await verifyAndConsumeOtp(sql, {
      subjectType: 'patient_queue',
      subjectId: patientId,
      otp,
      maxAttempts: 5,
    });
    if (!check.ok) {
      return res.status(check.status).json({ error: check.error });
    }

    const patientToken = signHcToken({
      scope: 'patient_portal',
      patientId,
      role: 'patient',
    });
    return res.status(200).json({ patientToken, patientId });
  }

  if (subPath === '/patient-portal/live' && req.method === 'GET') {
    const auth = req.headers?.authorization || '';
    const payload = auth.startsWith('Bearer ') ? verifyHcToken(auth.slice(7)) : null;
    if (!payload || payload.scope !== 'patient_portal') {
      return res.status(401).json({ error: 'OTP verification required to view live queue details' });
    }

    const bookings = await sql`
      SELECT a.id AS appointment_id, a.booking_ref, a.appointment_date, a.slot_start, a.status AS appointment_status,
             a.clinic_id, a.doctor_id,
             d.full_name AS doctor_name, d.speciality, d.qualifications,
             c.name AS clinic_name, c.address AS clinic_address, c.city AS clinic_city, c.phone AS clinic_phone,
             p.full_name AS patient_name, p.preferred_language,
             qt.id AS token_id, qt.token_number, qt.queue_position, qt.status AS queue_status,
             qt.estimated_wait_min, qt.estimated_wait_max, qt.estimate_stale, qt.updated_at AS last_updated
      FROM appointments a
      JOIN doctors d ON d.id = a.doctor_id
      JOIN clinics c ON c.id = a.clinic_id
      JOIN patients p ON p.id = a.patient_id
      LEFT JOIN queue_tokens qt ON qt.appointment_id = a.id
      WHERE a.patient_id = ${payload.patientId}
      ORDER BY a.created_at DESC
      LIMIT 10
    `;
    return res.status(200).json({ bookings });
  }

  if (subPath === '/patient-portal/action' && req.method === 'POST') {
    const auth = req.headers?.authorization || '';
    const payload = auth.startsWith('Bearer ') ? verifyHcToken(auth.slice(7)) : null;
    if (!payload || payload.scope !== 'patient_portal') {
      return res.status(401).json({ error: 'OTP verification required' });
    }
    const { appointmentId, action, newDate, newSlot, reason } = req.body || {};
    const [appt] = await sql`
      SELECT * FROM appointments WHERE id = ${appointmentId} AND patient_id = ${payload.patientId} LIMIT 1
    `;
    if (!appt) return res.status(404).json({ error: 'Booking not found for this verified patient' });

    if (action === 'cancel') {
      await sql`
        UPDATE appointments SET status = 'cancelled', cancelled_at = NOW(), cancellation_reason = ${reason || 'Cancelled by patient'}, updated_at = NOW()
        WHERE id = ${appt.id}
      `;
      const [tok] = await sql`
        UPDATE queue_tokens SET status = 'cancelled', updated_at = NOW()
        WHERE appointment_id = ${appt.id} RETURNING session_id
      `;
      if (tok) {
        await recalculateDoctorQueue(sql, { clinicId: appt.clinic_id, doctorId: appt.doctor_id, sessionId: tok.session_id });
      }
      await writeAuditLog(sql, {
        clinicId: appt.clinic_id,
        actorRole: 'patient',
        action: 'PATIENT_CANCEL_BOOKING',
        entityType: 'appointment',
        entityId: appt.id,
        patientId: payload.patientId,
        appointmentId: appt.id,
        ipAddress: ip,
      });
      return res.status(200).json({ ok: true, status: 'cancelled' });
    }

    if (action === 'reschedule' && newDate) {
      await sql`
        UPDATE appointments
        SET appointment_date = ${newDate}, slot_start = COALESCE(${newSlot || null}, slot_start), updated_at = NOW()
        WHERE id = ${appt.id}
      `;
      await writeAuditLog(sql, {
        clinicId: appt.clinic_id,
        actorRole: 'patient',
        action: 'PATIENT_RESCHEDULE_BOOKING',
        entityType: 'appointment',
        entityId: appt.id,
        patientId: payload.patientId,
        appointmentId: appt.id,
        updatedValue: { newDate, newSlot },
        ipAddress: ip,
      });
      return res.status(200).json({ ok: true, newDate, newSlot });
    }

    return res.status(400).json({ error: 'Invalid action' });
  }

  return null;
}
