export const config = { maxDuration: 30, api: { bodyParser: { sizeLimit: '10mb' } } };

import { setCorsHeaders } from './_auth.js';

import adminAuth from './_routes/admin_auth.js';
import adminOverview from './_routes/admin_overview.js';
import adminRedemptions from './_routes/admin_redemptions.js';
import adminTelemetry from './_routes/admin_telemetry.js';
import adminTransactions from './_routes/admin_transactions.js';
import adminUsers from './_routes/admin_users.js';
import adminExport from './_routes/admin_export.js';
import adminExportXlsx from './_routes/admin_export_xlsx.js';
import adminScreenshot from './_routes/admin_screenshot.js';
import adminBatchUpdateNotes from './_routes/admin_batch_update_notes.js';

import rewardsIndex from './_routes/rewards_index.js';
import rewardsClaim from './_routes/rewards_claim.js';
import rewardsManage from './_routes/rewards_manage.js';

import usersRegister from './_routes/users_register.js';
import usersLogin from './_routes/users_login.js';
import usersMe from './_routes/users_me.js';

import transactionsIndex from './_routes/transactions_index.js';
import transactionsNote from './_routes/transactions_note.js';

import telemetryLog from './_routes/telemetry_log.js';
import ocrHandler from './_routes/ocr.js';
import uploadHandler from './_routes/upload.js';
import leaderboardHandler from './_routes/leaderboard.js';
import schemaHandler from './_routes/schema.js';
import hcHandler from './_hc/index.js';

function getPathname(req) {
  let p = req.headers['x-matched-path'] || req.headers['x-forwarded-uri'] || req.headers['x-original-uri'] || req.url || '/';
  if (req.url && req.url.startsWith('/api/') && !req.url.startsWith('/api/index.js')) {
    p = req.url;
  }
  try {
    const u = new URL(p, `http://${req.headers.host || 'localhost'}`);
    return u.pathname.replace(/\/$/, '').toLowerCase();
  } catch (e) {
    return p.split('?')[0].replace(/\/$/, '').toLowerCase();
  }
}

function hasLocalDb() {
  return !!(
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    process.env.POSTGRES_PRISMA_URL ||
    process.env.POSTGRES_URL_NON_POOLING ||
    process.env.STORAGE_POSTGRES_URL ||
    process.env.STORAGE_DATABASE_URL ||
    process.env.NEON_DATABASE_URL ||
    Object.keys(process.env).find(k => 
      (k.toUpperCase().includes('DATABASE_URL') || k.toUpperCase().includes('POSTGRES_URL') || k.toUpperCase().includes('POSTGRES')) &&
      typeof process.env[k] === 'string' &&
      (process.env[k].startsWith('postgres://') || process.env[k].startsWith('postgresql://'))
    )
  );
}

export default async function handler(req, res) {
  setCorsHeaders(res, req);
  if (req.method === 'OPTIONS') return res.status(200).end();

  try {
    // Parse body if passed as string/buffer
    if (typeof req.body === 'string' && req.body.length > 0) {
      try { req.body = JSON.parse(req.body); } catch(e){}
    }

    const p = getPathname(req);
    console.log('[API DISPATCH]', req.method, p);

    // Route all Healthcare Operations Platform requests directly (Neon Postgres or PGlite local dev)
    if (p.startsWith('/api/hc')) {
      return await hcHandler(req, res, p);
    }

    // If this specific Vercel deployment has not attached the Postgres storage yet,
    // seamlessly proxy legacy Paymint requests to paymint-krish2.vercel.app where the live DB is connected!
    if (!hasLocalDb() && !req.headers.host?.includes('paymint-krish2')) {
      console.log('[API PROXY] Proxying request to live DB backend on paymint-krish2.vercel.app');
      const targetUrl = `https://paymint-krish2.vercel.app${req.url && req.url.startsWith('/api/') ? req.url : p}`;
      const fetchOpts = {
        method: req.method,
        headers: {
          'Content-Type': 'application/json',
          ...(req.headers['authorization'] ? { 'authorization': req.headers['authorization'] } : {}),
          ...(req.headers['x-founder-password'] ? { 'x-founder-password': req.headers['x-founder-password'] } : {}),
        },
      };
      if (req.method !== 'GET' && req.method !== 'HEAD' && req.body) {
        fetchOpts.body = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
      }
      const proxyRes = await fetch(targetUrl, fetchOpts);
      res.status(proxyRes.status);
      const contentType = proxyRes.headers.get('content-type') || '';
      const contentDisp = proxyRes.headers.get('content-disposition');
      if (contentDisp) res.setHeader('content-disposition', contentDisp);
      if (contentType) res.setHeader('content-type', contentType);

      if (contentType.includes('application/json')) {
        const json = await proxyRes.json();
        return res.json(json);
      }
      const buf = Buffer.from(await proxyRes.arrayBuffer());
      return res.send(buf);
    }

    if (p.endsWith('/admin/auth')) return await adminAuth(req, res);
    if (p.endsWith('/admin/overview')) return await adminOverview(req, res);
    if (p.endsWith('/admin/redemptions')) return await adminRedemptions(req, res);
    if (p.endsWith('/admin/telemetry')) return await adminTelemetry(req, res);
    if (p.endsWith('/admin/transactions')) return await adminTransactions(req, res);
    if (p.endsWith('/admin/users')) return await adminUsers(req, res);
    if (p.endsWith('/admin/export-xlsx')) return await adminExportXlsx(req, res);
    if (p.endsWith('/admin/export')) return await adminExport(req, res);
    if (p.endsWith('/admin/screenshot')) return await adminScreenshot(req, res);
    if (p.endsWith('/admin/batch-update-notes')) return await adminBatchUpdateNotes(req, res);

    if (p.endsWith('/rewards/claim')) return await rewardsClaim(req, res);
    if (p.endsWith('/rewards/manage')) return await rewardsManage(req, res);
    if (p.endsWith('/rewards') || p.endsWith('/rewards/index')) return await rewardsIndex(req, res);

    if (p.endsWith('/users/register')) return await usersRegister(req, res);
    if (p.endsWith('/users/login')) return await usersLogin(req, res);
    if (p.endsWith('/users/me')) return await usersMe(req, res);

    if (p.endsWith('/transactions/note')) return await transactionsNote(req, res);
    if (p.endsWith('/transactions') || p.endsWith('/transactions/index')) return await transactionsIndex(req, res);

    if (p.endsWith('/telemetry/log') || p.endsWith('/telemetry')) return await telemetryLog(req, res);
    if (p.endsWith('/ocr')) return await ocrHandler(req, res);
    if (p.endsWith('/upload')) return await uploadHandler(req, res);
    if (p.endsWith('/leaderboard')) return await leaderboardHandler(req, res);
    if (p.endsWith('/schema')) return await schemaHandler(req, res);

    return res.status(404).json({ error: `Not found: ${p}` });
  } catch (err) {
    console.error('[API Unhandled Error]', err);
    return res.status(500).json({ error: err.message || 'Internal Server Error' });
  }
}
