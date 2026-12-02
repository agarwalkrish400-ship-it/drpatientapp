/**
 * Intelligent Waiting-Time Estimation Engine
 * Dynamically recalculates estimated wait ranges based on:
 * - Number of patients ahead (respecting staff-authorised priority)
 * - Historical consultation duration for this doctor
 * - Elapsed duration of current active consultation (overrun propagation)
 * - Queue pause status & scheduled breaks
 * - Staleness detection when queue has not updated for >45 mins
 * - Throttled notifications when wait estimate shifts by >= 8 minutes
 */
export async function recalculateDoctorQueue(sql, { clinicId, doctorId, sessionId }) {
  const [session] = await sql`
    SELECT qs.*, d.avg_consultation_minutes, d.full_name AS doctor_name
    FROM queue_sessions qs
    JOIN doctors d ON d.id = qs.doctor_id
    WHERE qs.id = ${sessionId} AND qs.clinic_id = ${clinicId}
    LIMIT 1
  `;
  if (!session) return null;

  // 1. Historical consultation duration for this doctor (last 20 completed tokens)
  const histRows = await sql`
    SELECT EXTRACT(EPOCH FROM (consult_ended_at - consult_started_at)) / 60.0 AS mins
    FROM queue_tokens
    WHERE doctor_id = ${doctorId}
      AND clinic_id = ${clinicId}
      AND consult_started_at IS NOT NULL
      AND consult_ended_at IS NOT NULL
      AND consult_ended_at > consult_started_at
    ORDER BY consult_ended_at DESC
    LIMIT 20
  `;
  const validDurations = histRows
    .map((r) => Number(r.mins))
    .filter((m) => Number.isFinite(m) && m >= 3 && m <= 60);

  const defaultMins = Number(session.avg_consultation_minutes || 12);
  const historicalAvg =
    validDurations.length > 0
      ? validDurations.reduce((a, b) => a + b, 0) / validDurations.length
      : defaultMins;

  // Blend configured average with observed historical average
  const effectiveConsultMins = Math.round((defaultMins * 0.4 + historicalAvg * 0.6) * 10) / 10;

  // 2. Fetch all tokens in this session
  const tokens = await sql`
    SELECT qt.*, p.full_name AS patient_name, p.phone AS patient_phone, p.whatsapp_opt_in,
           a.booking_ref, a.patient_type, a.visit_type, a.slot_start, a.symptoms_json
    FROM queue_tokens qt
    JOIN patients p ON p.id = qt.patient_id
    LEFT JOIN appointments a ON a.id = qt.appointment_id
    WHERE qt.session_id = ${sessionId} AND qt.clinic_id = ${clinicId}
    ORDER BY
      CASE WHEN qt.status = 'in_consultation' THEN 0
           WHEN qt.status IN ('arrived', 'waiting', 'booked') THEN 1
           ELSE 2 END,
      CASE WHEN qt.priority_level = 'priority' THEN 0 ELSE 1 END,
      qt.queue_position ASC,
      qt.token_seq ASC
  `;

  // 3. Determine current active consultation overrun
  const activeToken = tokens.find((t) => t.status === 'in_consultation');
  let remainingCurrentMins = 0;
  if (activeToken && activeToken.consult_started_at) {
    const elapsedMins = (Date.now() - new Date(activeToken.consult_started_at).getTime()) / 60_000;
    if (elapsedMins >= effectiveConsultMins) {
      // Current consultation exceeded expected duration — add realistic overrun buffer
      const overrun = elapsedMins - effectiveConsultMins;
      remainingCurrentMins = Math.min(20, Math.max(5, Math.round(5 + overrun * 0.4)));
    } else {
      remainingCurrentMins = Math.max(2, Math.round(effectiveConsultMins - elapsedMins));
    }
  }

  // 4. Break / pause adjustment
  let pauseBufferMins = session.status === 'paused' ? 15 : 0;
  const nowHHMM = new Date().toTimeString().slice(0, 5);
  const dow = new Date().getDay();
  const schedRows = await sql`
    SELECT * FROM doctor_schedules
    WHERE clinic_id = ${clinicId} AND doctor_id = ${doctorId}
      AND (schedule_date = ${session.session_date} OR day_of_week = ${dow})
    LIMIT 1
  `;
  const sched = schedRows[0];
  if (sched?.break_start && sched?.break_end && nowHHMM >= sched.break_start && nowHHMM <= sched.break_end) {
    pauseBufferMins = Math.max(pauseBufferMins, 15);
  }

  // 5. Staleness detection (> 45 mins since session update while active waiting patients exist)
  const waitingQueue = tokens.filter((t) => ['arrived', 'waiting', 'booked'].includes(t.status));
  const minsSinceUpdate = (Date.now() - new Date(session.updated_at).getTime()) / 60_000;
  const isStale = waitingQueue.length > 0 && minsSinceUpdate > 45;

  // 6. Assign queue positions & cumulative estimated wait ranges
  let cumulativeMins = remainingCurrentMins + pauseBufferMins;
  let aheadCounter = 0;
  const updatedNotifications = [];

  for (const tok of waitingQueue) {
    aheadCounter += 1;
    const minWait = Math.max(2, Math.round(cumulativeMins * 0.85));
    const maxWait = Math.max(minWait + 5, Math.round(cumulativeMins * 1.2 + 6));
    const midWait = Math.round((minWait + maxWait) / 2);

    const prevNotified = tok.last_notified_wait_min;
    const meaningfulShift = prevNotified !== null && prevNotified !== undefined && Math.abs(midWait - Number(prevNotified)) >= 8;

    await sql`
      UPDATE queue_tokens
      SET queue_position = ${aheadCounter},
          estimated_wait_min = ${minWait},
          estimated_wait_max = ${maxWait},
          estimate_stale = ${isStale},
          last_notified_wait_min = CASE
            WHEN last_notified_wait_min IS NULL OR ABS(${midWait} - last_notified_wait_min) >= 8
            THEN ${midWait}
            ELSE last_notified_wait_min
          END,
          updated_at = NOW()
      WHERE id = ${tok.id}
    `;

    if (meaningfulShift && tok.whatsapp_opt_in) {
      const msg = `Queue update for ${session.doctor_name} (Token ${tok.token_number}): Your estimated waiting time is now ${minWait}–${maxWait} minutes.`;
      await sql`
        INSERT INTO notifications (clinic_id, patient_id, channel, title, message, payload_json, status)
        VALUES (
          ${clinicId}, ${tok.patient_id}, 'whatsapp',
          'Waiting Time Updated', ${msg},
          ${JSON.stringify({ tokenNumber: tok.token_number, minWait, maxWait, toPhone: tok.patient_phone })}::jsonb,
          ${process.env.WHATSAPP_ACCESS_TOKEN ? 'sent' : 'mock_sandbox'}
        )
      `;
      updatedNotifications.push({ tokenNumber: tok.token_number, minWait, maxWait });
    }

    tok.queue_position = aheadCounter;
    tok.estimated_wait_min = minWait;
    tok.estimated_wait_max = maxWait;
    tok.estimate_stale = isStale;

    cumulativeMins += effectiveConsultMins;
  }

  // Also update active consultation token
  if (activeToken) {
    await sql`
      UPDATE queue_tokens
      SET queue_position = 0, estimated_wait_min = 0, estimated_wait_max = ${remainingCurrentMins},
          estimate_stale = ${isStale}, updated_at = NOW()
      WHERE id = ${activeToken.id}
    `;
  }

  await sql`
    UPDATE queue_sessions
    SET avg_consult_seconds = ${Math.round(effectiveConsultMins * 60)},
        updated_at = NOW()
    WHERE id = ${sessionId}
  `;

  const nextPatient = waitingQueue[0];
  return {
    sessionId,
    doctorId,
    effectiveConsultMins,
    remainingCurrentMins,
    isStale,
    isPaused: session.status === 'paused',
    waitingCount: waitingQueue.length,
    consultingCount: activeToken ? 1 : 0,
    completedCount: tokens.filter((t) => t.status === 'completed').length,
    estimatedNextWaitMin: nextPatient ? nextPatient.estimated_wait_min : remainingCurrentMins,
    estimatedNextWaitMax: nextPatient ? nextPatient.estimated_wait_max : remainingCurrentMins + 5,
    updatedNotifications,
    tokens,
  };
}
