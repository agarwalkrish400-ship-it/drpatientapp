import { getHcDb } from '../db.js';
import {
  getHcAuthUser,
  hashPassword,
  generateSecureToken,
  getClientIp,
  writeAuditLog,
} from '../auth.js';

function slugify(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48);
}

export default async function superAdminRoutes(req, res, subPath) {
  if (!subPath.startsWith('/super')) return null;

  const authUser = getHcAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Unauthorised' });
  if (authUser.role !== 'super_admin') {
    return res.status(403).json({ error: 'Super Administrator privileges required' });
  }

  const { sql } = await getHcDb();
  const ip = getClientIp(req);

  // GET /api/hc/super/overview
  // Excludes clinical notes / medical records while giving full platform operations & usage overview
  if (subPath === '/super/overview' && req.method === 'GET') {
    const clinics = await sql`
      SELECT c.*, o.subscription_plan, o.subscription_status,
        (SELECT COUNT(*) FROM doctor_clinic_memberships dcm WHERE dcm.clinic_id = c.id AND dcm.status = 'active') AS doctor_count,
        (SELECT COUNT(*) FROM staff_clinic_memberships scm WHERE scm.clinic_id = c.id AND scm.status = 'active') AS staff_count,
        (SELECT COUNT(*) FROM appointments a WHERE a.clinic_id = c.id) AS total_appointments,
        (SELECT COUNT(*) FROM patients p WHERE p.clinic_id = c.id AND p.deleted_at IS NULL) AS patient_count
      FROM clinics c
      LEFT JOIN organisations o ON o.id = c.organisation_id
      WHERE c.deleted_at IS NULL
      ORDER BY c.created_at DESC
    `;

    const doctors = await sql`
      SELECT d.id, d.doctor_code, d.slug, d.full_name, d.photo_url, d.qualifications, d.speciality,
             d.medical_reg_no, d.phone, d.email, d.whatsapp_number, d.default_consultation_fee,
             d.avg_consultation_minutes, d.max_daily_capacity, d.status, d.verified,
             u.status AS account_status, u.mfa_enabled, u.last_login_at,
             COALESCE(json_agg(json_build_object('clinic_id', c.id, 'clinic_name', c.name, 'booking_slug', dcm.booking_slug))
               FILTER (WHERE c.id IS NOT NULL), '[]') AS clinics
      FROM doctors d
      JOIN hc_users u ON u.id = d.user_id
      LEFT JOIN doctor_clinic_memberships dcm ON dcm.doctor_id = d.id AND dcm.status = 'active'
      LEFT JOIN clinics c ON c.id = dcm.clinic_id
      WHERE d.deleted_at IS NULL
      GROUP BY d.id, u.status, u.mfa_enabled, u.last_login_at
      ORDER BY d.created_at DESC
    `;

    const staffList = await sql`
      SELECT s.id, s.staff_code, s.full_name, s.phone, s.email, s.designation, s.department, s.status,
             u.id AS user_id, u.role, u.status AS account_status, u.verified,
             scm.clinic_id, c.name AS clinic_name, scm.role_type, scm.permissions_override, scm.assigned_doctor_ids
      FROM staff s
      JOIN hc_users u ON u.id = s.user_id
      LEFT JOIN staff_clinic_memberships scm ON scm.staff_id = s.id
      LEFT JOIN clinics c ON c.id = scm.clinic_id
      WHERE s.deleted_at IS NULL
      ORDER BY s.created_at DESC
    `;

    const integrations = await sql`
      SELECT wi.id, wi.clinic_id, c.name AS clinic_name, wi.doctor_id, d.full_name AS doctor_name,
             wi.mode, wi.display_phone_number, wi.booking_slug, wi.active, wi.status, wi.last_webhook_at
      FROM whatsapp_integrations wi
      JOIN clinics c ON c.id = wi.clinic_id
      LEFT JOIN doctors d ON d.id = wi.doctor_id
      ORDER BY wi.created_at DESC
    `;

    const auditLogs = await sql`
      SELECT al.id, al.clinic_id, al.user_id, al.actor_role, al.action, al.entity_type, al.entity_id, al.created_at
      FROM audit_logs al
      ORDER BY al.created_at DESC
      LIMIT 40
    `;

    return res.status(200).json({
      summary: {
        totalClinics: clinics.length,
        activeClinics: clinics.filter((c) => c.status === 'active').length,
        totalDoctors: doctors.length,
        totalStaff: staffList.length,
        totalIntegrations: integrations.length,
      },
      clinics,
      doctors,
      staff: staffList,
      integrations,
      auditLogs,
    });
  }

  // POST /api/hc/super/clinics
  if (subPath === '/super/clinics' && req.method === 'POST') {
    const {
      name,
      clinicType = 'multi_doctor',
      phone,
      email,
      whatsappNumber,
      address,
      city = 'Mumbai',
      state = 'Maharashtra',
      pincode,
      registrationNumber,
      subscriptionPlan = 'growth_multi_doctor',
      adminName,
      adminEmail,
      adminPhone,
      adminPassword,
    } = req.body || {};

    if (!name) return res.status(400).json({ error: 'Clinic name is required' });
    const baseSlug = slugify(name);
    const uniqueSlug = `${baseSlug}-${Math.random().toString(36).slice(2, 6)}`;

    const [org] = await sql`
      INSERT INTO organisations (name, slug, subscription_plan, subscription_status, billing_email)
      VALUES (${name}, ${uniqueSlug}, ${subscriptionPlan}, 'active', ${email || adminEmail || null})
      RETURNING *
    `;
    const [clinic] = await sql`
      INSERT INTO clinics (
        organisation_id, name, slug, clinic_type, phone, email, whatsapp_number,
        address, city, state, pincode, registration_number, status, verified
      ) VALUES (
        ${org.id}, ${name}, ${uniqueSlug}, ${clinicType}, ${phone || null}, ${email || null},
        ${whatsappNumber || phone || null}, ${address || null}, ${city}, ${state},
        ${pincode || null}, ${registrationNumber || null}, 'active', TRUE
      )
      RETURNING *
    `;
    const [branch] = await sql`
      INSERT INTO clinic_branches (clinic_id, name, code, address, city, phone, is_primary)
      VALUES (${clinic.id}, 'Main Branch', 'MAIN-01', ${address || null}, ${city}, ${phone || null}, TRUE)
      RETURNING *
    `;

    if (whatsappNumber || phone) {
      await sql`
        INSERT INTO whatsapp_integrations (
          clinic_id, doctor_id, mode, display_phone_number, booking_slug, active, status
        ) VALUES (
          ${clinic.id}, NULL, 'clinic_shared', ${whatsappNumber || phone}, ${uniqueSlug}, TRUE, 'mock_sandbox'
        )
      `;
    }

    let adminAccount = null;
    if (adminEmail && adminName) {
      const cleanAdminEmail = String(adminEmail).trim().toLowerCase();
      const inviteToken = adminPassword ? null : generateSecureToken(16);
      const pwHash = adminPassword ? hashPassword(adminPassword) : null;
      const [u] = await sql`
        INSERT INTO hc_users (email, phone, password_hash, full_name, role, status, verified, invite_token, invite_expires_at)
        VALUES (
          ${cleanAdminEmail}, ${adminPhone || null}, ${pwHash}, ${adminName}, 'clinic_admin',
          ${adminPassword ? 'active' : 'invited'}, ${Boolean(adminPassword)},
          ${inviteToken}, ${inviteToken ? new Date(Date.now() + 7 * 86400000).toISOString() : null}
        )
        RETURNING id, email, full_name, role, status
      `;
      const staffCode = `STF-${Date.now().toString().slice(-5)}`;
      const [st] = await sql`
        INSERT INTO staff (user_id, staff_code, full_name, phone, email, designation, department)
        VALUES (${u.id}, ${staffCode}, ${adminName}, ${adminPhone || null}, ${cleanAdminEmail}, 'Clinic Administrator', 'Administration')
        RETURNING id
      `;
      await sql`
        INSERT INTO staff_clinic_memberships (clinic_id, branch_id, staff_id, role_type)
        VALUES (${clinic.id}, ${branch.id}, ${st.id}, 'clinic_admin')
      `;
      adminAccount = { ...u, inviteToken };
    }

    await writeAuditLog(sql, {
      clinicId: clinic.id,
      userId: authUser.userId,
      actorRole: authUser.role,
      action: 'CREATE_CLINIC',
      entityType: 'clinic',
      entityId: clinic.id,
      updatedValue: { name: clinic.name, clinicType, subscriptionPlan },
      ipAddress: ip,
    });

    return res.status(201).json({ clinic, branch, organisation: org, adminAccount });
  }

  // PATCH /api/hc/super/clinics
  if (subPath === '/super/clinics' && req.method === 'PATCH') {
    const { clinicId, status, verified, subscriptionPlan, subscriptionStatus } = req.body || {};
    if (!clinicId) return res.status(400).json({ error: 'clinicId is required' });
    const [prev] = await sql`SELECT * FROM clinics WHERE id = ${clinicId} LIMIT 1`;
    if (!prev) return res.status(404).json({ error: 'Clinic not found' });

    const [updated] = await sql`
      UPDATE clinics
      SET status = COALESCE(${status || null}, status),
          verified = COALESCE(${verified ?? null}, verified),
          updated_at = NOW()
      WHERE id = ${clinicId}
      RETURNING *
    `;
    if (subscriptionPlan || subscriptionStatus) {
      await sql`
        UPDATE organisations
        SET subscription_plan = COALESCE(${subscriptionPlan || null}, subscription_plan),
            subscription_status = COALESCE(${subscriptionStatus || null}, subscription_status),
            updated_at = NOW()
        WHERE id = ${prev.organisation_id}
      `;
    }
    await writeAuditLog(sql, {
      clinicId,
      userId: authUser.userId,
      actorRole: authUser.role,
      action: 'UPDATE_CLINIC',
      entityType: 'clinic',
      entityId: clinicId,
      previousValue: { status: prev.status, verified: prev.verified },
      updatedValue: { status: updated.status, verified: updated.verified },
      ipAddress: ip,
    });
    return res.status(200).json({ clinic: updated });
  }

  // POST /api/hc/super/doctors
  if (subPath === '/super/doctors' && req.method === 'POST') {
    const {
      clinicId,
      fullName,
      photoUrl,
      qualifications,
      speciality,
      medicalRegNo,
      consultationAddress,
      phone,
      email,
      whatsappNumber,
      consultationTimings = { morning: '09:30 - 13:30', evening: '17:00 - 20:30' },
      availableDays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
      avgConsultationMinutes = 12,
      maxDailyCapacity = 40,
      slotConfig = { slotDurationMinutes: 15 },
      consultationFee = 700,
      password,
      tokenPrefix = 'A',
    } = req.body || {};

    if (!clinicId || !fullName || !email) {
      return res.status(400).json({ error: 'clinicId, fullName, and email are required' });
    }
    const cleanEmail = String(email).trim().toLowerCase();
    const docSlugBase = slugify(fullName);
    const slug = `${docSlugBase}-${Math.random().toString(36).slice(2, 5)}`;
    const doctorCode = `DOC-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
    const inviteToken = password ? null : generateSecureToken(16);
    const pwHash = password ? hashPassword(password) : null;

    const [u] = await sql`
      INSERT INTO hc_users (email, phone, password_hash, full_name, role, status, verified, invite_token, invite_expires_at)
      VALUES (
        ${cleanEmail}, ${phone || null}, ${pwHash}, ${fullName}, 'doctor',
        ${password ? 'active' : 'invited'}, TRUE, ${inviteToken},
        ${inviteToken ? new Date(Date.now() + 7 * 86400000).toISOString() : null}
      )
      RETURNING id, email, status
    `;

    const [doctor] = await sql`
      INSERT INTO doctors (
        user_id, doctor_code, slug, full_name, photo_url, qualifications, speciality,
        medical_reg_no, phone, email, whatsapp_number, default_consultation_fee,
        avg_consultation_minutes, max_daily_capacity, slot_config_json, status, verified
      ) VALUES (
        ${u.id}, ${doctorCode}, ${slug}, ${fullName}, ${photoUrl || null}, ${qualifications || null},
        ${speciality || 'General Physician'}, ${medicalRegNo || null}, ${phone || null}, ${cleanEmail},
        ${whatsappNumber || phone || null}, ${Number(consultationFee)}, ${Number(avgConsultationMinutes)},
        ${Number(maxDailyCapacity)}, ${JSON.stringify(slotConfig)}::jsonb, 'active', TRUE
      )
      RETURNING *
    `;

    const [branch] = await sql`SELECT id, address FROM clinic_branches WHERE clinic_id = ${clinicId} ORDER BY is_primary DESC LIMIT 1`;

    await sql`
      INSERT INTO doctor_clinic_memberships (
        clinic_id, branch_id, doctor_id, consultation_address, consultation_fee,
        consultation_timings_json, available_days_json, whatsapp_number, booking_slug, token_prefix
      ) VALUES (
        ${clinicId}, ${branch?.id || null}, ${doctor.id}, ${consultationAddress || branch?.address || null},
        ${Number(consultationFee)}, ${JSON.stringify(consultationTimings)}::jsonb,
        ${JSON.stringify(availableDays)}::jsonb, ${whatsappNumber || phone || null}, ${slug}, ${tokenPrefix}
      )
    `;

    await sql`
      INSERT INTO whatsapp_integrations (
        clinic_id, doctor_id, mode, display_phone_number, booking_slug, active, status
      ) VALUES (
        ${clinicId}, ${doctor.id}, 'doctor_dedicated', ${whatsappNumber || phone || '+919820000000'},
        ${slug}, TRUE, 'mock_sandbox'
      )
    `;

    for (let dow = 1; dow <= 6; dow++) {
      await sql`
        INSERT INTO doctor_schedules (
          clinic_id, branch_id, doctor_id, day_of_week, session_name,
          start_time, end_time, slot_duration_minutes, capacity
        ) VALUES (
          ${clinicId}, ${branch?.id || null}, ${doctor.id}, ${dow}, 'Morning',
          '09:30', '13:30', ${Number(slotConfig?.slotDurationMinutes || avgConsultationMinutes)}, ${Math.ceil(Number(maxDailyCapacity) / 2)}
        )
      `;
    }

    await writeAuditLog(sql, {
      clinicId,
      userId: authUser.userId,
      actorRole: authUser.role,
      action: 'CREATE_DOCTOR',
      entityType: 'doctor',
      entityId: doctor.id,
      updatedValue: { doctorCode, slug, fullName, email: cleanEmail },
      ipAddress: ip,
    });

    return res.status(201).json({
      doctor,
      user: u,
      inviteToken,
      doctorRoute: `/doctor/${slug}`,
      bookingLink: `/book/${slug}`,
    });
  }

  // PATCH /api/hc/super/doctors
  if (subPath === '/super/doctors' && req.method === 'PATCH') {
    const { doctorId, status, verified, resetAccess, newPassword } = req.body || {};
    if (!doctorId) return res.status(400).json({ error: 'doctorId is required' });
    const [doc] = await sql`SELECT * FROM doctors WHERE id = ${doctorId} LIMIT 1`;
    if (!doc) return res.status(404).json({ error: 'Doctor not found' });

    if (status) {
      await sql`UPDATE doctors SET status = ${status}, updated_at = NOW() WHERE id = ${doctorId}`;
      await sql`UPDATE hc_users SET status = ${status}, updated_at = NOW() WHERE id = ${doc.user_id}`;
    }
    if (verified !== undefined) {
      await sql`UPDATE doctors SET verified = ${Boolean(verified)}, updated_at = NOW() WHERE id = ${doctorId}`;
      await sql`UPDATE hc_users SET verified = ${Boolean(verified)}, updated_at = NOW() WHERE id = ${doc.user_id}`;
    }
    let inviteToken = null;
    if (resetAccess) {
      if (newPassword) {
        await sql`UPDATE hc_users SET password_hash = ${hashPassword(newPassword)}, updated_at = NOW() WHERE id = ${doc.user_id}`;
      } else {
        inviteToken = generateSecureToken(16);
        await sql`
          UPDATE hc_users
          SET invite_token = ${inviteToken}, invite_expires_at = ${new Date(Date.now() + 7 * 86400000).toISOString()}, updated_at = NOW()
          WHERE id = ${doc.user_id}
        `;
      }
    }
    await writeAuditLog(sql, {
      userId: authUser.userId,
      actorRole: authUser.role,
      action: 'UPDATE_DOCTOR_ACCOUNT',
      entityType: 'doctor',
      entityId: doctorId,
      updatedValue: { status, verified, resetAccess: Boolean(resetAccess) },
      ipAddress: ip,
    });
    return res.status(200).json({ ok: true, inviteToken });
  }

  // POST /api/hc/super/staff
  if (subPath === '/super/staff' && req.method === 'POST') {
    const {
      clinicId,
      fullName,
      email,
      phone,
      roleType = 'receptionist',
      designation,
      department = 'Front Desk',
      assignedDoctorIds = [],
      permissionsOverride = {},
      password,
    } = req.body || {};

    if (!clinicId || !fullName || !email) {
      return res.status(400).json({ error: 'clinicId, fullName, and email are required' });
    }
    const cleanEmail = String(email).trim().toLowerCase();
    const inviteToken = password ? null : generateSecureToken(16);
    const pwHash = password ? hashPassword(password) : null;

    const [u] = await sql`
      INSERT INTO hc_users (email, phone, password_hash, full_name, role, status, verified, invite_token, invite_expires_at)
      VALUES (
        ${cleanEmail}, ${phone || null}, ${pwHash}, ${fullName}, ${roleType},
        ${password ? 'active' : 'invited'}, TRUE, ${inviteToken},
        ${inviteToken ? new Date(Date.now() + 7 * 86400000).toISOString() : null}
      )
      RETURNING id, email, role, status
    `;
    const staffCode = `STF-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
    const [st] = await sql`
      INSERT INTO staff (user_id, staff_code, full_name, phone, email, designation, department)
      VALUES (${u.id}, ${staffCode}, ${fullName}, ${phone || null}, ${cleanEmail}, ${designation || roleType}, ${department})
      RETURNING *
    `;
    const [branch] = await sql`SELECT id FROM clinic_branches WHERE clinic_id = ${clinicId} ORDER BY is_primary DESC LIMIT 1`;
    await sql`
      INSERT INTO staff_clinic_memberships (clinic_id, branch_id, staff_id, role_type, assigned_doctor_ids, permissions_override)
      VALUES (${clinicId}, ${branch?.id || null}, ${st.id}, ${roleType}, ${JSON.stringify(assignedDoctorIds)}::jsonb, ${JSON.stringify(permissionsOverride)}::jsonb)
    `;
    await writeAuditLog(sql, {
      clinicId,
      userId: authUser.userId,
      actorRole: authUser.role,
      action: 'CREATE_STAFF',
      entityType: 'staff',
      entityId: st.id,
      updatedValue: { fullName, roleType, email: cleanEmail },
      ipAddress: ip,
    });
    return res.status(201).json({ staff: st, user: u, inviteToken });
  }

  // PATCH /api/hc/super/staff
  if (subPath === '/super/staff' && req.method === 'PATCH') {
    const { userId, status, permissionsOverride, clinicId } = req.body || {};
    if (!userId) return res.status(400).json({ error: 'userId is required' });
    if (status) {
      await sql`UPDATE hc_users SET status = ${status}, updated_at = NOW() WHERE id = ${userId}`;
      await sql`UPDATE staff SET status = ${status}, updated_at = NOW() WHERE user_id = ${userId}`;
    }
    if (permissionsOverride && clinicId) {
      await sql`
        UPDATE staff_clinic_memberships scm
        SET permissions_override = ${JSON.stringify(permissionsOverride)}::jsonb, updated_at = NOW()
        FROM staff s
        WHERE scm.staff_id = s.id AND s.user_id = ${userId} AND scm.clinic_id = ${clinicId}
      `;
    }
    await writeAuditLog(sql, {
      clinicId: clinicId || null,
      userId: authUser.userId,
      actorRole: authUser.role,
      action: 'UPDATE_STAFF_PERMISSIONS',
      entityType: 'hc_user',
      entityId: userId,
      updatedValue: { status, permissionsOverride },
      ipAddress: ip,
    });
    return res.status(200).json({ ok: true });
  }

  return null;
}
