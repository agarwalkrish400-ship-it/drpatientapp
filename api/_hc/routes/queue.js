import { getHcDb, withHcTransaction } from '../db.js';
import { getHcAuthUser, verifyHcToken, hasPermission, getClientIp, writeAuditLog } from '../auth.js';
import { resolveClinicId } from './clinic_admin.js';
import { recalculateDoctorQueue } from '../waitEngine.js';
import { emitClinicEvent, subscribeClinicEvents } from '../events.js';

export async function getAvailableSlots(sql, { clinicId, doctorId, date }) {
  const dow = new Date(`${date}T00:00:00`).getDay();
  const scheds = await sql`
    SELECT * FROM doctor_schedules
    WHERE clinic_id = ${clinicId} AND doctor_id = ${doctorId}
      AND (schedule_date = ${date} OR (schedule_date IS NULL AND day_of_week = ${dow}))
    ORDER BY start_time ASC
  `;
  const existing = await sql`
    SELECT slot_start FROM appointments
    WHERE clinic_id = ${clinicId} AND doctor_id = ${doctorId}
      AND appointment_date = ${date} AND status NOT IN ('cancelled', 'no_show')
  `;
  const taken = new Set(existing.map((e) => e.slot_start));

  const scheduleList =
    scheds.length > 0
      ? scheds
      : [{ start_time: '09:30', end_time: '13:30', slot_duration_minutes: 15, is_leave: false }];

  const slots = [];
  for (const s of scheduleList) {
    if (s.is_leave) continue;
    const [sh, sm] = String(s.start_time || '09:30').split(':').map(Number);
    const [eh, em] = String(s.end_time || '13:30').split(':').map(Number);
    const dur = Math.max(5, Number(s.slot_duration_minutes || 15));
    let cur = sh * 60 + sm;
    const end = eh * 60 + em;
    while (cur + dur <= end) {
      const hh = String(Math.floor(cur / 60)).padStart(2, '0');
      const mm = String(cur % 60).padStart(2, '0');
      const timeStr = `${hh}:${mm}`;
      const inBreak = s.break_start && s.break_end && timeStr >= s.break_start && timeStr < s.break_end;
      if (!inBreak) {
        slots.push({ time: timeStr, available: !taken.has(timeStr) });
      }
      cur += dur;
    }
  }
  return slots;
}

/**
 * Concurrency-safe atomic booking + queue token creation.
 * Uses serialized PostgreSQL transaction + atomic UPDATE queue_sessions SET next_token_seq = next_token_seq + 1 RETURNING ...
 * combined with partial UNIQUE index uniq_active_token_per_session.
 */
