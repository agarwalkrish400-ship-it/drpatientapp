import { createBookingAndToken, getAvailableSlots } from './routes/queue.js';
import { recalculateDoctorQueue } from './waitEngine.js';

function normalizePhone(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length === 10) return `+91${digits}`;
  if (digits.startsWith('91') && digits.length === 12) return `+${digits}`;
  return phone ? String(phone).trim() : '';
}

export async function sendWhatsAppMessage(sql, { clinicId, patientId = null, toPhone, integration = null, title = 'WhatsApp Message', message, payload = {} }) {
  const accessToken = process.env.WHATSAPP_ACCESS_TOKEN;
  const phoneNumberId = integration?.phone_number_id || process.env.WHATSAPP_PHONE_NUMBER_ID;
  let deliveryStatus = 'mock_sandbox';
  let metaMessageId = null;

  if (accessToken && phoneNumberId && toPhone) {
    try {
      const resp = await fetch(`https://graph.facebook.com/v20.0/${phoneNumberId}/messages`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to: String(toPhone).replace(/\D/g, ''),
          type: 'text',
          text: { body: message },
        }),
      });
      const json = await resp.json().catch(() => ({}));
      if (resp.ok) {
        deliveryStatus = 'sent';
        metaMessageId = json?.messages?.[0]?.id || null;
      } else {
        deliveryStatus = 'failed';
        payload.metaError = json;
      }
    } catch (err) {
      deliveryStatus = 'failed';
      payload.metaError = err.message;
    }
  }

  await sql`
    INSERT INTO notifications (clinic_id, patient_id, channel, title, message, payload_json, status)
    VALUES (
      ${clinicId}, ${patientId}, 'whatsapp', ${title}, ${message},
      ${JSON.stringify({ ...payload, toPhone, metaMessageId })}::jsonb, ${deliveryStatus}
    )
  `;

  return { deliveryStatus, metaMessageId, message };
}

const SYMPTOM_OPTIONS = [
  'Fever',
  'Cold',
  'Cough',
  'Headache',
  'Body pain',
  'Stomach pain',
  'Skin-related issues',
  'Other',
];

