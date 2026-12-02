import { getHcDb, checkDbHealth } from './db.js';
import { runHcMigrations } from './migrate.js';
import { ensureSeedData } from './seed.js';
import { isProductionEnv, validateEnvironment } from './env.js';

import authRoutes from './routes/auth.js';
import superAdminRoutes from './routes/super_admin.js';
import clinicAdminRoutes from './routes/clinic_admin.js';
import queueRoutes from './routes/queue.js';
import whatsappAndPatientRoutes from './routes/whatsapp_and_patient.js';
import recordsRoutes from './routes/records.js';
import consentAndPacksRoutes from './routes/consent_and_packs.js';
import operationsRoutes from './routes/operations.js';
import analyticsRoutes from './routes/analytics.js';

let _bootPromise = null;

async function ensureBootstrapped() {
  if (!_bootPromise) {
    _bootPromise = (async () => {
      const { sql } = await getHcDb();
      await runHcMigrations(sql);
      if (!isProductionEnv() || process.env.HC_SEED_DEMO === 'true') {
        await ensureSeedData(sql);
      }
    })().catch((err) => {
      _bootPromise = null;
      throw err;
    });
  }
  return _bootPromise;
}

export default async function hcHandler(req, res, fullPath) {
  try {
    await ensureBootstrapped();
  } catch (err) {
    console.error('[HC Bootstrap Error]', err.message);
    return res.status(500).json({ error: 'Healthcare DB initialisation failed' });
  }

  const subPath = fullPath.replace(/^\/api\/hc/, '') || '/';

  if (subPath === '/health' && req.method === 'GET') {
    const dbCheck = await checkDbHealth().catch(() => ({ ok: false, mode: 'error' }));
    const envReport = validateEnvironment();
    return res.status(dbCheck.ok ? 200 : 503).json({
      ok: dbCheck.ok,
      dbMode: dbCheck.mode,
      whatsappMode: envReport.integrations.whatsapp,
      environment: envReport.environment,
      integrations: envReport.integrations,
      missingRequiredInProd: envReport.missingRequiredInProd,
      pilotReady: envReport.pilotReady,
      timestamp: new Date().toISOString(),
    });
  }

  const routers = [
    authRoutes,
    superAdminRoutes,
    clinicAdminRoutes,
    queueRoutes,
    whatsappAndPatientRoutes,
    recordsRoutes,
    consentAndPacksRoutes,
    operationsRoutes,
    analyticsRoutes,
  ];

  for (const routeFn of routers) {
    const handled = await routeFn(req, res, subPath);
    if (handled) return handled;
  }

  return res.status(404).json({ error: `Healthcare endpoint not found: ${fullPath}` });
}
