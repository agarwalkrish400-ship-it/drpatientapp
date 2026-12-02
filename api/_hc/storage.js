import crypto from 'crypto';
import { getJwtSecret } from './auth.js';
import { isProductionEnv } from './env.js';

export const ALLOWED_MEDICAL_MIMES = new Set(['application/pdf', 'image/jpeg', 'image/png']);
export const ALLOWED_MEDICAL_EXTS = new Set(['.pdf', '.jpg', '.jpeg', '.png']);
export const MAX_MEDICAL_FILE_BYTES = 10 * 1024 * 1024; // 10 MB max
export const MAX_INLINE_DEV_BYTES = 3 * 1024 * 1024; // 3 MB dev inline cap

export function isCloudinaryConfigured() {
  return Boolean(
    process.env.CLOUDINARY_CLOUD_NAME &&
      process.env.CLOUDINARY_API_KEY &&
      process.env.CLOUDINARY_API_SECRET
  );
}

export function validateMedicalUpload({ fileName, fileMime, fileSize, storageKey, fileDataUrl }) {
  const cleanName = String(fileName || '').trim();
  const dotIdx = cleanName.lastIndexOf('.');
  const ext = dotIdx >= 0 ? cleanName.slice(dotIdx).toLowerCase() : '';
  const mime = String(fileMime || '').trim().toLowerCase();

  if (!cleanName || !ALLOWED_MEDICAL_EXTS.has(ext)) {
    return { ok: false, status: 400, error: 'Unsupported file extension. Allowed: .pdf, .jpg, .jpeg, .png' };
  }
  if (!ALLOWED_MEDICAL_MIMES.has(mime)) {
    return { ok: false, status: 400, error: 'Unsupported MIME type. Allowed: application/pdf, image/jpeg, image/png' };
  }
  if (Number(fileSize || 0) > MAX_MEDICAL_FILE_BYTES) {
    return { ok: false, status: 413, error: 'File exceeds maximum allowed size of 10 MB' };
  }
  if (fileDataUrl && Buffer.byteLength(String(fileDataUrl), 'utf8') > MAX_INLINE_DEV_BYTES * 1.4) {
    return { ok: false, status: 413, error: 'Inline upload payload exceeds 3 MB limit' };
  }

  // CRITICAL: Never silently store real patient medical documents inline in Postgres in production
  if (isProductionEnv() && !isCloudinaryConfigured()) {
    return {
      ok: false,
      status: 503,
      error: 'Medical document uploads are disabled in production until Cloudinary private storage is configured.',
    };
  }
  if (isProductionEnv() && isCloudinaryConfigured() && !storageKey) {
    return {
      ok: false,
      status: 400,
      error: 'Production uploads must be stored in private Cloudinary object storage (storageKey required).',
    };
  }
  return { ok: true };
}

export function getCloudinaryUploadSignature({ clinicId, patientId }) {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
  const apiKey = process.env.CLOUDINARY_API_KEY;
  const apiSecret = process.env.CLOUDINARY_API_SECRET;
  if (!cloudName || !apiKey || !apiSecret) {
    if (isProductionEnv()) {
      return {
        configured: false,
        mode: 'disabled_missing_credentials',
        error: 'Private Cloudinary storage is not configured in production.',
      };
    }
    return { configured: false, mode: 'dev_inline_mock' };
  }
  const timestamp = Math.round(Date.now() / 1000);
  const folder = `clinicos/${clinicId}/patients/${patientId}`;
  // Cloudinary signs parameters sorted alphabetically with SHA-1 by default
  const paramsToSign = `folder=${folder}&timestamp=${timestamp}&type=authenticated`;
  const signature = crypto
    .createHash('sha1')
    .update(`${paramsToSign}${apiSecret}`)
    .digest('hex');
  return {
    configured: true,
    mode: 'cloudinary_authenticated',
    uploadUrl: `https://api.cloudinary.com/v1_1/${cloudName}/auto/upload`,
    apiKey,
    timestamp,
    signature,
    folder,
    type: 'authenticated',
  };
}

export function getCloudinarySignedDownloadUrl(storageKey, expiresInSec = 900) {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
  const apiSecret = process.env.CLOUDINARY_API_SECRET;
  if (!cloudName || !apiSecret || !storageKey) return null;
  const exp = Math.round(Date.now() / 1000) + expiresInSec;
  const toSign = `public_id=${storageKey}&timestamp=${exp}${apiSecret}`;
  const sig = crypto.createHash('sha1').update(toSign).digest('hex');
  return `https://res.cloudinary.com/${cloudName}/image/authenticated/s--${sig.slice(0, 8)}--/${encodeURIComponent(storageKey)}?timestamp=${exp}`;
}

export function signDocumentDownloadToken({ documentId, clinicId, patientId, userId = null, ttlMs = 10 * 60_000 }) {
  const exp = Date.now() + ttlMs;
  const jti = crypto.randomBytes(12).toString('hex');
  const payload = JSON.stringify({ documentId, clinicId, patientId, userId, jti, exp });
  const encoded = Buffer.from(payload).toString('base64url');
  const sig = crypto.createHmac('sha256', getJwtSecret()).update(encoded).digest('base64url');
  return { token: `${encoded}.${sig}`, exp, jti };
}

export function verifyDocumentDownloadToken(token) {
  try {
    const [encoded, sig] = String(token || '').split('.');
    if (!encoded || !sig) return null;
    const expected = crypto.createHmac('sha256', getJwtSecret()).update(encoded).digest('base64url');
    if (sig.length !== expected.length) return null;
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
    const data = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!data.documentId || !data.clinicId || !data.patientId || !data.jti) return null;
    if (Date.now() > Number(data.exp)) return null;
    return data;
  } catch {
    return null;
  }
}
