import { isValidPgUrl, resolvePostgresUrl } from './db.js';

export function getRuntimeEnv() {
  const vercelEnv = process.env.VERCEL_ENV;
  const nodeEnv = process.env.NODE_ENV;
  if (vercelEnv === 'production' || (nodeEnv === 'production' && vercelEnv !== 'preview')) {
    return 'production';
  }
  if (vercelEnv === 'preview' || nodeEnv === 'staging') return 'staging';
  if (nodeEnv === 'test') return 'test';
  return 'development';
}

export function isProductionEnv() {
  return getRuntimeEnv() === 'production';
}

export function validateEnvironment() {
  const envName = getRuntimeEnv();
  const pgUrl = resolvePostgresUrl();
  const hasDb = Boolean(pgUrl && isValidPgUrl(pgUrl));
  const hasJwtSecret = Boolean(process.env.HC_JWT_SECRET && process.env.HC_JWT_SECRET.length >= 24);
  const hasCloudinary = Boolean(
    process.env.CLOUDINARY_CLOUD_NAME &&
      process.env.CLOUDINARY_API_KEY &&
      process.env.CLOUDINARY_API_SECRET
  );
  const hasMsg91 = Boolean(process.env.MSG91_AUTH_KEY && process.env.MSG91_TEMPLATE_ID);
  const hasWhatsApp = Boolean(
    process.env.WHATSAPP_ACCESS_TOKEN &&
      process.env.WHATSAPP_PHONE_NUMBER_ID &&
      process.env.WHATSAPP_VERIFY_TOKEN &&
      process.env.WHATSAPP_APP_SECRET
  );
  const hasRazorpay = Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET);
  const hasRazorpayWebhook = Boolean(process.env.RAZORPAY_WEBHOOK_SECRET);
  const hasOcr = Boolean(process.env.OCR_SPACE_API_KEY);

  const missingRequiredInProd = [];
  if (!hasDb) missingRequiredInProd.push('DATABASE_URL');
  if (!hasJwtSecret) missingRequiredInProd.push('HC_JWT_SECRET');
  if (!hasCloudinary) missingRequiredInProd.push('CLOUDINARY_CLOUD_NAME/API_KEY/API_SECRET');
  if (!hasWhatsApp) missingRequiredInProd.push('WHATSAPP_ACCESS_TOKEN/PHONE_NUMBER_ID/VERIFY_TOKEN/APP_SECRET');
  if (!hasMsg91) missingRequiredInProd.push('MSG91_AUTH_KEY/TEMPLATE_ID');
  if (!hasRazorpay) missingRequiredInProd.push('RAZORPAY_KEY_ID/KEY_SECRET');

  return {
    environment: envName,
    integrations: {
      database: hasDb ? 'neon_postgres' : envName === 'production' ? 'missing_required' : 'local_pglite_dev',
      jwtSecret: hasJwtSecret ? 'configured' : envName === 'production' ? 'missing_required' : 'dev_fallback',
      cloudinary: hasCloudinary ? 'configured' : envName === 'production' ? 'disabled_missing_credentials' : 'dev_inline_mock',
      msg91: hasMsg91 ? 'configured' : 'pending_credentials_mock',
      whatsapp: hasWhatsApp ? 'live_cloud_api' : 'pending_credentials',
      razorpay: hasRazorpay
        ? String(process.env.RAZORPAY_KEY_ID || '').startsWith('rzp_live_')
          ? 'live_mode'
          : 'test_mode'
        : 'pending_credentials_sandbox',
      razorpayWebhook: hasRazorpayWebhook ? 'configured' : 'pending_credentials',
      ocrSpace: hasOcr ? 'configured' : 'local_stub',
    },
    missingRequiredInProd,
    pilotReady: missingRequiredInProd.length === 0,
  };
}
