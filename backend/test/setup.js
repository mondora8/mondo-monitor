import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import S3rver from 's3rver';

process.env.DATABASE_URL ??= 'postgres://mondo:mondo@localhost:5432/mondo_test';
if (!/test/.test(new URL(process.env.DATABASE_URL).pathname)) throw new Error('Refusing to wipe a database without "test" in its name');
const s3 = new S3rver({
  port: 0, address: '127.0.0.1', silent: true, directory: mkdtempSync(join(tmpdir(), 'mm-s3-')),
  configureBuckets: [{ name: 'media' }],
});
const { port } = await s3.run();
Object.assign(process.env, {
  JWT_SECRET: randomBytes(32).toString('base64'), DATA_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
  S3_BUCKET: 'media', S3_ENDPOINT: `http://127.0.0.1:${port}`, S3_FORCE_PATH_STYLE: 'true',
  AWS_ACCESS_KEY_ID: 'S3RVER', AWS_SECRET_ACCESS_KEY: 'S3RVER',
  ...(!process.env.CHECKIN_SEC && { BOOTSTRAP_OWNER_EMAIL: 'owner@example.com', BOOTSTRAP_OWNER_PASSWORD: 'correct horse battery' }), OFFLINE_AFTER_SEC: '2',
});
const db = await import('../src/db.js');
await db.pool.query('drop schema public cascade; create schema public');
const { start } = await import('../src/server.js');
// Hosted mode is tested the way Vercel runs it: the request handler alone, with no timers and no WebSocket.
async function handlerOnly() {
  await db.migrate();
  const { default: handler } = await import('../../api/index.mjs');
  const http = createServer(handler);
  await new Promise((r) => http.listen(0, r));
  return { port: http.address().port, async stop() { http.closeAllConnections(); http.close(); await db.pool.end(); } };
}
const server = process.env.CHECKIN_SEC ? await handlerOnly() : await start(0);
export const base = `http://127.0.0.1:${server.port}`;
export const { q, one } = db;
export const stop = async () => { await server.stop(); await s3.close(); };

export async function login(email = 'owner@example.com', password = 'correct horse battery') {
  const r = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }),
  });
  const body = await r.json();
  const cookie = r.headers.getSetCookie()[0]?.split(';')[0];
  const call = async (method, path, data) => {
    const x = await fetch(`${base}/api${path}`, {
      method, headers: { authorization: `Bearer ${body.accessToken}`, 'content-type': 'application/json' },
      body: data && JSON.stringify(data),
    });
    const t = await x.text();
    return { status: x.status, body: t ? JSON.parse(t) : null };
  };
  return { status: r.status, body, cookie, call, setCookie: r.headers.getSetCookie()[0] };
}