export async function handleIncomingWhatsAppMessage(sql, { toNumber, bookingSlug, fromPhone, messageText, patientName }) {
  const cleanFrom = normalizePhone(fromPhone);
  const cleanToDigits = String(toNumber || '').replace(/\D/g, '').slice(-10);
  const text = String(messageText || '').trim();
  const lower = text.toLowerCase();

  // 1. Identify incoming WhatsApp Business number or slug
  let integration = null;
  if (bookingSlug) {
    const rows = await sql`
      SELECT wi.*, c.name AS clinic_name, c.address AS clinic_address, d.full_name AS doctor_name
      FROM whatsapp_integrations wi
      JOIN clinics c ON c.id = wi.clinic_id
      LEFT JOIN doctors d ON d.id = wi.doctor_id
      WHERE wi.booking_slug = ${bookingSlug} AND wi.active = TRUE
      LIMIT 1
    `;
    integration = rows[0] || null;
  } else if (cleanToDigits) {
    const rows = await sql`
      SELECT wi.*, c.name AS clinic_name, c.address AS clinic_address, d.full_name AS doctor_name
      FROM whatsapp_integrations wi
      JOIN clinics c ON c.id = wi.clinic_id
      LEFT JOIN doctors d ON d.id = wi.doctor_id
      WHERE RIGHT(REGEXP_REPLACE(wi.display_phone_number, '\\D', '', 'g'), 10) = ${cleanToDigits}
        AND wi.active = TRUE
      ORDER BY CASE WHEN wi.mode = 'doctor_dedicated' THEN 0 ELSE 1 END
      LIMIT 1
    `;
    integration = rows[0] || null;
  }

  if (!integration) {
    return {
      ok: false,
      reply: 'Sorry, this clinic WhatsApp booking line is not registered or active.',
    };
  }

  await sql`UPDATE whatsapp_integrations SET last_webhook_at = NOW() WHERE id = ${integration.id}`;

  // Load or initialize stateful session
  let [session] = await sql`
    SELECT * FROM whatsapp_sessions
    WHERE integration_id = ${integration.id} AND patient_phone = ${cleanFrom}
    LIMIT 1
  `;

  const resetKeywords = ['hi', 'hello', 'hey', 'menu', 'start', 'restart', 'book'];
  if (!session || resetKeywords.includes(lower) || lower.includes('want an appointment')) {
    const initCtx = {
      doctorId: integration.mode === 'doctor_dedicated' ? integration.doctor_id : null,
      doctorName: integration.mode === 'doctor_dedicated' ? integration.doctor_name : null,
      patientName: patientName || null,
    };
    const [upserted] = await sql`
      INSERT INTO whatsapp_sessions (clinic_id, doctor_id, integration_id, patient_phone, state, context_json)
      VALUES (${integration.clinic_id}, ${integration.doctor_id}, ${integration.id}, ${cleanFrom}, 'menu', ${JSON.stringify(initCtx)}::jsonb)
      ON CONFLICT (integration_id, patient_phone)
      DO UPDATE SET state = 'menu', context_json = ${JSON.stringify(initCtx)}::jsonb, updated_at = NOW()
      RETURNING *
    `;
    session = upserted;

    const welcomeMsg =
      `Welcome to ${integration.clinic_name}${integration.doctor_name ? ` (${integration.doctor_name})` : ''}.\n\n` +
      `Please select an option:\n` +
      `1. Book an appointment\n` +
      `2. Check existing booking\n` +
      `3. Reschedule appointment\n` +
      `4. Cancel appointment\n` +
      `5. Clinic timings and location`;

    await sendWhatsAppMessage(sql, {
      clinicId: integration.clinic_id,
      toPhone: cleanFrom,
      integration,
      title: 'WhatsApp Menu',
      message: welcomeMsg,
    });
    return { ok: true, state: 'menu', reply: welcomeMsg, integration };
  }

  const ctx = { ...(session.context_json || {}) };
  let nextState = session.state;
  let reply = '';
  let bookingResult = null;

  // Step 1: Menu selection
  if (session.state === 'menu') {
    if (text === '1' || lower.includes('book')) {
      if (integration.mode === 'clinic_shared' && !ctx.doctorId) {
        const docs = await sql`
          SELECT d.id, d.full_name, d.speciality, dcm.consultation_fee
          FROM doctors d
          JOIN doctor_clinic_memberships dcm ON dcm.doctor_id = d.id
          WHERE dcm.clinic_id = ${integration.clinic_id} AND d.status = 'active' AND d.deleted_at IS NULL
          ORDER BY d.full_name ASC
        `;
        ctx.doctorChoices = docs;
        nextState = 'select_doctor';
        reply =
          `Please choose your doctor:\n` +
          docs.map((d, idx) => `${idx + 1}. ${d.full_name} (${d.speciality}) — ₹${d.consultation_fee}`).join('\n');
      } else {
        const today = new Date().toISOString().slice(0, 10);
        const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
        ctx.dateChoices = [today, tomorrow];
        nextState = 'select_date';
        reply = `Booking with ${ctx.doctorName}.\nSelect date:\n1. Today (${today})\n2. Tomorrow (${tomorrow})\nOr type YYYY-MM-DD.`;
      }
    } else if (text === '2' || lower.includes('check')) {
      const existing = await sql`
        SELECT a.booking_ref, a.appointment_date, a.slot_start, a.status, d.full_name AS doctor_name,
               qt.token_number, qt.queue_position, qt.estimated_wait_min, qt.estimated_wait_max
        FROM appointments a
        JOIN patients p ON p.id = a.patient_id
        JOIN doctors d ON d.id = a.doctor_id
        LEFT JOIN queue_tokens qt ON qt.appointment_id = a.id
        WHERE a.clinic_id = ${integration.clinic_id}
          AND RIGHT(REGEXP_REPLACE(p.phone, '\\D', '', 'g'), 10) = ${cleanFrom.slice(-10)}
          AND a.status NOT IN ('cancelled', 'completed', 'no_show')
        ORDER BY a.created_at DESC
        LIMIT 1
      `;
      if (existing[0]) {
        const b = existing[0];
        reply =
          `Booking Found (${b.booking_ref}):\n` +
          `Doctor: ${b.doctor_name}\nDate: ${b.appointment_date} at ${b.slot_start || 'Walk-in'}\n` +
          `Token: ${b.token_number || 'Pending'}\n` +
          `Estimated waiting time: ${b.estimated_wait_min ?? 10}–${b.estimated_wait_max ?? 20} minutes.\n` +
          `Live Queue Link: /patient?ref=${b.booking_ref}`;
      } else {
        reply = `No active booking found for ${cleanFrom}. Reply 1 to book an appointment.`;
      }
      nextState = 'menu';
    } else if (text === '3' || lower.includes('reschedule')) {
      nextState = 'reschedule_date';
      const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
      reply = `Please enter the new date (YYYY-MM-DD), e.g. ${tomorrow}.`;
    } else if (text === '4' || lower.includes('cancel')) {
      const cancelled = await sql`
        UPDATE appointments a
        SET status = 'cancelled', cancelled_at = NOW(), cancellation_reason = 'Cancelled via WhatsApp', updated_at = NOW()
        FROM patients p
        WHERE a.patient_id = p.id
          AND a.clinic_id = ${integration.clinic_id}
          AND RIGHT(REGEXP_REPLACE(p.phone, '\\D', '', 'g'), 10) = ${cleanFrom.slice(-10)}
          AND a.status IN ('booked', 'arrived', 'waiting')
        RETURNING a.id, a.booking_ref, a.doctor_id
      `;
      if (cancelled[0]) {
        const [tok] = await sql`
          UPDATE queue_tokens SET status = 'cancelled', updated_at = NOW()
          WHERE appointment_id = ${cancelled[0].id} RETURNING session_id
        `;
        if (tok) {
          await recalculateDoctorQueue(sql, {
            clinicId: integration.clinic_id,
            doctorId: cancelled[0].doctor_id,
            sessionId: tok.session_id,
          });
        }
        reply = `Your appointment (${cancelled[0].booking_ref}) has been cancelled. Reply "Hi" anytime to rebook.`;
      } else {
        reply = `No active appointment found to cancel.`;
      }
      nextState = 'menu';
    } else if (text === '5' || lower.includes('timing') || lower.includes('location')) {
      reply =
        `${integration.clinic_name}\n` +
        `Address: ${integration.clinic_address || 'Mumbai'}\n` +
        `Timings: Mon–Sat, 09:30 AM – 01:30 PM & 05:00 PM – 08:30 PM.\n` +
        `Reply 1 to book an appointment.`;
      nextState = 'menu';
    } else {
      reply = `Please reply with a number 1–5 from the menu.`;
    }
  } else if (session.state === 'select_doctor') {
    const idx = parseInt(text, 10) - 1;
    const choices = ctx.doctorChoices || [];
    const chosen = choices[idx] || choices.find((d) => d.full_name.toLowerCase().includes(lower));
    if (!chosen) {
      reply = `Please select a valid doctor number (1–${choices.length}).`;
    } else {
      ctx.doctorId = chosen.id;
      ctx.doctorName = chosen.full_name;
      const today = new Date().toISOString().slice(0, 10);
      const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
      ctx.dateChoices = [today, tomorrow];
      nextState = 'select_date';
      reply = `Selected ${chosen.full_name}.\nChoose date:\n1. Today (${today})\n2. Tomorrow (${tomorrow})`;
    }
  } else if (session.state === 'select_date') {
    let chosenDate = text;
    if (text === '1' && ctx.dateChoices?.[0]) chosenDate = ctx.dateChoices[0];
    else if (text === '2' && ctx.dateChoices?.[1]) chosenDate = ctx.dateChoices[1];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(chosenDate)) {
      reply = `Please reply 1 for Today, 2 for Tomorrow, or enter date as YYYY-MM-DD.`;
    } else {
      ctx.appointmentDate = chosenDate;
      const slots = await getAvailableSlots(sql, {
        clinicId: integration.clinic_id,
        doctorId: ctx.doctorId,
        date: chosenDate,
      });
      const openSlots = slots.filter((s) => s.available).slice(0, 6);
      if (openSlots.length === 0) {
        reply = `No slots available on ${chosenDate}. Please enter another date (YYYY-MM-DD).`;
      } else {
        ctx.slotChoices = openSlots.map((s) => s.time);
        nextState = 'select_slot';
        reply =
          `Available slots on ${chosenDate}:\n` +
          ctx.slotChoices.map((s, i) => `${i + 1}. ${s}`).join('\n') +
          `\nReply with slot number.`;
      }
    }
  } else if (session.state === 'select_slot') {
    const idx = parseInt(text, 10) - 1;
    const slotChoices = ctx.slotChoices || [];
    const chosenSlot = slotChoices[idx] || (slotChoices.includes(text) ? text : null);
    if (!chosenSlot) {
      reply = `Please choose a valid slot number (1–${slotChoices.length}).`;
    } else {
      ctx.slotStart = chosenSlot;
      // Auto-check returning patient by phone
      const existingPt = await sql`
        SELECT id, full_name FROM patients
        WHERE clinic_id = ${integration.clinic_id}
          AND RIGHT(REGEXP_REPLACE(phone, '\\D', '', 'g'), 10) = ${cleanFrom.slice(-10)}
          AND deleted_at IS NULL
        LIMIT 1
      `;
      if (existingPt[0]) {
        ctx.patientName = existingPt[0].full_name;
        ctx.patientType = 'returning';
        nextState = 'collect_symptoms';
        reply =
          `Welcome back, ${existingPt[0].full_name}!\n` +
          `What symptoms are you experiencing? (For doctor awareness only)\n` +
          SYMPTOM_OPTIONS.map((s, i) => `${i + 1}. ${s}`).join('\n') +
          `\nYou can reply with numbers (e.g. 1,3), type symptoms, or reply "Skip".`;
      } else {
        nextState = 'collect_name';
        reply = `Please enter the patient's full name:`;
      }
    }
  } else if (session.state === 'collect_name') {
    if (text.length < 2) {
      reply = `Please enter a valid full name.`;
    } else {
      ctx.patientName = text;
      nextState = 'collect_patient_type';
      reply = `Is ${text} a:\n1. New patient\n2. Returning patient`;
    }
  } else if (session.state === 'collect_patient_type') {
    ctx.patientType = text === '2' || lower.includes('return') ? 'returning' : 'new';
    nextState = 'collect_symptoms';
    reply =
      `What symptoms are you experiencing? (For doctor awareness and clinic preparation only)\n` +
      SYMPTOM_OPTIONS.map((s, i) => `${i + 1}. ${s}`).join('\n') +
      `\nReply with numbers (e.g. 1,3), describe briefly, or type "Skip".`;
  } else if (session.state === 'collect_symptoms') {
    let symptoms = [];
    let symptomNotes = '';
    if (lower !== 'skip') {
      const nums = text.split(/[,\s]+/).map((x) => parseInt(x, 10)).filter((n) => n >= 1 && n <= SYMPTOM_OPTIONS.length);
      if (nums.length > 0) {
        symptoms = nums.map((n) => SYMPTOM_OPTIONS[n - 1]);
      } else {
        symptoms = ['Other'];
        symptomNotes = text;
      }
    }

    bookingResult = await createBookingAndToken(sql, {
      clinicId: integration.clinic_id,
      doctorId: ctx.doctorId,
      patientName: ctx.patientName,
      patientPhone: cleanFrom,
      appointmentDate: ctx.appointmentDate,
      slotStart: ctx.slotStart,
      visitType: 'scheduled',
      bookingSource: 'whatsapp',
      patientType: ctx.patientType || 'new',
      symptoms,
      symptomNotes,
    });

    const { appointment, token, queueSummary } = bookingResult;
    const minW = token.estimated_wait_min ?? queueSummary?.estimatedNextWaitMin ?? 15;
    const maxW = token.estimated_wait_max ?? queueSummary?.estimatedNextWaitMax ?? 30;

    reply =
      `Your appointment has been confirmed.\n\n` +
      `Doctor: ${ctx.doctorName}\n` +
      `Clinic: ${integration.clinic_name}\n` +
      `Date: ${appointment.appointment_date}\n` +
      `Time: ${appointment.slot_start}\n` +
      `Token: ${token.token_number}\n` +
      `Booking Ref: ${appointment.booking_ref}\n\n` +
      `Estimated waiting time: ${minW}–${maxW} minutes.\n\n` +
      `Track live queue: /patient?ref=${appointment.booking_ref}\n` +
      `We will notify you if your waiting time changes.`;

    nextState = 'menu';
  } else if (session.state === 'reschedule_date') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
      reply = `Please enter a valid date in YYYY-MM-DD format.`;
    } else {
      const updated = await sql`
        UPDATE appointments a
        SET appointment_date = ${text}, updated_at = NOW()
        FROM patients p
        WHERE a.patient_id = p.id
          AND a.clinic_id = ${integration.clinic_id}
          AND RIGHT(REGEXP_REPLACE(p.phone, '\\D', '', 'g'), 10) = ${cleanFrom.slice(-10)}
          AND a.status IN ('booked', 'arrived', 'waiting')
        RETURNING a.booking_ref, a.appointment_date
      `;
      reply = updated[0]
        ? `Appointment ${updated[0].booking_ref} rescheduled to ${updated[0].appointment_date}.`
        : `No active appointment found to reschedule.`;
      nextState = 'menu';
    }
  }

  await sql`
    UPDATE whatsapp_sessions
    SET state = ${nextState}, doctor_id = ${ctx.doctorId || null}, context_json = ${JSON.stringify(ctx)}::jsonb, updated_at = NOW()
    WHERE id = ${session.id}
  `;

  await sendWhatsAppMessage(sql, {
    clinicId: integration.clinic_id,
    patientId: bookingResult?.patient?.id || null,
    toPhone: cleanFrom,
    integration,
    title: bookingResult ? 'Booking Confirmation' : 'WhatsApp Auto-Reply',
    message: reply,
    payload: bookingResult ? { bookingRef: bookingResult.appointment.booking_ref, tokenNumber: bookingResult.token.token_number } : {},
  });

  return { ok: true, state: nextState, reply, bookingResult, integration };
}
