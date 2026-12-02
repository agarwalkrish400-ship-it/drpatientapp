import { neon, Pool } from '@neondatabase/serverless';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_LOCAL_PG_DIR = process.env.VERCEL
  ? '/tmp/.clinicos-pgdata'
  : path.resolve(__dirname, '../../.local-pgdata');

let _neonSql = null;
let _neonPool = null;
let _pglitePromise = null;
let _pgliteInstance = null;
let _txQueue = Promise.resolve();

export function resolvePostgresUrl() {
  const candidates = [
    process.env.DATABASE_URL,
    process.env.POSTGRES_URL,
    process.env.POSTGRES_PRISMA_URL,
    process.env.POSTGRES_URL_NON_POOLING,
    process.env.STORAGE_POSTGRES_URL,
    process.env.STORAGE_DATABASE_URL,
    process.env.NEON_DATABASE_URL,
  ];
  for (const c of candidates) {
    if (isValidPgUrl(c)) return c;
  }
  const matchKey = Object.keys(process.env).find(
    (k) =>
      (k.toUpperCase().includes('DATABASE_URL') || k.toUpperCase().includes('POSTGRES')) &&
      isValidPgUrl(process.env[k])
  );
  return matchKey ? process.env[matchKey] : null;
}

export function isValidPgUrl(url) {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed.startsWith('postgres://') && !trimmed.startsWith('postgresql://')) return false;
  if (trimmed === 'postgresql://...' || trimmed === 'postgres://...' || trimmed.length < 24) return false;
  if (trimmed.includes('user:pass@ep-xxx')) return false;
  return true;
}

function buildTaggedSql(executor) {
  const fn = async (strings, ...values) => {
    if (typeof strings === 'string') {
      const res = await executor.query(strings, values[0] || []);
      return res.rows;
    }
    let text = '';
    for (let i = 0; i < strings.length; i++) {
      text += strings[i];
      if (i < values.length) text += `$${i + 1}`;
    }
    const res = await executor.query(text, values);
    return res.rows;
  };
  fn.unsafe = async (text, params = []) => {
    const res = await executor.query(text, params);
    return res.rows;
  };
  return fn;
}

async function getPglite() {
  if (!_pglitePromise) {
    _pglitePromise = (async () => {
      const { PGlite } = await import('@electric-sql/pglite');
      const dataDir =
        process.env.HC_TEST_DB === 'memory'
          ? undefined
          : process.env.HC_LOCAL_PG_DIR || DEFAULT_LOCAL_PG_DIR;
      const pg = new PGlite(dataDir);
      await pg.waitReady;
      _pgliteInstance = pg;
      return pg;
    })();
  }
  return _pglitePromise;
}

export async function getHcDb() {
  const pgUrl = resolvePostgresUrl();
  if (pgUrl && process.env.HC_FORCE_LOCAL_PG !== 'true') {
    if (!_neonSql) {
      _neonSql = neon(pgUrl);
    }
    if (!_neonPool) {
      _neonPool = new Pool({ connectionString: pgUrl, max: 10 });
    }
    return { sql: _neonSql, pool: _neonPool, mode: 'neon' };
  }
  if (
    process.env.HC_FORCE_LOCAL_PG !== 'true' &&
    process.env.NODE_ENV === 'production' &&
    process.env.VERCEL_ENV === 'production'
  ) {
    throw new Error('Production DATABASE_URL is not configured');
  }
  const pg = await getPglite();
  const sql = buildTaggedSql(pg);
  return { sql, mode: 'pglite', pg };
}

export async function withHcTransaction(fn) {
  const { mode, pg, pool } = await getHcDb();
  if (mode === 'pglite' && pg) {
    const run = async () => {
      return await pg.transaction(async (tx) => {
        const txSql = buildTaggedSql(tx);
        return await fn(txSql);
      });
    };
    const next = _txQueue.then(run, run);
    _txQueue = next.catch(() => {});
    return next;
  }

  // Real transactional execution over Neon Serverless Pool (BEGIN / COMMIT / ROLLBACK)
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const txSql = buildTaggedSql(client);
    const out = await fn(txSql);
    await client.query('COMMIT');
    return out;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {}
    throw err;
  } finally {
    client.release();
  }
}

export async function checkDbHealth() {
  const { sql, mode } = await getHcDb();
  const rows = await sql`SELECT 1 AS ok`;
  return { ok: rows?.[0]?.ok === 1, mode };
}

export async function resetLocalDbForTests() {
  if (_pgliteInstance) {
    try {
      await _pgliteInstance.close();
    } catch {}
  }
  _pgliteInstance = null;
  _pglitePromise = null;
  _txQueue = Promise.resolve();
}
