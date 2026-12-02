import crypto from 'crypto';
import { isProductionEnv } from './env.js';

export function isRazorpayConfigured() {
  return Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET);
}

export async function createGatewayOrder({ amountInr, receipt, notes = {} }) {
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  const amountPaise = Math.round(Number(amountInr) * 100);

  if (keyId && keySecret) {
    const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
    const resp = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        amount: amountPaise,
        currency: 'INR',
        receipt,
        notes,
      }),
    });
    const json = await resp.json();
    if (!resp.ok) {
      throw new Error(json?.error?.description || 'Razorpay order creation failed');
    }
    return {
      mode: String(keyId).startsWith('rzp_live_') ? 'razorpay_live' : 'razorpay_test',
      keyId,
      order: json,
    };
  }

  if (isProductionEnv()) {
    throw new Error('Razorpay credentials are not configured in production');
  }

  return {
    mode: 'sandbox',
    keyId: 'rzp_test_sandbox',
    order: {
      id: `order_sbx_${Date.now()}`,
      amount: amountPaise,
      currency: 'INR',
      receipt,
      status: 'created',
    },
  };
}

export function verifyGatewaySignature({ orderId, paymentId, signature }) {
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!keySecret) {
    if (isProductionEnv()) return false;
    return String(orderId || '').startsWith('order_sbx_');
  }
  if (!orderId || !paymentId || !signature) return false;
  const expected = crypto
    .createHmac('sha256', keySecret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');
  const a = Buffer.from(String(expected));
  const b = Buffer.from(String(signature));
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function verifyRazorpayWebhookSignature(rawBody, signature) {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!secret || !signature) return false;
  const expected = crypto
    .createHmac('sha256', secret)
    .update(typeof rawBody === 'string' ? rawBody : JSON.stringify(rawBody || {}))
    .digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(String(signature));
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
