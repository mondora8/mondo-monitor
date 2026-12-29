import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { base, login, one, q, stop } from './setup.js';
import { DeviceClient } from '../scripts/device-client.js';
import { redact } from '../src/redact.js';

const ALL = { activity: true, text: true, gallery: true, location: true };
const GRANTED = { activity: true, text: true, gallery: 'full', location: 'precise' };
const now = () => new Date().toISOString();
const today = now().slice(0, 10);
const until = async (fn, ms = 6000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 50));
  }
};
let owner;
async function newDevice(consent = ALL, perms = GRANTED) {
  const { body } = await owner.call('POST', '/enrollments', { name: 'Kitchen phone' });
  const d = new DeviceClient(base);
  await d.enroll(body.code.toLowerCase().replace('-', ' '));
  if (consent) await d.consent(consent, perms);
  d.code = body.code;
  return d;
}
const mediaMeta = (id) => ({ clientId: id, kind: 'photo', mime: 'image/jpeg', name: 'IMG_1.jpg', width: 10, height: 10, takenAt: now() });

before(async () => { owner = await login(); assert.equal(owner.status, 200); });
after(stop);
const { drainDeletions, objectSize } = await import('../src/storage.js');

test('sign-in: wrong password refused, refresh cookie is protected', async () => {
  assert.equal((await login('owner@example.com', 'nope')).status, 401);
  assert.equal((await login('nobody@example.com', 'nope')).status, 401);
  assert.match(owner.setCookie, /HttpOnly/);
  assert.match(owner.setCookie, /SameSite=Strict/);
});

test('refresh tokens rotate, and a replayed one revokes the family', async () => {
  const s = await login();
  const refresh = (cookie, h = { 'x-requested-with': 'mondo' }) => fetch(`${base}/api/auth/refresh`, { method: 'POST', headers: { cookie, ...h } });
  assert.equal((await refresh(s.cookie, {})).status, 403);
  const r1 = await refresh(s.cookie);
  assert.equal(r1.status, 200);
  const next = r1.headers.getSetCookie()[0].split(';')[0];
  assert.notEqual(next, s.cookie);
  await q("update refresh_tokens set rotated_at = now() - interval '5 minutes' where rotated_at is not null");
  assert.equal((await refresh(s.cookie)).status, 401);
  assert.equal((await refresh(next)).status, 401);
});

test('a device token does not open the dashboard API, or the reverse', async () => {
  const d = await newDevice();
  const r = await fetch(`${base}/api/devices`, { headers: { authorization: `Bearer ${d.access}` } });
  assert.equal(r.status, 401);
  const x = new DeviceClient(base); x.access = owner.body.accessToken;
  await assert.rejects(x.call('GET', '/config'), { status: 401 });
});

test('registration codes work once', async () => {
  const d = await newDevice();
  await assert.rejects(new DeviceClient(base).enroll(d.code), { code: 'bad_code' });
});

test('nothing is accepted before consent, or after it is withdrawn', async () => {
  const d = await newDevice(null);
  const loc = { type: 'location', at: now(), lat: 1, lng: 2 };
  assert.equal((await d.sync([loc])).rejected[0].reason, 'no_consent');
  await assert.rejects(d.call('POST', '/media/init', { ...mediaMeta('a'), size: 1, thumbSize: 1 }), { code: 'no_consent' });
  await d.consent({ ...ALL, text: false }, GRANTED);
  const r = await d.sync([loc, { type: 'text', at: now(), app: 'com.mondo.monitor', field: 'note', text: 'hi' }]);
  assert.deepEqual(r.rejected.map((x) => x.reason), ['no_consent']);
  assert.equal((await d.call('POST', '/consent/withdraw', {})).monitoring, 'inactive');
  assert.equal((await d.sync([loc])).rejected.length, 1);
  assert.equal((await one('select count(*)::int n from locations where device_id = $1', [d.id])).n, 1);
  const { body } = await owner.call('GET', `/devices/${d.id}/consents`);
  assert.deepEqual(body.records.map((c) => c.action), ['withdrawn', 'granted']);
  assert.equal(body.current, false);
});

test('monitoring status follows the real permissions', async () => {
  const none = { activity: false, text: false, gallery: 'none', location: 'none' };
  const d = await newDevice(ALL, none);
  const state = async () => (await owner.call('GET', `/devices/${d.id}`)).body.monitoring;
  assert.equal(await state(), 'blocked');
  await d.call('POST', '/status', { permissions: { ...none, location: 'approximate' } });
  assert.equal(await state(), 'limited');
  await d.call('POST', '/status', { permissions: GRANTED });
  assert.equal(await state(), 'active');
  await d.call('POST', '/status', { permissions: { ...GRANTED, location: 'none' } });
  assert.equal(await state(), 'limited');
  const n = (await owner.call('GET', '/notifications')).body.find((x) => x.deviceId === d.id && x.type === 'permissions_revoked');
  assert.equal(n.detail, 'location');
});

