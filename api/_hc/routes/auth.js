import { getHcDb } from '../db.js';
import {
  verifyPassword,
  hashPassword,
  signHcToken,
  getHcAuthUser,
  getEffectivePermissions,
  generateNumericOtp,
  generateSecureToken,
  hashOtp,
  verifyAndConsumeOtp,
  checkRateLimit,
  getClientIp,
  writeAuditLog,
} from '../auth.js';
import { isProductionEnv } from '../env.js';
import { ensureSeedData } from '../seed.js';

async function loadUserContext(sql, userRow) {
  let doctorProfile = null;
  let doctorMemberships = [];
  let staffProfile = null;
  let staffMemberships = [];
  let primaryClinicId = null;
  let permissionsOverride = {};

  if (userRow.role === 'doctor') {
    const docs = await sql`SELECT * FROM doctors WHERE user_id = ${userRow.id} AND deleted_at IS NULL LIMIT 1`;
    if (docs[0]) {
      doctorProfile = docs[0];
      doctorMemberships = await sql`
        SELECT dcm.*, c.name AS clinic_name, c.slug AS clinic_slug, c.clinic_type, c.address AS clinic_address
        FROM doctor_clinic_memberships dcm
        JOIN clinics c ON c.id = dcm.clinic_id
        WHERE dcm.doctor_id = ${docs[0].id} AND dcm.status = 'active'
      `;
      primaryClinicId = doctorMemberships[0]?.clinic_id || null;
    }
  } else if (['clinic_admin', 'receptionist', 'operations_staff'].includes(userRow.role)) {
    const staffRows = await sql`SELECT * FROM staff WHERE user_id = ${userRow.id} AND deleted_at IS NULL LIMIT 1`;
    if (staffRows[0]) {
      staffProfile = staffRows[0];
      staffMemberships = await sql`
        SELECT scm.*, c.name AS clinic_name, c.slug AS clinic_slug, c.clinic_type, c.address AS clinic_address
        FROM staff_clinic_memberships scm
        JOIN clinics c ON c.id = scm.clinic_id
        WHERE scm.staff_id = ${staffRows[0].id} AND scm.status = 'active'
      `;
      primaryClinicId = staffMemberships[0]?.clinic_id || null;
      permissionsOverride = staffMemberships[0]?.permissions_override || {};
    }
  }

  const clinicIds = [
    ...doctorMemberships.map((m) => m.clinic_id),
    ...staffMemberships.map((m) => m.clinic_id),
  ];
  const permissions = getEffectivePermissions(userRow.role, permissionsOverride);

  return {
    user: {
      id: userRow.id,
      email: userRow.email,
      phone: userRow.phone,
      full_name: userRow.full_name,
      role: userRow.role,
      status: userRow.status,
      verified: userRow.verified,
      mfa_enabled: userRow.mfa_enabled,
      primary_clinic_id: primaryClinicId,
      clinic_ids: [...new Set(clinicIds)],
      doctor_id: doctorProfile?.id || null,
      doctor_slug: doctorProfile?.slug || null,
      staff_id: staffProfile?.id || null,
      permissions,
    },
    doctorProfile,
    doctorMemberships,
    staffProfile,
    staffMemberships,
  };
}

