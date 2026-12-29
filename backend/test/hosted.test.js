// The same server as it runs on Vercel: no WebSocket, no timers, phones checking in over HTTP.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';

Object.assign(process.env, { CHECKIN_SEC: '60', IDLE_CHECKIN_SEC: '1200', SETUP_TOKEN: 'one-time-token', CRON_SECRET: 'cron-secret', MAX_STORAGE_MB: '1', MAX_UPLOADS_PER_MONTH: '2' });
const { base, login, one, q, stop } = await import('./setup.js');
const { DeviceClient } = await import('../scripts/device-client.js');

const ALL = { activity: true, text: true, gallery: true, location: true };
const GRANTED = { activity: true, text: true, gallery: 'full', location: 'precise' };
const now = () => new Date().toISOString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const setup = (token, email = 'owner@example.com') => fetch(`${base}/api/auth/setup`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, email, name: 'Owner', password: 'correct horse battery' }),
});
let owner;
before(async () => {
  assert.equal((await setup('guess')).status, 403);
  assert.equal(await one('select 1 from admins'), undefined);
  assert.equal((await setup('one-time-token')).status, 201);
  assert.equal((await setup('one-time-token', 'second@example.com')).status, 409);
  owner = await login();
  assert.equal(owner.status, 200);
});
after(stop);
async function newDevice() {
  const d = new DeviceClient(base);
  await d.enroll((await owner.call('POST', '/enrollments', { name: 'Phone' })).body.code);
  await d.consent(ALL, GRANTED);
  return d;
}
const dev = async (d) => (await owner.call('GET', `/devices/${d.id}`)).body;
const types = async (d) => (await owner.call('GET', '/notifications')).body.filter((n) => n.deviceId === d.id).map((n) => n.type);

test('check-ins: online, settings and sync requests in the answer, offline when overdue, reconnect', async () => {
  const d = await newDevice();
  assert.equal((await dev(d)).online, false);
  let r = await d.checkIn({ battery: 50, permissions: GRANTED }, 60);
  assert.equal(r.config.checkInSec, 60);
  assert.equal(r.sync, false);
  assert.equal((await dev(d)).online, true);
  await d.call('POST', '/status', { battery: 51 }); // Contact without a promise to return changes nothing.
  assert.equal((await dev(d)).online, true);

  await owner.call('PATCH', `/devices/${d.id}`, { locationIntervalSec: 120 });
  assert.equal((await owner.call('POST', `/devices/${d.id}/sync`)).status, 202);
  r = await d.checkIn({}, 60);
  assert.equal(r.config.locationIntervalSec, 120);
  assert.equal(r.sync, true);
  assert.equal((await d.checkIn({}, 60)).sync, false);

  const { body } = await owner.call('GET', '/changes');
  await q("update devices set online_until = now() - interval '1 second' where id = $1", [d.id]);
  await owner.call('GET', `/changes?after=${body.cursor}`);
  assert.equal((await dev(d)).online, false);
  await d.checkIn({}, 60);
  assert.deepEqual((await types(d)).slice(0, 2), ['device_online', 'device_offline']);
  // The same gap with no dashboard open to notice it.
  await q("update devices set online_until = now() - interval '1 second' where id = $1", [d.id]);
  await d.checkIn({}, 60);
  assert.deepEqual((await types(d)).slice(0, 4), ['device_online', 'device_offline', 'device_online', 'device_offline']);
});

test('changes: topics only, once each, and only for signed-in people', async () => {
  const d = await newDevice();
  await sleep(1200);
  const { cursor } = (await owner.call('GET', '/changes')).body;
  await d.sync([{ type: 'location', at: now(), lat: 1.2345, lng: 2 }]);
  await d.sync([{ type: 'location', at: now(), lat: 1.2346, lng: 2 }]);
  await sleep(1200);
  const r = (await owner.call('GET', `/changes?after=${cursor}`)).body;
  assert.equal(r.changes.filter((c) => c.topic === 'location' && c.deviceId === d.id).length, 1);
  assert.ok(!JSON.stringify(r).includes('1.234'));
  assert.deepEqual((await owner.call('GET', `/changes?after=${r.cursor}`)).body.changes, []);
  assert.equal((await fetch(`${base}/api/changes`)).status, 401);
  assert.equal((await owner.call('GET', '/settings')).body.live, false);
});

test('storage limits refuse new files, tell the administrator once, and let retries through', async () => {
  const d = await newDevice();
  const meta = (id) => ({ clientId: id, kind: 'photo', mime: 'image/jpeg', name: 'a.jpg', takenAt: now() });
  const init = (id, size) => d.call('POST', '/media/init', { ...meta(id), size, thumbSize: 3 });
  await assert.rejects(init('big', 2 * 1024 * 1024), { code: 'storage_full' });
  await d.upload(meta('one'), Buffer.from('abc'), Buffer.from('abc'));
  await init('two', 3); await init('two', 3);
  await assert.rejects(init('three', 3), { code: 'storage_full' });
  assert.equal((await types(d)).filter((t) => t === 'storage_full').length, 1);
});

test('daily job needs its secret and applies retention', async () => {
  const d = await newDevice();
  await d.sync([{ type: 'location', at: new Date(Date.now() - 100 * 864e5).toISOString(), lat: 1, lng: 2 }]);
  const run = (h) => fetch(`${base}/api/cron/daily`, { headers: h });
  assert.equal((await run({})).status, 401);
  assert.equal((await run({ authorization: 'Bearer cron-secret' })).status, 200);
  assert.equal(await one('select 1 from locations where device_id = $1', [d.id]), undefined);
});

test('guessing a password is stopped after ten tries, whichever instance answers', async () => {
  for (let i = 0; i < 10; i++) assert.equal((await login('nobody@example.com', 'x')).status, 401);
  assert.equal((await login('nobody@example.com', 'x')).status, 429);
  assert.equal((await q("select 1 from rate_hits where key like '%nobody%'")).length, 0);
});