test('location: encrypted at rest, duplicates ignored, last known kept', async () => {
  const d = await newDevice();
  const p = { id: crypto.randomUUID(), type: 'location', at: now(), lat: 52.3702, lng: 4.8952, accuracy: 8 };
  await d.sync([p]); await d.sync([p]);
  const rows = await q('select point_enc from locations where device_id = $1', [d.id]);
  assert.equal(rows.length, 1);
  assert.ok(!rows[0].point_enc.includes('52.37'));
  const old = '2021-01-01T00:00:00Z';
  const { body } = await owner.call('GET', `/devices/${d.id}/locations?from=${old}&to=2021-01-02T00:00:00Z`);
  assert.equal(body.history.length, 0);
  assert.equal(body.last.lat, 52.3702);
});

test('typed text: only from the Mondo app, with card numbers and secrets removed', async () => {
  const d = await newDevice();
  const t = (text, app = 'com.mondo.monitor') => ({ type: 'text', at: now(), app, field: 'note', text });
  const r = await d.sync([t('Meet at 5, card 4111 1111 1111 1111 ok'), t('secret chat', 'com.whatsapp')]);
  assert.deepEqual(r.rejected.map((x) => x.reason), ['other_app']);
  const { body } = await owner.call('GET', `/devices/${d.id}/text`);
  assert.deepEqual(body.map((x) => x.text), ['Meet at 5, card [card number removed] ok']);
  assert.equal(redact('call 1234567890123'), 'call 1234567890123');
  assert.equal(redact('my password is hunter2 bye'), 'my password is [removed] bye');
  assert.match(redact('NL91 ABNA 0417 1643 00'), /removed/);
});

test('usage: totals, growing sessions and bad items', async () => {
  const d = await newDevice();
  const s = (kind, pkg, a, b) => ({ type: 'session', kind, package: pkg, day: today, at: `${today}T00:${a}:00Z`, endedAt: `${today}T00:${b}:00Z` });
  // Midnight-relative times may be slightly ahead of the clock right after 00:00 UTC; the API allows 10 minutes.
  await d.sync([s('app', 'x.y', '00', '02'), s('screen', '', '00', '05')], [{ package: 'x.y', label: 'Example', version: '1' }]);
  await d.sync([s('app', 'x.y', '00', '04')]);
  const bad = await d.sync([{ type: 'session' }, { type: 'location', at: now(), lat: 999, lng: 0 }]);
  assert.deepEqual(bad.rejected.map((x) => x.reason), ['invalid', 'invalid']);
  const { body } = await owner.call('GET', `/devices/${d.id}/usage?from=${today}&to=${today}`);
  assert.equal(body.apps[0].label, 'Example');
  assert.equal(body.apps[0].ms, 240_000);
  assert.equal(body.days[0].screenMs, 300_000);
  assert.equal((await owner.call('GET', `/devices/${d.id}/timeline?day=${today}`)).body.sessions.length, 1);
});

test('gallery: upload to storage, view, and delete for good', async () => {
  const d = await newDevice();
  const bytes = Buffer.from('original-bytes'), thumb = Buffer.from('thumb');
  const init = await d.call('POST', '/media/init', { ...mediaMeta('m0'), size: 5, thumbSize: 5 });
  await assert.rejects(d.call('POST', `/media/${init.id}/complete`, {}), { code: 'upload_incomplete' });
  await d.upload(mediaMeta('m1'), bytes, thumb);
  assert.equal((await d.upload(mediaMeta('m1'), bytes, thumb)).done, true);
  const list = (await owner.call('GET', `/devices/${d.id}/media`)).body;
  assert.equal(list.total, 1);
  assert.equal(await (await fetch(list.items[0].thumbUrl)).text(), 'thumb');
  const { url } = (await owner.call('GET', `/media/${list.items[0].id}/original`)).body;
  assert.equal(await (await fetch(url)).text(), 'original-bytes');
  assert.equal((await owner.call('DELETE', `/devices/${d.id}/data?category=gallery`)).status, 204);
  await until(async () => (await fetch(url)).status === 404);
});

