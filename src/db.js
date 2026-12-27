import { readdir, readFile } from 'node:fs/promises';
import pg from 'pg';

pg.types.setTypeParser(20, Number);            // bigint → number

export function createPool(connectionString, { max = 5, ca } = {}) {
  const url = new URL(connectionString);
  const local = ['localhost', '127.0.0.1', 'db'].includes(url.hostname);
  url.searchParams.delete('sslmode');          // SSL 一律由下面決定
  const pool = new pg.Pool({
    connectionString: url.href, max, idleTimeoutMillis: 10_000, connectionTimeoutMillis: 10_000,
    // 連 Supabase 一定加密。有給 CA 憑證時會再驗證對方身分
    ssl: local ? false : ca ? { ca } : { rejectUnauthorized: false },
  });
  pool.on('error', err => console.error('資料庫閒置連線錯誤', err.message));
  return pool;
}

export async function tx(pool, fn) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

export async function migrate(pool) {
  const dir = new URL('../migrations/', import.meta.url);
  const files = (await readdir(dir)).filter(f => f.endsWith('.sql')).sort();
  await tx(pool, async c => {
    await c.query('SELECT pg_advisory_xact_lock(727001)');   // 多個程序同時啟動時只跑一次
    // 先查再建：專用帳號沒有建立 schema 的權限時也能啟動
    if (!(await c.query(`SELECT 1 FROM pg_namespace WHERE nspname = 'claw'`)).rowCount) await c.query('CREATE SCHEMA claw');
    await c.query('CREATE TABLE IF NOT EXISTS claw.migrations (name text PRIMARY KEY, applied_at timestamptz DEFAULT now())');
    await c.query('ALTER TABLE claw.migrations ENABLE ROW LEVEL SECURITY');
    const done = new Set((await c.query('SELECT name FROM claw.migrations')).rows.map(r => r.name));
    for (const f of files) {
      if (done.has(f)) continue;
      await c.query(await readFile(new URL(f, dir), 'utf8'));
      await c.query('INSERT INTO claw.migrations (name) VALUES ($1)', [f]);
    }
  });
}
