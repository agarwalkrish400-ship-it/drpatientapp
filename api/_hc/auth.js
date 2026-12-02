import crypto from 'crypto';
import { isProductionEnv } from './env.js';

const DEV_FALLBACK_SECRET = '25d501ba34270a9318fb2c8288efe7909ea2fc222cd265831f415974402a5529';

export function getJwtSecret() {
  const configured = process.env.HC_JWT_SECRET || process.env.JWT_SECRET;
  if (configured && configured.length >= 24) return configured;
  if (isProductionEnv()) {
    throw new Error('Security Error: HC_JWT_SECRET must be configured in production');
  }
  return DEV_FALLBACK_SECRET;
}

function b64url(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=/g, '');
}

function b64urlDec(str) {
  let s = str.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return Buffer.from(s, 'base64').toString('utf8');
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, key] = storedHash.split(':');
  const derived = crypto.scryptSync(String(password), salt, 64);
  const keyBuf = Buffer.from(key, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

export function hashOtp(otp) {
  return crypto.createHmac('sha256', getJwtSecret()).update(String(otp)).digest('hex');
}

export function generateNumericOtp(digits = 6) {
  const min = Math.pow(10, digits - 1);
  const max = Math.pow(10, digits) - 1;
  return String(crypto.randomInt(min, max + 1));
}

export function generateSecureToken(bytes = 24) {
  return crypto.randomBytes(bytes).toString('hex');
}

export async function enforceOtpResendCooldown(sql, { subjectType, subjectId, cooldownSeconds = 30 }) {
  const recent = await sql`
    SELECT created_at FROM otp_verifications
    WHERE subject_type = ${subjectType} AND subject_id = ${String(subjectId)}
      AND created_at > NOW() - (${cooldownSeconds} * INTERVAL '1 second')
    ORDER BY created_at DESC LIMIT 1
  `;
  if (recent[0]) {
    return { allowed: false, retryAfterSeconds: cooldownSeconds };
  }
  return { allowed: true };
}

export async function verifyAndConsumeOtp(sql, { subjectType, subjectId, otp, maxAttempts = 5 }) {
  const rows = await sql`
    SELECT * FROM otp_verifications
    WHERE subject_type = ${subjectType} AND subject_id = ${String(subjectId)}
      AND verified_at IS NULL AND expires_at > NOW()
    ORDER BY created_at DESC LIMIT 1
  `;
  const rec = rows[0];
  if (!rec) {
    return { ok: false, status: 401, error: 'Invalid or expired OTP' };
  }
  if (Number(rec.attempts || 0) >= maxAttempts) {
    return { ok: false, status: 429, error: 'Maximum OTP verification attempts exceeded. Please request a new OTP.' };
  }

  const providedHash = Buffer.from(hashOtp(String(otp).trim()), 'hex');
  const storedHash = Buffer.from(rec.otp_hash, 'hex');
  const matches = providedHash.length === storedHash.length && crypto.timingSafeEqual(providedHash, storedHash);

  if (!matches) {
    await sql`UPDATE otp_verifications SET attempts = attempts + 1 WHERE id = ${rec.id}`;
    return {
      ok: false,
      status: 401,
      error: `Invalid OTP (${Math.max(0, maxAttempts - Number(rec.attempts || 0) - 1)} attempt(s) remaining)`,
    };
  }

  await sql`UPDATE otp_verifications SET verified_at = NOW() WHERE id = ${rec.id}`;
  return { ok: true, record: rec };
}

export function signHcToken(payload, ttlMs = 7 * 24 * 60 * 60 * 1000) {
  const secret = getJwtSecret();
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(
    JSON.stringify({
      ...payload,
      iat: Date.now(),
      exp: Date.now() + ttlMs,
    })
  );
  const sig = crypto
    .createHmac('sha256', secret)
    .update(`${header}.${body}`)
    .digest('base64url');
  return `${header}.${body}.${sig}`;
}

export function verifyHcToken(token) {
  try {
    const secret = getJwtSecret();
    if (!token || typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [header, body, sig] = parts;
    const expected = crypto
      .createHmac('sha256', secret)
      .update(`${header}.${body}`)
      .digest('base64url');
    if (sig.length !== expected.length) return null;
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
    const payload = JSON.parse(b64urlDec(body));
    if (payload.exp && Date.now() > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

export function getHcAuthUser(req) {
  const auth = req.headers?.authorization || '';
  if (!auth.startsWith('Bearer ')) return null;
  const payload = verifyHcToken(auth.slice(7));
  if (!payload || !payload.userId || !payload.role) return null;
  return payload;
}

export const ROLE_PERMISSIONS = {
  super_admin: [
    'manage_platform',
    'manage_clinics',
    'manage_doctors',
    'manage_staff',
    'view_platform_usage',
    'view_audit_logs',
  ],
  clinic_admin: [
    'manage_clinic_settings',
    'manage_doctors',
    'manage_staff',
    'view_appointments',
    'register_patients',
    'edit_patient_contact',
    'add_walkins',
    'generate_tokens',
    'update_queue',
    'manage_timetable',
    'manage_billing',
    'manage_inventory',
    'manage_procurement',
    'manage_expenses',
    'manage_tasks',
    'view_reports',
    'view_audit_logs',
    'upload_reports',
    'upload_prescriptions',
  ],
  doctor: [
    'view_appointments',
    'register_patients',
    'edit_patient_contact',
    'add_walkins',
    'generate_tokens',
    'update_queue',
    'view_medical_history',
    'upload_reports',
    'add_consultation_notes',
    'upload_prescriptions',
    'manage_timetable',
    'manage_tasks',
    'view_reports',
    'request_consent',
  ],
  receptionist: [
    'view_appointments',
    'register_patients',
    'edit_patient_contact',
    'add_walkins',
    'generate_tokens',
    'update_queue',
    'upload_reports',
    'upload_prescriptions',
    'manage_timetable',
    'manage_billing',
    'manage_tasks',
  ],
  operations_staff: [
    'manage_inventory',
    'manage_procurement',
    'manage_expenses',
    'manage_tasks',
    'view_reports',
  ],
};

export function getEffectivePermissions(role, overrides = null) {
  const base = new Set(ROLE_PERMISSIONS[role] || []);
  if (overrides && typeof overrides === 'object') {
    for (const [k, v] of Object.entries(overrides)) {
      if (v === true) base.add(k);
      else if (v === false) base.delete(k);
    }
  }
  return Array.from(base);
}

export function hasPermission(authUser, permission) {
  if (!authUser) return false;
  if (authUser.role === 'super_admin' && ROLE_PERMISSIONS.super_admin.includes(permission)) {
    return true;
  }
  const perms = Array.isArray(authUser.permissions)
    ? authUser.permissions
    : getEffectivePermissions(authUser.role, authUser.permissionsOverride);
  return perms.includes(permission);
}

const _rateBuckets = new Map();
export function checkRateLimit(key, limit = 60, windowMs = 60_000) {
  const now = Date.now();
  const bucket = _rateBuckets.get(key) || [];
  const recent = bucket.filter((ts) => now - ts < windowMs);
  if (recent.length >= limit) {
    _rateBuckets.set(key, recent);
    return { allowed: false, remaining: 0 };
  }
  recent.push(now);
  _rateBuckets.set(key, recent);
  return { allowed: true, remaining: limit - recent.length };
}

export function resetRateLimitsForTests() {
  _rateBuckets.clear();
}

export function getClientIp(req) {
  return (
    req.headers?.['x-forwarded-for']?.split(',')[0]?.trim() ||
    req.socket?.remoteAddress ||
    'local'
  );
}

export async function writeAuditLog(
  sql,
  {
    clinicId = null,
    userId = null,
    actorRole = 'system',
    action,
    entityType,
    entityId = null,
    patientId = null,
    appointmentId = null,
    previousValue = null,
    updatedValue = null,
    ipAddress = null,
  }
) {
  try {
    await sql`
      INSERT INTO audit_logs (
        clinic_id, user_id, actor_role, action, entity_type, entity_id,
        patient_id, appointment_id, previous_value_json, updated_value_json, ip_address
      ) VALUES (
        ${clinicId}, ${userId}, ${actorRole}, ${action}, ${entityType}, ${entityId ? String(entityId) : null},
        ${patientId}, ${appointmentId},
        ${previousValue ? JSON.stringify(previousValue) : null}::jsonb,
        ${updatedValue ? JSON.stringify(updatedValue) : null}::jsonb,
        ${ipAddress}
      )
    `;
  } catch (err) {
    console.error('[AuditLog Error]', err.message);
  }
}