export async function createBookingAndToken(
  _sqlIgnored,
  {
    clinicId,
    doctorId,
    patientId = null,
    patientName,
    patientPhone,
    patientAge = null,
    patientGender = null,
    preferredLanguage = 'en',
    appointmentDate,
    slotStart = null,
    visitType = 'scheduled',
    bookingSource = 'reception',
    patientType = null,
    symptoms = [],
    symptomNotes = '',
    notes = '',
    createdBy = null,
    sessionName = 'Default',
  }
) {
  const dateStr = appointmentDate || new Date().toISOString().slice(0, 10);

  const result = await withHcTransaction(async (tx) => {
    // 1. Resolve doctor & membership
    const [doc] = await tx`
      SELECT d.*, dcm.branch_id, dcm.consultation_fee, dcm.token_prefix
      FROM doctors d
      JOIN doctor_clinic_memberships dcm ON dcm.doctor_id = d.id
      WHERE d.id = ${doctorId} AND dcm.clinic_id = ${clinicId} AND d.deleted_at IS NULL
      LIMIT 1
    `;
    if (!doc) throw new Error('Doctor not affiliated with this clinic');

    // 2. Find or register patient (returning patient recognition by phone within clinic)
    let patient = null;
    let resolvedPatientType = patientType;
    if (patientId) {
      const rows = await tx`SELECT * FROM patients WHERE id = ${patientId} AND clinic_id = ${clinicId} AND deleted_at IS NULL LIMIT 1`;
      patient = rows[0] || null;
      if (patient && !resolvedPatientType) resolvedPatientType = 'returning';
    }
    if (!patient && patientPhone) {
      const cleanLast10 = String(patientPhone).replace(/\D/g, '').slice(-10);
      const rows = await tx`
        SELECT * FROM patients
        WHERE clinic_id = ${clinicId}
          AND RIGHT(REGEXP_REPLACE(phone, '\\D', '', 'g'), 10) = ${cleanLast10}
          AND deleted_at IS NULL
        LIMIT 1
      `;
      if (rows[0]) {
        patient = rows[0];
        if (!resolvedPatientType) resolvedPatientType = 'returning';
      }
    }
    if (!patient) {
      if (!patientName || !patientPhone) {
        throw new Error('Patient name and phone number are required');
      }
      const pCode = `PAT-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
      const [createdPt] = await tx`
        INSERT INTO patients (
          patient_code, clinic_id, full_name, age, gender, phone, preferred_language, created_by
        ) VALUES (
          ${pCode}, ${clinicId}, ${patientName.trim()}, ${patientAge ? Number(patientAge) : null},
          ${patientGender || null}, ${patientPhone.trim()}, ${preferredLanguage || 'en'}, ${createdBy}
        )
        RETURNING *
      `;
      patient = createdPt;
      if (!resolvedPatientType) resolvedPatientType = 'new';
    }

    // 3. Ensure queue_session row exists, then atomically increment next_token_seq
    const prefix = doc.token_prefix || 'A';
    await tx`
      INSERT INTO queue_sessions (
        clinic_id, branch_id, doctor_id, session_date, session_name, token_prefix, avg_consult_seconds
      ) VALUES (
        ${clinicId}, ${doc.branch_id || null}, ${doctorId}, ${dateStr}, ${sessionName}, ${prefix},
        ${Number(doc.avg_consultation_minutes || 12) * 60}
      )
      ON CONFLICT (clinic_id, doctor_id, session_date, session_name) DO NOTHING
    `;

    const [seqRow] = await tx`
      UPDATE queue_sessions
      SET next_token_seq = next_token_seq + 1, updated_at = NOW()
      WHERE clinic_id = ${clinicId} AND doctor_id = ${doctorId}
        AND session_date = ${dateStr} AND session_name = ${sessionName}
      RETURNING *
    `;

    const tokenSeq = Number(seqRow.next_token_seq);
    const tokenNumber = `${seqRow.token_prefix || prefix}${String(tokenSeq).padStart(3, '0')}`;
    const bookingRef = `BK-${tokenNumber}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

    const initialStatus = visitType === 'walk_in' ? 'waiting' : 'booked';
    const [appointment] = await tx`
      INSERT INTO appointments (
        booking_ref, clinic_id, branch_id, doctor_id, patient_id, appointment_date,
        slot_start, visit_type, booking_source, patient_type, symptoms_json,
        symptom_notes, status, consultation_fee, notes, created_by
      ) VALUES (
        ${bookingRef}, ${clinicId}, ${doc.branch_id || null}, ${doctorId}, ${patient.id}, ${dateStr},
        ${slotStart || new Date().toTimeString().slice(0, 5)}, ${visitType}, ${bookingSource},
        ${resolvedPatientType}, ${JSON.stringify(symptoms || [])}::jsonb,
        ${symptomNotes || null}, ${initialStatus}, ${Number(doc.consultation_fee || doc.default_consultation_fee || 700)},
        ${notes || null}, ${createdBy}
      )
      RETURNING *
    `;

    const [token] = await tx`
      INSERT INTO queue_tokens (
        clinic_id, session_id, doctor_id, appointment_id, patient_id, token_number,
        token_seq, queue_position, status, check_in_at
      ) VALUES (
        ${clinicId}, ${seqRow.id}, ${doctorId}, ${appointment.id}, ${patient.id}, ${tokenNumber},
        ${tokenSeq}, ${tokenSeq}, ${initialStatus === 'booked' ? 'waiting' : initialStatus},
        ${visitType === 'walk_in' ? new Date().toISOString() : null}
      )
      RETURNING *
    `;

    // Notify Doctor & Receptionists in-app
    await tx`
      INSERT INTO notifications (clinic_id, user_id, patient_id, channel, title, message, payload_json)
      VALUES (
        ${clinicId}, ${doc.user_id}, ${patient.id}, 'in_app',
        ${`New Booking ${tokenNumber}`},
        ${`${patient.full_name} (${resolvedPatientType}) booked via ${bookingSource} — Token ${tokenNumber}`},
        ${JSON.stringify({ appointmentId: appointment.id, tokenNumber, bookingSource })}::jsonb
      )
    `;

    return { doc, patient, session: seqRow, appointment, token };
  });

  // Recalculate intelligent wait times across the session
  const { sql } = await getHcDb();
  const queueSummary = await recalculateDoctorQueue(sql, {
    clinicId,
    doctorId,
    sessionId: result.session.id,
  });

  const [freshToken] = await sql`SELECT * FROM queue_tokens WHERE id = ${result.token.id} LIMIT 1`;

  await writeAuditLog(sql, {
    clinicId,
    userId: createdBy,
    actorRole: bookingSource,
    action: visitType === 'walk_in' ? 'REGISTER_WALK_IN' : 'CREATE_BOOKING',
    entityType: 'appointment',
    entityId: result.appointment.id,
    patientId: result.patient.id,
    appointmentId: result.appointment.id,
    updatedValue: {
      bookingRef: result.appointment.booking_ref,
      tokenNumber: freshToken.token_number,
      bookingSource,
    },
  });

  emitClinicEvent(clinicId, 'queue_updated', {
    doctorId,
    tokenNumber: freshToken.token_number,
    action: visitType === 'walk_in' ? 'walk_in' : 'booking',
  });

  return {
    doctor: result.doc,
    patient: result.patient,
    appointment: result.appointment,
    token: freshToken,
    queueSummary,
  };
}

export default async function queueRoutes(req, res, subPath) {
  const { sql } = await getHcDb();
  const ip = getClientIp(req);

  // Public slot check for /book/:slug
  if (subPath === '/queue/slots' && req.method === 'GET') {
    const { clinicId, doctorId, date } = req.query || {};
    if (!clinicId || !doctorId) return res.status(400).json({ error: 'clinicId and doctorId required' });
    const targetDate = date || new Date().toISOString().slice(0, 10);
    const slots = await getAvailableSlots(sql, { clinicId, doctorId, date: targetDate });
    return res.status(200).json({ date: targetDate, slots });
  }

  if (!subPath.startsWith('/queue')) return null;

  // Real-time Server-Sent Events (SSE) stream for live queue synchronization
  if (subPath === '/queue/stream' && req.method === 'GET') {
    const queryToken = req.query?.token || '';
    const streamUser = getHcAuthUser(req) || (queryToken ? verifyHcToken(queryToken) : null);
    if (!streamUser) return res.status(401).json({ error: 'Unauthorised' });

    const streamClinicId =
      streamUser.role === 'super_admin'
        ? req.query?.clinicId
        : req.query?.clinicId && streamUser.clinicIds?.includes(req.query.clinicId)
        ? req.query.clinicId
        : streamUser.primaryClinicId || streamUser.clinicIds?.[0];

    if (!streamClinicId) return res.status(403).json({ error: 'Clinic access denied' });

    if (typeof res.write !== 'function') {
      return res.status(200).json({ ok: true, mode: 'sse_ready', clinicId: streamClinicId });
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.status(200);
    res.write(`data: ${JSON.stringify({ event: 'connected', clinicId: streamClinicId })}\n\n`);

    const unsub = subscribeClinicEvents(streamClinicId, (evt) => {
      try {
        res.write(`data: ${JSON.stringify(evt)}\n\n`);
      } catch {}
    });
    const ping = setInterval(() => {
      try {
        res.write(`: heartbeat\n\n`);
      } catch {}
    }, 20000);

    req.on?.('close', () => {
      clearInterval(ping);
      unsub();
    });
    return true;
  }

  const authUser = getHcAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Unauthorised' });

  const clinicId = resolveClinicId(req, authUser);
  if (!clinicId) return res.status(403).json({ error: 'Clinic access denied' });

  // GET /api/hc/queue/overview
  if (subPath === '/queue/overview' && req.method === 'GET') {
    if (!hasPermission(authUser, 'view_appointments')) {
      return res.status(403).json({ error: 'Permission denied' });
    }
    const date = req.query?.date || new Date().toISOString().slice(0, 10);
    let doctorId = req.query?.doctorId || null;
    if (authUser.role === 'doctor' && authUser.doctorId && req.query?.scope !== 'clinic') {
      doctorId = authUser.doctorId;
    }

    const doctors = await sql`
      SELECT d.id, d.full_name, d.speciality, d.slug, d.avg_consultation_minutes, dcm.token_prefix, dcm.consultation_fee
      FROM doctors d
      JOIN doctor_clinic_memberships dcm ON dcm.doctor_id = d.id
      WHERE dcm.clinic_id = ${clinicId} AND d.deleted_at IS NULL
      ORDER BY d.full_name ASC
    `;

    const sessions = await sql`
      SELECT * FROM queue_sessions
      WHERE clinic_id = ${clinicId} AND session_date = ${date}
    `;

    const tokens = await sql`
      SELECT qt.*, p.full_name AS patient_name, p.patient_code, p.phone AS patient_phone, p.age, p.gender,
             a.booking_ref, a.appointment_date, a.slot_start, a.visit_type, a.booking_source, a.patient_type,
             a.symptoms_json, a.symptom_notes, a.consultation_fee,
             d.full_name AS doctor_name, d.speciality
      FROM queue_tokens qt
      JOIN patients p ON p.id = qt.patient_id
      JOIN doctors d ON d.id = qt.doctor_id
      LEFT JOIN appointments a ON a.id = qt.appointment_id
      WHERE qt.clinic_id = ${clinicId}
        AND (a.appointment_date = ${date} OR qt.session_id IN (SELECT id FROM queue_sessions WHERE clinic_id = ${clinicId} AND session_date = ${date}))
      ORDER BY qt.doctor_id,
        CASE WHEN qt.status = 'in_consultation' THEN 0
             WHEN qt.status IN ('arrived', 'waiting', 'booked') THEN 1
             ELSE 2 END,
        qt.queue_position ASC, qt.token_seq ASC
    `;

    const filteredTokens = doctorId ? tokens.filter((t) => t.doctor_id === doctorId) : tokens;
    const statusFilter = req.query?.status;
    const patientTypeFilter = req.query?.patientType;
    const finalTokens = filteredTokens.filter((t) => {
      if (statusFilter && statusFilter !== 'all' && t.status !== statusFilter) return false;
      if (patientTypeFilter && patientTypeFilter !== 'all' && t.patient_type !== patientTypeFilter) return false;
      return true;
    });

    const doctorCards = doctors.map((doc) => {
      const docTokens = tokens.filter((t) => t.doctor_id === doc.id);
      const sess = sessions.find((s) => s.doctor_id === doc.id);
      const waiting = docTokens.filter((t) => ['booked', 'arrived', 'waiting'].includes(t.status));
      const consulting = docTokens.filter((t) => t.status === 'in_consultation');
      const completed = docTokens.filter((t) => t.status === 'completed');
      const nextTok = waiting[0];
      return {
        ...doc,
        sessionId: sess?.id || null,
        sessionStatus: sess?.status || 'active',
        pausedReason: sess?.paused_reason || null,
        waitingCount: waiting.length,
        consultingCount: consulting.length,
        completedCount: completed.length,
        walkInCount: docTokens.filter((t) => t.visit_type === 'walk_in').length,
        cancelledCount: docTokens.filter((t) => t.status === 'cancelled').length,
        noShowCount: docTokens.filter((t) => t.status === 'no_show').length,
        currentToken: consulting[0]?.token_number || null,
        estimatedNextWaitMin: nextTok ? nextTok.estimated_wait_min : 0,
        estimatedNextWaitMax: nextTok ? nextTok.estimated_wait_max : Number(doc.avg_consultation_minutes || 12),
        isStale: waiting.some((t) => t.estimate_stale),
      };
    });

    const stats = {
      totalAppointments: tokens.length,
      waiting: tokens.filter((t) => ['booked', 'arrived', 'waiting'].includes(t.status)).length,
      inConsultation: tokens.filter((t) => t.status === 'in_consultation').length,
      completed: tokens.filter((t) => t.status === 'completed').length,
      walkIns: tokens.filter((t) => t.visit_type === 'walk_in').length,
      newRegistrations: tokens.filter((t) => t.patient_type === 'new').length,
      returningPatients: tokens.filter((t) => t.patient_type === 'returning').length,
      cancellations: tokens.filter((t) => t.status === 'cancelled').length,
      noShows: tokens.filter((t) => t.status === 'no_show').length,
    };

    return res.status(200).json({ date, stats, doctorCards, tokens: finalTokens });
  }

  // POST /api/hc/queue/book
  if (subPath === '/queue/book' && req.method === 'POST') {
    const isWalkIn = req.body?.visitType === 'walk_in';
    const requiredPerm = isWalkIn ? 'add_walkins' : 'register_patients';
    if (!hasPermission(authUser, requiredPerm)) {
      return res.status(403).json({ error: `Permission denied: ${requiredPerm}` });
    }
    const {
      doctorId,
      patientId,
      patientName,
      patientPhone,
      patientAge,
      patientGender,
      preferredLanguage,
      appointmentDate,
      slotStart,
      visitType = 'scheduled',
      bookingSource = 'reception',
      patientType,
      symptoms = [],
      symptomNotes = '',
      notes = '',
    } = req.body || {};

    if (!doctorId) return res.status(400).json({ error: 'doctorId is required' });
    const created = await createBookingAndToken(sql, {
      clinicId,
      doctorId,
      patientId,
      patientName,
      patientPhone,
      patientAge,
      patientGender,
      preferredLanguage,
      appointmentDate,
      slotStart,
      visitType,
      bookingSource,
      patientType,
      symptoms,
      symptomNotes,
      notes,
      createdBy: authUser.userId,
    });
    return res.status(201).json(created);
  }

  // PATCH /api/hc/queue/status
  if (subPath === '/queue/status' && req.method === 'PATCH') {
    if (!hasPermission(authUser, 'update_queue')) {
      return res.status(403).json({ error: 'Permission denied: update_queue' });
    }
    const { tokenId, status, reason } = req.body || {};
    const allowed = ['booked', 'arrived', 'waiting', 'in_consultation', 'completed', 'cancelled', 'no_show'];
    if (!tokenId || !allowed.includes(status)) {
      return res.status(400).json({ error: 'Valid tokenId and status are required' });
    }

    const [prev] = await sql`
      SELECT * FROM queue_tokens WHERE id = ${tokenId} AND clinic_id = ${clinicId} LIMIT 1
    `;
    if (!prev) return res.status(404).json({ error: 'Queue token not found' });

    const nowIso = new Date().toISOString();
    const consultStartedAt = status === 'in_consultation' ? prev.consult_started_at || nowIso : prev.consult_started_at;
    const consultEndedAt = status === 'completed' ? nowIso : prev.consult_ended_at;
    const checkInAt = status === 'arrived' && !prev.check_in_at ? nowIso : prev.check_in_at;

    // If moving to in_consultation, complete any other currently in_consultation token in same session? Or keep explicit — let's warn only if needed; here we allow smooth status transition.
    const [updated] = await sql`
      UPDATE queue_tokens
      SET status = ${status},
          check_in_at = ${checkInAt},
          consult_started_at = ${consultStartedAt},
          consult_ended_at = ${consultEndedAt},
          updated_at = NOW()
      WHERE id = ${tokenId} AND clinic_id = ${clinicId}
      RETURNING *
    `;

    if (prev.appointment_id) {
      await sql`
        UPDATE appointments
        SET status = ${status},
            cancelled_at = ${status === 'cancelled' ? nowIso : null},
            cancellation_reason = ${status === 'cancelled' ? reason || 'Cancelled by clinic staff' : null},
            updated_at = NOW()
        WHERE id = ${prev.appointment_id}
      `;
    }

    if (status === 'in_consultation') {
      await sql`UPDATE queue_sessions SET current_consult_started_at = ${consultStartedAt}, updated_at = NOW() WHERE id = ${prev.session_id}`;
    } else {
      await sql`UPDATE queue_sessions SET updated_at = NOW() WHERE id = ${prev.session_id}`;
    }

    const queueSummary = await recalculateDoctorQueue(sql, {
      clinicId,
      doctorId: prev.doctor_id,
      sessionId: prev.session_id,
    });

    await writeAuditLog(sql, {
      clinicId,
      userId: authUser.userId,
      actorRole: authUser.role,
      action: 'UPDATE_QUEUE_STATUS',
      entityType: 'queue_token',
      entityId: tokenId,
      patientId: prev.patient_id,
      appointmentId: prev.appointment_id,
      previousValue: { status: prev.status, tokenNumber: prev.token_number },
      updatedValue: { status, reason: reason || null },
      ipAddress: ip,
    });

    emitClinicEvent(clinicId, 'queue_updated', { doctorId: prev.doctor_id, tokenId, status });
    return res.status(200).json({ token: updated, queueSummary });
  }

  // PATCH /api/hc/queue/reorder
  if (subPath === '/queue/reorder' && req.method === 'PATCH') {
    if (!hasPermission(authUser, 'update_queue')) {
      return res.status(403).json({ error: 'Permission denied' });
    }
    const { tokenId, newPosition, priorityLevel, reason } = req.body || {};
    if (!tokenId) return res.status(400).json({ error: 'tokenId is required' });

    const [prev] = await sql`SELECT * FROM queue_tokens WHERE id = ${tokenId} AND clinic_id = ${clinicId} LIMIT 1`;
    if (!prev) return res.status(404).json({ error: 'Token not found' });

    await sql`
      UPDATE queue_tokens
      SET queue_position = COALESCE(${newPosition !== undefined ? Number(newPosition) : null}, queue_position),
          priority_level = COALESCE(${priorityLevel || null}, priority_level),
          priority_authorised_by = ${priorityLevel === 'priority' ? authUser.userId : prev.priority_authorised_by},
          updated_at = NOW()
      WHERE id = ${tokenId}
    `;

    const queueSummary = await recalculateDoctorQueue(sql, {
      clinicId,
      doctorId: prev.doctor_id,
      sessionId: prev.session_id,
    });

    await writeAuditLog(sql, {
      clinicId,
      userId: authUser.userId,
      actorRole: authUser.role,
      action: 'MANUAL_QUEUE_REORDER',
      entityType: 'queue_token',
      entityId: tokenId,
      patientId: prev.patient_id,
      appointmentId: prev.appointment_id,
      previousValue: { queuePosition: prev.queue_position, priorityLevel: prev.priority_level },
      updatedValue: { newPosition, priorityLevel, reason: reason || 'Manual staff adjustment' },
      ipAddress: ip,
    });

    emitClinicEvent(clinicId, 'queue_updated', { doctorId: prev.doctor_id, tokenId, action: 'reorder' });
    return res.status(200).json({ ok: true, queueSummary });
  }

  // PATCH /api/hc/queue/session (pause/resume queue)
  if (subPath === '/queue/session' && req.method === 'PATCH') {
    if (!hasPermission(authUser, 'update_queue')) {
      return res.status(403).json({ error: 'Permission denied' });
    }
    const { sessionId, doctorId, date, status, pausedReason } = req.body || {};
    const targetDate = date || new Date().toISOString().slice(0, 10);
    let sess = null;
    if (sessionId) {
      [sess] = await sql`SELECT * FROM queue_sessions WHERE id = ${sessionId} AND clinic_id = ${clinicId} LIMIT 1`;
    } else if (doctorId) {
      await sql`
        INSERT INTO queue_sessions (clinic_id, doctor_id, session_date, session_name)
        VALUES (${clinicId}, ${doctorId}, ${targetDate}, 'Default')
        ON CONFLICT (clinic_id, doctor_id, session_date, session_name) DO NOTHING
      `;
      [sess] = await sql`
        SELECT * FROM queue_sessions WHERE clinic_id = ${clinicId} AND doctor_id = ${doctorId} AND session_date = ${targetDate} LIMIT 1
      `;
    }
    if (!sess) return res.status(404).json({ error: 'Queue session not found' });

    const [updated] = await sql`
      UPDATE queue_sessions
      SET status = ${status || 'active'}, paused_reason = ${pausedReason || null}, updated_at = NOW()
      WHERE id = ${sess.id}
      RETURNING *
    `;

    const queueSummary = await recalculateDoctorQueue(sql, {
      clinicId,
      doctorId: sess.doctor_id,
      sessionId: sess.id,
    });

    await writeAuditLog(sql, {
      clinicId,
      userId: authUser.userId,
      actorRole: authUser.role,
      action: status === 'paused' ? 'PAUSE_QUEUE' : 'RESUME_QUEUE',
      entityType: 'queue_session',
      entityId: sess.id,
      previousValue: { status: sess.status },
      updatedValue: { status: updated.status, pausedReason },
      ipAddress: ip,
    });

    emitClinicEvent(clinicId, 'queue_updated', { doctorId: sess.doctor_id, action: 'session_toggle', status: updated.status });
    return res.status(200).json({ session: updated, queueSummary });
  }

  // PATCH /api/hc/queue/reschedule
  if (subPath === '/queue/reschedule' && req.method === 'PATCH') {
    if (!hasPermission(authUser, 'update_queue')) {
      return res.status(403).json({ error: 'Permission denied' });
    }
    const { appointmentId, newDate, newSlot } = req.body || {};
    if (!appointmentId || !newDate) {
      return res.status(400).json({ error: 'appointmentId and newDate are required' });
    }
    const [prev] = await sql`SELECT * FROM appointments WHERE id = ${appointmentId} AND clinic_id = ${clinicId} LIMIT 1`;
    if (!prev) return res.status(404).json({ error: 'Appointment not found' });

    const [updated] = await sql`
      UPDATE appointments
      SET appointment_date = ${newDate}, slot_start = COALESCE(${newSlot || null}, slot_start), updated_at = NOW()
      WHERE id = ${appointmentId}
      RETURNING *
    `;
    await writeAuditLog(sql, {
      clinicId,
      userId: authUser.userId,
      actorRole: authUser.role,
      action: 'RESCHEDULE_APPOINTMENT',
      entityType: 'appointment',
      entityId: appointmentId,
      patientId: prev.patient_id,
      appointmentId,
      previousValue: { date: prev.appointment_date, slot: prev.slot_start },
      updatedValue: { date: updated.appointment_date, slot: updated.slot_start },
      ipAddress: ip,
    });
    return res.status(200).json({ appointment: updated });
  }

  return null;
}
