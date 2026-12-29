import pg from 'pg';
import { readdir, readFile } from 'node:fs/promises';
import { attachDatabasePool } from '@vercel/functions';
import { config } from './config.js';

// Keep SQL dates as 'YYYY-MM-DD' strings: a Date object would shift them by the server's zone.
pg.types.setTypeParser(1082, (v) => v);
pg.types.setTypeParser(20, Number);

export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  ssl: config.databaseSsl ? { rejectUnauthorized: true } : undefined,
  max: config.checkInSec ? 4 : 15,
});
if (process.env.VERCEL) attachDatabasePool(pool);
pool.on('error', (e) => console.error('idle database client error', e.message));

export const q = async (text, params, client = pool) => (await client.query(text, params)).rows;
export const one = async (text, params, client = pool) => (await client.query(text, params)).rows[0];

export async function tx(fn) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const out = await fn(client);
    await client.query('commit');
    return out;
  } catch (e) {
    await client.query('rollback').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

export async function migrate() {
  const dir = new URL('../migrations/', import.meta.url);
  await tx(async (c) => {
    await c.query('select pg_advisory_xact_lock(727274)');
    await c.query('create table if not exists schema_migrations (name text primary key, at timestamptz default now())');
    const done = new Set((await q('select name from schema_migrations', [], c)).map((r) => r.name));
    for (const f of (await readdir(dir)).filter((n) => n.endsWith('.sql')).sort()) {
      if (done.has(f)) continue;
      await c.query(await readFile(new URL(f, dir), 'utf8'));
      await c.query('insert into schema_migrations(name) values ($1)', [f]);
    }
  });
}
