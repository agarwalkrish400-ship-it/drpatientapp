import { getHcDb } from '../db.js';
import {
  getHcAuthUser,
  hasPermission,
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

export function resolveClinicId(req, authUser) {
  const requested =
    req.query?.clinicId ||
    req.body?.clinicId ||
    authUser?.primaryClinicId ||
    authUser?.clinicIds?.[0];
  if (!requested) return null;
  if (authUser.role === 'super_admin') return requested;
  if (Array.isArray(authUser.clinicIds) && authUser.clinicIds.includes(requested)) {
    return requested;
  }
  return null;
}

export default async function clinicAdminRoutes(req, res, subPath) {
  const { sql } = await getHcDb();
  const ip = getClientIp(req);

  // Public/verified metadata endpoint for /doctor/:slug and /book/:slug (never exposes patient records)
  if (subPath === '/clinic/doctor-by-slug' && req.method === 'GET') {
    const slug = String(req.query?.slug || '').trim().toLowerCase();
    if (!slug) return res.status(400).json({ error: 'slug is required' });
    const rows = await sql`
      SELECT d.id, d.doctor_code, d.slug, d.full_name, d.photo_url, d.qualifications, d.speciality,
             d.medical_reg_no, d.default_consultation_fee, d.avg_consultation_minutes,
             dcm.clinic_id, dcm.consultation_address, dcm.consultation_fee, dcm.consultation_timings_json,
             dcm.available_days_json, dcm.whatsapp_number, dcm.booking_slug, dcm.token_prefix,
             c.name AS clinic_name, c.slug AS clinic_slug, c.address AS clinic_address, c.city AS clinic_city,
             c.phone AS clinic_phone, c.whatsapp_number AS clinic_whatsapp
      FROM doctors d
      JOIN doctor_clinic_memberships dcm ON dcm.doctor_id = d.id AND dcm.status = 'active'
      JOIN clinics c ON c.id = dcm.clinic_id
      WHERE (d.slug = ${slug} OR dcm.booking_slug = ${slug}) AND d.deleted_at IS NULL AND d.status = 'active'
      LIMIT 1
    `;
    if (!rows[0]) return res.status(404).json({ error: 'Doctor profile not found' });
    return res.status(200).json({ doctor: rows[0] });
  }

  if (!subPath.startsWith('/clinic')) return null;

  const authUser = getHcAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Unauthorised' });

  const clinicId = resolveClinicId(req, authUser);
  if (!clinicId) {
    return res.status(403).json({ error: 'Forbidden: clinic access denied' });
  }

  // GET /api/hc/clinic/overview
  if (subPath === '/clinic/overview' && req.method === 'GET') {
    const [clinic] = await sql`SELECT * FROM clinics WHERE id = ${clinicId} AND deleted_at IS NULL LIMIT 1`;
    if (!clinic) return res.status(404).json({ error: 'Clinic not found' });

    const branches = await sql`SELECT * FROM clinic_branches WHERE clinic_id = ${clinicId} ORDER BY is_primary DESC`;
    const doctors = await sql`
      SELECT d.id, d.doctor_code, d.slug, d.full_name, d.photo_url, d.qualifications, d.speciality,
             d.medical_reg_no, d.phone, d.email, d.avg_consultation_minutes, d.max_daily_capacity, d.status,
             dcm.consultation_fee, dcm.consultation_timings_json, dcm.available_days_json,
             dcm.whatsapp_number, dcm.booking_slug, dcm.token_prefix, dcm.consultation_address
      FROM doctors d
      JOIN doctor_clinic_memberships dcm ON dcm.doctor_id = d.id
      WHERE dcm.clinic_id = ${clinicId} AND d.deleted_at IS NULL
      ORDER BY d.full_name ASC
    `;

    const staff = await sql`
      SELECT s.id, s.staff_code, s.full_name, s.phone, s.email, s.designation, s.department, s.status,
             u.id AS user_id, u.role, scm.role_type, scm.assigned_doctor_ids, scm.permissions_override
      FROM staff s
      JOIN hc_users u ON u.id = s.user_id
      JOIN staff_clinic_memberships scm ON scm.staff_id = s.id
      WHERE scm.clinic_id = ${clinicId} AND s.deleted_at IS NULL
      ORDER BY s.full_name ASC
    `;

    const integrations = await sql`
      SELECT wi.*, d.full_name AS doctor_name
      FROM whatsapp_integrations wi
      LEFT JOIN doctors d ON d.id = wi.doctor_id
      WHERE wi.clinic_id = ${clinicId}
      ORDER BY wi.mode ASC
    `;

    return res.status(200).json({ clinic, branches, doctors, staff, integrations });
  }

  // POST /api/hc/clinic/doctors
  if (subPath === '/clinic/doctors' && req.method === 'POST') {
    if (!hasPermission(authUser, 'manage_doctors')) {
      return res.status(403).json({ error: 'Permission denied: manage_doctors required' });
    }
    const {
      fullName,
      qualifications,
      speciality,
      medicalRegNo,
      phone,
      email,
      whatsappNumber,
      consultationFee = 700,
      avgConsultationMinutes = 12,
      maxDailyCapacity = 40,
      consultationTimings = { morning: '09:30 - 13:30', evening: '17:00 - 20:30' },
      availableDays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
      tokenPrefix = 'A',
      password,
    } = req.body || {};

    if (!fullName || !email) {
      return res.status(400).json({ error: 'fullName and email are required' });
    }
    const cleanEmail = String(email).trim().toLowerCase();
    const slug = `${slugify(fullName)}-${Math.random().toString(36).slice(2, 5)}`;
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
      RETURNING id, email, role, status
    `;
    const [doctor] = await sql`
      INSERT INTO doctors (
        user_id, doctor_code, slug, full_name, qualifications, speciality,
        medical_reg_no, phone, email, whatsapp_number, default_consultation_fee,
        avg_consultation_minutes, max_daily_capacity, status, verified
      ) VALUES (
        ${u.id}, ${doctorCode}, ${slug}, ${fullName}, ${qualifications || null},
        ${speciality || 'General Physician'}, ${medicalRegNo || null}, ${phone || null}, ${cleanEmail},
        ${whatsappNumber || phone || null}, ${Number(consultationFee)}, ${Number(avgConsultationMinutes)},
        ${Number(maxDailyCapacity)}, 'active', TRUE
      )
      RETURNING *
    `;
    const [branch] = await sql`SELECT id, address FROM clinic_branches WHERE clinic_id = ${clinicId} ORDER BY is_primary DESC LIMIT 1`;
    await sql`
      INSERT INTO doctor_clinic_memberships (
        clinic_id, branch_id, doctor_id, consultation_address, consultation_fee,
        consultation_timings_json, available_days_json, whatsapp_number, booking_slug, token_prefix
      ) VALUES (
        ${clinicId}, ${branch?.id || null}, ${doctor.id}, ${branch?.address || null}, ${Number(consultationFee)},
        ${JSON.stringify(consultationTimings)}::jsonb, ${JSON.stringify(availableDays)}::jsonb,
        ${whatsappNumber || phone || null}, ${slug}, ${tokenPrefix}
      )
    `;
    await sql`
      INSERT INTO whatsapp_integrations (clinic_id, doctor_id, mode, display_phone_number, booking_slug, active, status)
      VALUES (${clinicId}, ${doctor.id}, 'doctor_dedicated', ${whatsappNumber || phone || '+919820000000'}, ${slug}, TRUE, 'mock_sandbox')
    `;
    await writeAuditLog(sql, {
      clinicId,
      userId: authUser.userId,
      actorRole: authUser.role,
      action: 'ADD_CLINIC_DOCTOR',
      entityType: 'doctor',
      entityId: doctor.id,
      updatedValue: { fullName, email: cleanEmail, slug },
      ipAddress: ip,
    });
    return res.status(201).json({ doctor, user: u, inviteToken, doctorRoute: `/doctor/${slug}` });
  }

  // POST /api/hc/clinic/staff
  if (subPath === '/clinic/staff' && req.method === 'POST') {
    if (!hasPermission(authUser, 'manage_staff')) {
      return res.status(403).json({ error: 'Permission denied: manage_staff required' });
    }
    const {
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
    if (!fullName || !email) {
      return res.status(400).json({ error: 'fullName and email are required' });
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
      action: 'ADD_CLINIC_STAFF',
      entityType: 'staff',
      entityId: st.id,
      updatedValue: { fullName, roleType, email: cleanEmail },
      ipAddress: ip,
    });
    return res.status(201).json({ staff: st, user: u, inviteToken });
  }

  // PATCH /api/hc/clinic/staff
  if (subPath === '/clinic/staff' && req.method === 'PATCH') {
    if (!hasPermission(authUser, 'manage_staff')) {
      return res.status(403).json({ error: 'Permission denied: manage_staff required' });
    }
    const { staffId, assignedDoctorIds, permissionsOverride, status } = req.body || {};
    if (!staffId) return res.status(400).json({ error: 'staffId is required' });
    if (assignedDoctorIds !== undefined) {
      await sql`
        UPDATE staff_clinic_memberships
        SET assigned_doctor_ids = ${JSON.stringify(assignedDoctorIds)}::jsonb, updated_at = NOW()
        WHERE clinic_id = ${clinicId} AND staff_id = ${staffId}
      `;
    }
    if (permissionsOverride !== undefined) {
      await sql`
        UPDATE staff_clinic_memberships
        SET permissions_override = ${JSON.stringify(permissionsOverride)}::jsonb, updated_at = NOW()
        WHERE clinic_id = ${clinicId} AND staff_id = ${staffId}
      `;
    }
    if (status) {
      await sql`UPDATE staff SET status = ${status}, updated_at = NOW() WHERE id = ${staffId}`;
      const [st] = await sql`SELECT user_id FROM staff WHERE id = ${staffId} LIMIT 1`;
      if (st) await sql`UPDATE hc_users SET status = ${status}, updated_at = NOW() WHERE id = ${st.user_id}`;
    }
    await writeAuditLog(sql, {
      clinicId,
      userId: authUser.userId,
      actorRole: authUser.role,
      action: 'UPDATE_CLINIC_STAFF',
      entityType: 'staff',
      entityId: staffId,
      updatedValue: { assignedDoctorIds, permissionsOverride, status },
      ipAddress: ip,
    });
    return res.status(200).json({ ok: true });
  }

  // PATCH /api/hc/clinic/whatsapp
  if (subPath === '/clinic/whatsapp' && req.method === 'PATCH') {
    if (!hasPermission(authUser, 'manage_clinic_settings')) {
      return res.status(403).json({ error: 'Permission denied' });
    }
    const { integrationId, displayPhoneNumber, phoneNumberId, wabaId, verifyToken, active } = req.body || {};
    if (!integrationId) return res.status(400).json({ error: 'integrationId is required' });
    const hasLiveToken = Boolean(process.env.WHATSAPP_ACCESS_TOKEN && phoneNumberId);
    const [updated] = await sql`
      UPDATE whatsapp_integrations
      SET display_phone_number = COALESCE(${displayPhoneNumber || null}, display_phone_number),
          phone_number_id = COALESCE(${phoneNumberId || null}, phone_number_id),
          waba_id = COALESCE(${wabaId || null}, waba_id),
          verify_token = COALESCE(${verifyToken || null}, verify_token),
          active = COALESCE(${active ?? null}, active),
          status = ${hasLiveToken ? 'connected' : 'mock_sandbox'},
          updated_at = NOW()
      WHERE id = ${integrationId} AND clinic_id = ${clinicId}
      RETURNING *
    `;
    return res.status(200).json({ integration: updated });
  }

  // GET /api/hc/clinic/notifications
  if (subPath === '/clinic/notifications' && req.method === 'GET') {
    const rows = await sql`
      SELECT * FROM notifications
      WHERE clinic_id = ${clinicId} AND (user_id IS NULL OR user_id = ${authUser.userId})
      ORDER BY created_at DESC LIMIT 50
    `;
    return res.status(200).json({ notifications: rows });
  }

  // POST /api/hc/clinic/notifications/read
  if (subPath === '/clinic/notifications/read' && req.method === 'POST') {
    const { notificationId } = req.body || {};
    if (notificationId) {
      await sql`UPDATE notifications SET status = 'read' WHERE id = ${notificationId} AND clinic_id = ${clinicId}`;
    } else {
      await sql`UPDATE notifications SET status = 'read' WHERE clinic_id = ${clinicId} AND user_id = ${authUser.userId}`;
    }
    return res.status(200).json({ ok: true });
  }

  // GET/POST /api/hc/clinic/branches (Phase 6 Multi-Branch Support)
  if (subPath === '/clinic/branches' && req.method === 'GET') {
    const branches = await sql`SELECT * FROM clinic_branches WHERE clinic_id = ${clinicId} ORDER BY is_primary DESC, created_at ASC`;
    return res.status(200).json({ branches });
  }

  if (subPath === '/clinic/branches' && req.method === 'POST') {
    if (!hasPermission(authUser, 'manage_clinic_settings')) {
      return res.status(403).json({ error: 'Permission denied' });
    }
    const { name, code, address, city = 'Mumbai', phone } = req.body || {};
    if (!name) return res.status(400).json({ error: 'Branch name is required' });
    const branchCode = code || `BR-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    const [branch] = await sql`
      INSERT INTO clinic_branches (clinic_id, name, code, address, city, phone, is_primary)
      VALUES (${clinicId}, ${name}, ${branchCode}, ${address || null}, ${city}, ${phone || null}, FALSE)
      RETURNING *
    `;
    await writeAuditLog(sql, {
      clinicId,
      userId: authUser.userId,
      actorRole: authUser.role,
      action: 'CREATE_BRANCH',
      entityType: 'clinic_branch',
      entityId: branch.id,
      updatedValue: { name, code: branchCode, city },
      ipAddress: ip,
    });
    return res.status(201).json({ branch });
  }

  // GET /api/hc/clinic/audit-logs
  if (subPath === '/clinic/audit-logs' && req.method === 'GET') {
    const rows = await sql`
      SELECT al.*, u.full_name AS actor_name, u.email AS actor_email
      FROM audit_logs al
      LEFT JOIN hc_users u ON u.id = al.user_id
      WHERE al.clinic_id = ${clinicId}
      ORDER BY al.created_at DESC
      LIMIT 100
    `;
    return res.status(200).json({ auditLogs: rows });
  }

  return null;
}