export default async function authRoutes(req, res, subPath) {
  const { sql } = await getHcDb();
  const ip = getClientIp(req);

  // GET /api/hc/auth/bootstrap-status
  if (subPath === '/auth/bootstrap-status' && req.method === 'GET') {
    const [cntRow] = await sql`SELECT COUNT(*) AS cnt FROM hc_users`;
    const [demoRow] = await sql`SELECT EXISTS(SELECT 1 FROM hc_users WHERE email = 'superadmin@clinicos.in') AS has_demo`;
    const initialized = Number(cntRow?.cnt || 0) > 0;
    return res.status(200).json({
      initialized,
      demoAvailable: Boolean(demoRow?.has_demo),
    });
  }

  // POST /api/hc/auth/bootstrap (strictly one-time only when hc_users has 0 rows)
  if (subPath === '/auth/bootstrap' && req.method === 'POST') {
    const rl = checkRateLimit(`bootstrap:${ip}`, 10, 60_000);
    if (!rl.allowed) return res.status(429).json({ error: 'Too many setup attempts' });

    const [cntRow] = await sql`SELECT COUNT(*) AS cnt FROM hc_users`;
    if (Number(cntRow?.cnt || 0) > 0) {
      return res.status(403).json({ error: 'Platform is already initialised. Use normal sign-in.' });
    }

    const { mode = 'admin', fullName, email, password } = req.body || {};
    if (mode === 'demo') {
      const seeded = await ensureSeedData(sql);
      return res.status(201).json({
        ok: true,
        mode: 'demo',
        message: 'Fictional Mumbai demo clinic & accounts loaded. Password: Clinic@2026',
        ...seeded,
      });
    }

    if (!fullName || !email || !password || String(password).length < 8) {
      return res.status(400).json({ error: 'fullName, valid email, and password (min 8 chars) are required' });
    }
    const cleanEmail = String(email).trim().toLowerCase();
    const [u] = await sql`
      INSERT INTO hc_users (email, password_hash, full_name, role, status, verified)
      VALUES (${cleanEmail}, ${hashPassword(password)}, ${fullName.trim()}, 'super_admin', 'active', TRUE)
      RETURNING id, email, full_name, role
    `;
    await writeAuditLog(sql, {
      userId: u.id,
      actorRole: 'super_admin',
      action: 'BOOTSTRAP_SUPER_ADMIN',
      entityType: 'hc_user',
      entityId: u.id,
      ipAddress: ip,
    });
    return res.status(201).json({ ok: true, mode: 'admin', user: u });
  }

  // POST /api/hc/auth/login
  if (subPath === '/auth/login' && req.method === 'POST') {
    const rl = checkRateLimit(`login:${ip}`, 30, 60_000);
    if (!rl.allowed) return res.status(429).json({ error: 'Too many login attempts. Please wait.' });

    const { email, password, mfaCode } = req.body || {};
    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }
    const cleanEmail = String(email).trim().toLowerCase();
    const rows = await sql`SELECT * FROM hc_users WHERE email = ${cleanEmail} AND deleted_at IS NULL LIMIT 1`;
    const u = rows[0];
    if (!u || !u.password_hash || !verifyPassword(password, u.password_hash)) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }
    if (u.status !== 'active') {
      return res.status(403).json({ error: `Account is ${u.status}. Please activate or contact administrator.` });
    }

    if (u.mfa_enabled) {
      if (!mfaCode) {
        const otp = generateNumericOtp(6);
        const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
        await sql`
          INSERT INTO otp_verifications (subject_type, subject_id, phone, otp_hash, demo_otp_preview, expires_at)
          VALUES ('staff_mfa', ${u.id}, ${u.phone || u.email}, ${hashOtp(otp)}, ${isProductionEnv() ? null : otp}, ${expiresAt})
        `;
        return res.status(200).json({
          mfaRequired: true,
          message: 'MFA verification code sent.',
          demoOtpPreview: !isProductionEnv() ? otp : undefined,
        });
      }
      const mfaCheck = await verifyAndConsumeOtp(sql, {
        subjectType: 'staff_mfa',
        subjectId: u.id,
        otp: mfaCode,
        maxAttempts: 5,
      });
      if (!mfaCheck.ok) return res.status(mfaCheck.status).json({ error: mfaCheck.error });
    }

    await sql`UPDATE hc_users SET last_login_at = NOW(), updated_at = NOW() WHERE id = ${u.id}`;
    const ctx = await loadUserContext(sql, u);
    const token = signHcToken({
      userId: ctx.user.id,
      email: ctx.user.email,
      fullName: ctx.user.full_name,
      role: ctx.user.role,
      primaryClinicId: ctx.user.primary_clinic_id,
      clinicIds: ctx.user.clinic_ids,
      doctorId: ctx.user.doctor_id,
      doctorSlug: ctx.user.doctor_slug,
      staffId: ctx.user.staff_id,
      permissions: ctx.user.permissions,
    });

    await writeAuditLog(sql, {
      clinicId: ctx.user.primary_clinic_id,
      userId: u.id,
      actorRole: u.role,
      action: 'LOGIN',
      entityType: 'hc_user',
      entityId: u.id,
      ipAddress: ip,
    });

    return res.status(200).json({ token, ...ctx });
  }

  // POST /api/hc/auth/activate
  if (subPath === '/auth/activate' && req.method === 'POST') {
    const rl = checkRateLimit(`activate:${ip}`, 15, 60_000);
    if (!rl.allowed) return res.status(429).json({ error: 'Too many requests' });
    const { inviteToken, password, enableMfa } = req.body || {};
    if (!inviteToken || !password || String(password).length < 8) {
      return res.status(400).json({ error: 'Valid invite token and password (min 8 chars) are required' });
    }
    const rows = await sql`
      SELECT * FROM hc_users
      WHERE invite_token = ${inviteToken} AND invite_expires_at > NOW() AND deleted_at IS NULL
      LIMIT 1
    `;
    const u = rows[0];
    if (!u) return res.status(400).json({ error: 'Invalid or expired activation token' });

    const pwHash = hashPassword(password);
    await sql`
      UPDATE hc_users
      SET password_hash = ${pwHash}, status = 'active', verified = TRUE,
          mfa_enabled = ${Boolean(enableMfa)}, invite_token = NULL, invite_expires_at = NULL, updated_at = NOW()
      WHERE id = ${u.id}
    `;
    await writeAuditLog(sql, {
      userId: u.id,
      actorRole: u.role,
      action: 'ACTIVATE_ACCOUNT',
      entityType: 'hc_user',
      entityId: u.id,
      ipAddress: ip,
    });
    return res.status(200).json({ ok: true, email: u.email, message: 'Account activated. You may now log in.' });
  }

  // POST /api/hc/auth/forgot-password
  if (subPath === '/auth/forgot-password' && req.method === 'POST') {
    const rl = checkRateLimit(`forgot:${ip}`, 10, 60_000);
    if (!rl.allowed) return res.status(429).json({ error: 'Too many password recovery attempts' });
    const { email } = req.body || {};
    if (!email) return res.status(400).json({ error: 'Email is required' });
    const cleanEmail = String(email).trim().toLowerCase();
    const rows = await sql`SELECT id, role FROM hc_users WHERE email = ${cleanEmail} AND deleted_at IS NULL LIMIT 1`;
    if (rows[0]) {
      const resetToken = generateSecureToken(16);
      const expiresAt = new Date(Date.now() + 60 * 60_000).toISOString();
      await sql`
        UPDATE hc_users SET reset_token = ${resetToken}, reset_expires_at = ${expiresAt}, updated_at = NOW()
        WHERE id = ${rows[0].id}
      `;
      return res.status(200).json({
        ok: true,
        message: 'Password recovery instructions generated.',
        demoResetToken: !isProductionEnv() ? resetToken : undefined,
      });
    }
    return res.status(200).json({ ok: true, message: 'If that email exists, recovery instructions were sent.' });
  }

  // POST /api/hc/auth/reset-password
  if (subPath === '/auth/reset-password' && req.method === 'POST') {
    const rl = checkRateLimit(`reset:${ip}`, 10, 60_000);
    if (!rl.allowed) return res.status(429).json({ error: 'Too many password reset attempts' });
    const { resetToken, newPassword } = req.body || {};
    if (!resetToken || !newPassword || String(newPassword).length < 8) {
      return res.status(400).json({ error: 'Valid resetToken and newPassword (min 8 chars) required' });
    }
    const rows = await sql`
      SELECT id, role FROM hc_users
      WHERE reset_token = ${resetToken} AND reset_expires_at > NOW() AND deleted_at IS NULL
      LIMIT 1
    `;
    if (!rows[0]) return res.status(400).json({ error: 'Invalid or expired reset token' });
    await sql`
      UPDATE hc_users SET password_hash = ${hashPassword(newPassword)}, reset_token = NULL, reset_expires_at = NULL, updated_at = NOW()
      WHERE id = ${rows[0].id}
    `;
    await writeAuditLog(sql, {
      userId: rows[0].id,
      actorRole: rows[0].role,
      action: 'RESET_PASSWORD',
      entityType: 'hc_user',
      entityId: rows[0].id,
      ipAddress: ip,
    });
    return res.status(200).json({ ok: true, message: 'Password updated successfully' });
  }

  // POST /api/hc/auth/mfa
  if (subPath === '/auth/mfa' && req.method === 'POST') {
    const authUser = getHcAuthUser(req);
    if (!authUser) return res.status(401).json({ error: 'Unauthorised' });
    const { enabled } = req.body || {};
    await sql`UPDATE hc_users SET mfa_enabled = ${Boolean(enabled)}, updated_at = NOW() WHERE id = ${authUser.userId}`;
    await writeAuditLog(sql, {
      clinicId: authUser.primaryClinicId,
      userId: authUser.userId,
      actorRole: authUser.role,
      action: enabled ? 'ENABLE_MFA' : 'DISABLE_MFA',
      entityType: 'hc_user',
      entityId: authUser.userId,
      ipAddress: ip,
    });
    return res.status(200).json({ ok: true, mfa_enabled: Boolean(enabled) });
  }

  // GET /api/hc/auth/me
  if (subPath === '/auth/me' && req.method === 'GET') {
    const authUser = getHcAuthUser(req);
    if (!authUser) return res.status(401).json({ error: 'Unauthorised' });
    const rows = await sql`SELECT * FROM hc_users WHERE id = ${authUser.userId} AND deleted_at IS NULL LIMIT 1`;
    if (!rows[0]) return res.status(404).json({ error: 'User not found' });
    const ctx = await loadUserContext(sql, rows[0]);
    return res.status(200).json(ctx);
  }

  return null;
}