test('turning gallery off mid-upload removes the file', async () => {
  const d = await newDevice();
  const init = await d.call('POST', '/media/init', { ...mediaMeta('z'), size: 3, thumbSize: 3 });
  for (const [u, t] of [[init.thumb.url, 'image/jpeg'], [init.original.url, 'image/jpeg']]) {
    await fetch(u, { method: 'PUT', body: 'abc', headers: { 'content-type': t } });
  }
  await d.consent({ ...ALL, gallery: false }, GRANTED);
  assert.equal((await d.call('POST', `/media/${init.id}/complete`, {})).ok, false);
  assert.equal(await one('select 1 from media where device_id = $1', [d.id]), undefined);
  await until(async () => !(await one("select 1 from storage_deletions where key like $1 and deleted_at is null", [`devices/${d.id}/%`])));
  // A second pass after the links expire catches a late upload, then clears the queue.
  const late = await one('select key from storage_deletions where key like $1', [`devices/${d.id}/%original%`]);
  await fetch(init.original.url, { method: 'PUT', body: 'abc', headers: { 'content-type': 'image/jpeg' } });
  assert.equal(await objectSize(late.key), 3);
  await q("update storage_deletions set queued_at = now() - interval '2 hours'");
  await drainDeletions();
  assert.equal(await objectSize(late.key), null);
  assert.equal((await q('select 1 from storage_deletions')).length, 0);
});

test('real time: online, live push to dashboards, settings to the phone, offline, reconnect', async () => {
  const d = await newDevice();
  const seen = [], got = [];
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`);
  await new Promise((r) => ws.on('open', r));
  ws.on('message', (m) => seen.push(JSON.parse(m)));
  ws.send(JSON.stringify({ type: 'auth', kind: 'admin', token: owner.body.accessToken }));
  await until(() => seen.some((m) => m.type === 'ready'));
  await d.connect((m) => got.push(m));
  d.status({ battery: 71, charging: false, permissions: GRANTED });
  const dev = async () => (await owner.call('GET', `/devices/${d.id}`)).body;
  await until(async () => (await dev()).online);
  assert.equal((await dev()).battery, 71);
  await d.sync([{ type: 'location', at: now(), lat: 1.2345, lng: 2 }]);
  const push = await until(() => seen.find((m) => m.topic === 'location' && m.deviceId === d.id));
  assert.ok(!JSON.stringify(push).includes('1.2345'));
  await owner.call('PATCH', `/devices/${d.id}`, { locationIntervalSec: 120 });
  assert.equal((await until(() => got.find((m) => m.type === 'config'))).config.locationIntervalSec, 120);
  d.ws.terminate();
  await until(async () => !(await dev()).online);
  await d.connect(); d.status({});
  await until(async () => (await dev()).online);
  const types = (await owner.call('GET', '/notifications')).body.filter((n) => n.deviceId === d.id).map((n) => n.type);
  for (const t of ['device_offline', 'device_online', 'location_update', 'monitoring_started']) assert.ok(types.includes(t), t);
  d.ws.terminate(); ws.terminate();
});

test('roles: a viewer sees usage but not location, text, media, consents or audit', async () => {
  const d = await newDevice();
  assert.equal((await owner.call('POST', '/users', { email: 'v@example.com', name: 'V', role: 'viewer', password: 'viewer password 1' })).status, 201);
  const v = await login('v@example.com', 'viewer password 1');
  const range = 'from=2026-01-01T00:00:00Z&to=2026-01-02T00:00:00Z';
  assert.equal((await v.call('GET', '/devices')).status, 200);
  assert.equal((await v.call('GET', `/devices/${d.id}/usage?from=${today}&to=${today}`)).status, 200);
  for (const p of [`/devices/${d.id}/locations?${range}`, `/devices/${d.id}/text`, `/devices/${d.id}/media`, `/devices/${d.id}/consents`, '/audit', '/users']) {
    assert.equal((await v.call('GET', p)).status, 403, p);
  }
  assert.equal((await v.call('DELETE', `/devices/${d.id}`)).status, 403);
  await owner.call('PATCH', `/users/${v.body.admin.id}`, { disabled: true });
  assert.equal((await v.call('GET', '/devices')).status, 401);
});

test('unregistering from the phone deletes its data but keeps the consent record', async () => {
  const d = await newDevice();
  await d.sync([{ type: 'location', at: now(), lat: 1, lng: 2 }]);
  await d.call('POST', '/unregister', {});
  await assert.rejects(d.call('GET', '/config'), { status: 410 });
  assert.equal((await owner.call('GET', `/devices/${d.id}`)).status, 404);
  assert.equal(await one('select 1 from locations where device_id = $1', [d.id]), undefined);
  const c = await q('select action from consents where device_id = $1 order by id', [d.id]);
  assert.deepEqual(c.map((x) => x.action), ['granted', 'withdrawn']);
  await assert.rejects(q('delete from consents'), /append-only/);
  await assert.rejects(q('update audit_logs set action = $1', ['x']), /append-only/);
});
