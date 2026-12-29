// Endpoints the phone calls. Everything collected passes a consent check here as well as on the phone.
import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { APP_PACKAGE, config } from '../config.js';
import { background } from '../background.js';
import { one, q, tx } from '../db.js';
import { encrypt, hashEnrollmentCode } from '../crypto.js';
import { issueRefresh, requireDevice, rotateRefresh, signAccess } from '../auth.js';
import { ApiError, notFound, parse } from '../errors.js';
import { audit, notify } from '../records.js';
import { broadcast, dropDevice } from '../realtime.js';
import { objectSize, queueDeletion, drainDeletions, uploadUrl } from '../storage.js';
import { attempts } from '../rate-limit.js';
import { redact } from '../redact.js';
import { applyStatus, CATEGORIES, currentConsent, deleteData, deviceConfig, refreshMonitoring } from '../device-state.js';

export const device = Router();

const short = (n = 200) => z.string().max(n);
const time = z.iso.datetime({ offset: true }).refine((s) => {
  const t = Date.parse(s);
  return t < Date.now() + 10 * 60e3 && t > Date.parse('2020-01-01');
}, 'time is out of range');
const permissions = z.object({
  activity: z.boolean(), text: z.boolean(),
  gallery: z.enum(['full', 'partial', 'none']), location: z.enum(['precise', 'approximate', 'none']),
});
export const statusSchema = z.object({
  battery: z.number().int().min(0).max(100).nullish(), charging: z.boolean().nullish(),
  nextSec: z.number().int().min(15).max(7200).nullish(),
  permissions: permissions.nullish(), androidVersion: short(40).nullish(), appVersion: short(40).nullish(),
});

device.post('/enroll', attempts('enroll', 20), async (req, res) => {
  const b = parse(z.object({
    code: short(40), manufacturer: short(80), model: short(80), androidVersion: short(40),
    sdkInt: z.number().int(), appVersion: short(40),
  }), req.body);
  const d = await tx(async (c) => {
    const code = await one(`update enrollment_codes set used_at = now()
       where code_hash = $1 and used_at is null and expires_at > now() returning *`, [hashEnrollmentCode(b.code)], c);
    if (!code) return null;
    return one(`insert into devices (name_enc, manufacturer, model, android_version, sdk_int, app_version, last_seen_at)
       values ($1,$2,$3,$4,$5,$6, now()) returning *`,
    [code.label_enc, b.manufacturer, b.model, b.androidVersion, b.sdkInt, b.appVersion], c);
  });
  if (!d) throw new ApiError(400, 'bad_code', 'This code is not valid. It may have expired or been used.');
  req.device = d;
  await audit(req, 'device.registered', { device: d.id });
  broadcast('devices', d.id);
  res.status(201).json({
    deviceId: d.id, accessToken: signAccess('device', d.id), refreshToken: await issueRefresh('device', d.id), config: deviceConfig(d),
  });
});

device.post('/refresh', async (req, res) => {
  const b = parse(z.object({ refreshToken: short() }), req.body);
  const r = await rotateRefresh('device', b.refreshToken);
  res.json({ accessToken: signAccess('device', r.id), refreshToken: r.refresh });
});

device.use(requireDevice);

device.get('/config', (req, res) => res.json(deviceConfig(req.device)));

const features = z.object({ activity: z.boolean(), text: z.boolean(), gallery: z.boolean(), location: z.boolean() });

/** `notice` is the exact wording the person saw, kept with the record. */
device.post('/consent', async (req, res) => {
  const b = parse(z.object({
    features, noticeVersion: short(40), notice: short(8000).min(1), permissions,
  }), req.body);
  if (!Object.values(b.features).some(Boolean)) throw new ApiError(400, 'no_features', 'Choose at least one thing to share');
  const had = await currentConsent(req.device.id);
  await q('insert into consents (device_id, action, features, notice_version, notice_text) values ($1,$2,$3,$4,$5)',
    [req.device.id, had ? 'changed' : 'granted', b.features, b.noticeVersion, b.notice]);
  await q('update devices set permissions = $2 where id = $1', [req.device.id, b.permissions]);
  const d = await refreshMonitoring(req.device.id);
  await audit(req, had ? 'consent.changed' : 'consent.granted', { device: d.id, detail: b.features });
  if (!had) await notify(d.id, 'monitoring_started');
  broadcast('devices', d.id);
  res.json({ monitoring: d.monitoring, config: deviceConfig(d) });
});

device.post('/consent/withdraw', async (req, res) => {
  const had = await currentConsent(req.device.id);
  if (had) {
    await q(`insert into consents (device_id, action, features, notice_version, notice_text) values ($1,'withdrawn',$2,$3,$4)`,
      [req.device.id, { activity: false, text: false, gallery: false, location: false }, had.notice_version, had.notice_text]);
    await refreshMonitoring(req.device.id);
    await audit(req, 'consent.withdrawn', { device: req.device.id });
    await notify(req.device.id, 'monitoring_stopped');
    broadcast('devices', req.device.id);
  }
  res.json({ monitoring: 'inactive' });
});

device.post('/status', async (req, res) => {
  const s = parse(statusSchema, req.body);
  await applyStatus(req.device.id, s, Boolean(s.nextSec));
  const sync = req.device.sync_requested_at && await one(`update devices set sync_requested_at = null
     where id = $1 and sync_requested_at is not null returning 1`, [req.device.id]);
  res.json({ config: deviceConfig(req.device), sync: Boolean(sync) });
});

const base = { id: z.uuid(), at: time };
const day = z.iso.date();
const item = z.discriminatedUnion('type', [
  z.object({ type: z.literal('location'), ...base, lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180),
    accuracy: z.number().min(0).nullish(), battery: z.number().int().nullish() }),
  z.object({ type: z.literal('text'), ...base, app: short(), field: short(80), text: z.string().min(1).max(10_000) }),
  z.object({ type: z.literal('event'), ...base, day, name: z.string().regex(/^[a-z_]{1,40}$/), detail: short(500).nullish() }),
  z.object({ type: z.literal('session'), ...base, kind: z.enum(['app', 'screen']), package: short(), day, endedAt: time }),
]);
const FEATURE_OF = { location: 'location', text: 'text', event: 'activity', session: 'activity' };

device.post('/sync', async (req, res) => {
  const b = parse(z.object({
    items: z.array(z.unknown()).max(500).default([]),
    apps: z.array(z.object({ package: short(), label: short(), version: short(100), installedAt: time.nullish(), updatedAt: time.nullish() })).max(3000).optional(),
  }), req.body);
  const id = req.device.id;
  const rejected = [], topics = new Set();
  let locations = 0;
  const known = await tx(async (c) => {
    // Serialises with consent withdrawal and deletion for this device.
    if (!await one('select 1 from devices where id = $1 for update', [id], c)) return false;
    const consent = await currentConsent(id, c);
    const allow = (f) => Boolean(consent?.features[f]);
    for (const raw of b.items) {
      const r = item.safeParse(raw);
      // One bad item must not block the phone's queue for ever, so it is refused on its own.
      if (!r.success) { rejected.push({ id: String(raw?.id ?? ''), reason: 'invalid' }); continue; }
      const i = r.data, feature = FEATURE_OF[i.type];
      if (!allow(feature)) { rejected.push({ id: i.id, reason: 'no_consent' }); continue; }
      if (i.type === 'location') {
        const point = JSON.stringify({ lat: i.lat, lng: i.lng, accuracy: i.accuracy ?? null, battery: i.battery ?? null });
        const ins = await one(`insert into locations (device_id, client_id, point_enc, at) values ($1,$2,$3,$4)
           on conflict do nothing returning id`, [id, i.id, encrypt(point), i.at], c);
        if (ins) locations++;
        topics.add('location');
      } else if (i.type === 'text') {
        if (i.app !== APP_PACKAGE) { rejected.push({ id: i.id, reason: 'other_app' }); continue; }
        await q(`insert into text_entries (device_id, client_id, text_enc, field, at) values ($1,$2,$3,$4,$5)
           on conflict do nothing`, [id, i.id, encrypt(redact(i.text)), i.field, i.at], c);
        topics.add('text');
      } else if (i.type === 'event') {
        await q(`insert into activity_events (device_id, client_id, type, detail_enc, at, day) values ($1,$2,$3,$4,$5,$6)
           on conflict do nothing`, [id, i.id, i.name, i.detail ? encrypt(i.detail) : null, i.at, i.day], c);
        topics.add('activity');
      } else {
        if (Date.parse(i.endedAt) < Date.parse(i.at)) { rejected.push({ id: i.id, reason: 'invalid' }); continue; }
        // A session still open at one sync is sent again, longer, at the next.
        await q(`insert into usage_sessions (device_id, kind, package, day, started_at, ended_at) values ($1,$2,$3,$4,$5,$6)
           on conflict (device_id, kind, package, started_at)
           do update set ended_at = greatest(usage_sessions.ended_at, excluded.ended_at)`,
        [id, i.kind, i.kind === 'screen' ? '' : i.package, i.day, i.at, i.endedAt], c);
        topics.add('activity');
      }
    }
    if (b.apps && allow('activity')) {
      await q('delete from installed_apps where device_id = $1', [id], c);
      await q(`insert into installed_apps (device_id, package, label, version, installed_at, updated_at)
         select $1, x.package, x.label, x.version, x."installedAt", x."updatedAt"
           from jsonb_to_recordset($2::jsonb) as x(package text, label text, version text, "installedAt" timestamptz, "updatedAt" timestamptz)
         on conflict do nothing`, [id, JSON.stringify(b.apps)], c);
      topics.add('activity');
    }
    await q('update devices set last_seen_at = now() where id = $1', [id], c);
    return true;
  });
  if (!known) throw new ApiError(410, 'device_removed');
  if (locations) await notify(id, 'location_update', '', locations);
  for (const t of topics) broadcast(t, id);
  res.json({ rejected });
});

const mediaInit = z.object({
  clientId: short(100), kind: z.enum(['photo', 'video']), mime: z.string().regex(/^(image|video)\/[\w.+-]{1,60}$/),
  name: short(300), size: z.number().int().positive(), thumbSize: z.number().int().positive().max(2 * 1024 * 1024),
  width: z.number().int().nullish(), height: z.number().int().nullish(), durationMs: z.number().int().nullish(),
  takenAt: time.nullish().catch(null),
});
async function needGallery(id) {
  if (!(await currentConsent(id))?.features.gallery) throw new ApiError(403, 'no_consent', 'Gallery sharing is off');
}

/** Keeps a small hosting plan from being overrun. The phone keeps the file and tries again later. */
async function needRoom(d, b) {
  if (!config.maxStorageBytes && !config.maxUploadsPerMonth) return;
  if (await one('select 1 from media where device_id = $1 and client_id = $2', [d.id, b.clientId])) return;
  const { used } = await one("select coalesce(sum(size_bytes) filter (where has_original), 0)::bigint + count(*) * 60000 as used from media");
  const size = d.sync_original_media ? b.size : 0;
  let full = config.maxStorageBytes && used + size + b.thumbSize > config.maxStorageBytes;
  if (!full && config.maxUploadsPerMonth) {
    full = !await one(`insert into upload_counts as u (month, n) values (date_trunc('month', now())::date, 1)
       on conflict (month) do update set n = u.n + 1 where u.n < $1 returning n`, [config.maxUploadsPerMonth]);
  }
  if (!full) return;
  if (!await one("select 1 from notifications where device_id = $1 and type = 'storage_full' and at > now() - interval '1 day'", [d.id])) {
    await notify(d.id, 'storage_full');
  }
  throw new ApiError(409, 'storage_full', 'The server has no room for more photos or videos right now');
}

device.post('/media/init', async (req, res) => {
  const b = parse(mediaInit, req.body);
  const id = req.device.id;
  await needGallery(id);
  if (b.kind !== (b.mime.startsWith('image/') ? 'photo' : 'video')) throw new ApiError(400, 'invalid_request', 'kind and type disagree');
  if (b.size > config.maxMediaBytes) throw new ApiError(413, 'too_large', 'This file is larger than the server accepts');
  await needRoom(req.device, b);
  const key = `devices/${id}/${randomUUID()}`;
  const ext = b.mime.split('/')[1].replace(/[^a-z0-9]/gi, '').slice(0, 10) || 'bin';
  let m = await one(
    `insert into media (device_id, client_id, kind, mime, name_enc, size_bytes, width, height, duration_ms, taken_at, object_key, thumb_key, has_original)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) on conflict (device_id, client_id) do nothing returning *`,
    [id, b.clientId, b.kind, b.mime, encrypt(b.name), b.size, b.width, b.height, b.durationMs, b.takenAt, `${key}/original.${ext}`, `${key}/thumb.jpg`, req.device.sync_original_media]);
  if (!m) {
    // Interrupted upload: carry on with the same record. Size may differ if the file was edited meanwhile.
    m = await one(`update media set size_bytes = $3, mime = $4, has_original = $5 where device_id = $1 and client_id = $2 and status = 'pending' returning *`,
      [id, b.clientId, b.size, b.mime, req.device.sync_original_media]);
    if (!m) return res.json({ done: true });
  }
  res.json({
    id: m.id,
    thumb: await uploadUrl(m.thumb_key, 'image/jpeg', b.thumbSize),
    original: m.has_original ? await uploadUrl(m.object_key, m.mime, b.size) : null,
  });
});

device.post('/media/:id/complete', async (req, res) => {
  const id = parse(z.uuid(), req.params.id);
  const m = await one('select * from media where id = $1 and device_id = $2', [id, req.device.id]);
  if (!m) throw notFound('Media');
  if (m.status === 'ready') return res.json({ ok: true });
  const [thumb, original] = await Promise.all([
    objectSize(m.thumb_key), m.has_original ? objectSize(m.object_key) : m.size_bytes]);
  if (thumb === null || original !== m.size_bytes) throw new ApiError(409, 'upload_incomplete', 'The upload has not finished');
  // Sharing may have been switched off while the file was in flight; then it must not stay.
  const ready = await tx(async (c) => {
    await q('select 1 from devices where id = $1 for update', [req.device.id], c);
    if ((await currentConsent(req.device.id, c))?.features.gallery) {
      return one(`update media set status = 'ready', uploaded_at = now() where id = $1 and status = 'pending' returning id`, [id], c);
    }
    await q('delete from media where id = $1', [id], c);
    await queueDeletion([m.object_key, m.thumb_key], c);
    return null;
  });
  if (ready) {
    await notify(req.device.id, 'media_uploaded');
    broadcast('gallery', req.device.id);
  } else {
    background(drainDeletions());
  }
  res.json({ ok: Boolean(ready) });
});

/** What the person sees on their own phone about what has been stored. */
device.get('/summary', async (req, res) => {
  res.json(await one(`select
      (select count(*) from usage_sessions where device_id = $1)::int as activity,
      (select count(*) from text_entries where device_id = $1)::int as text,
      (select count(*) from media where device_id = $1 and status = 'ready')::int as gallery,
      (select count(*) from locations where device_id = $1)::int as location`, [req.device.id]));
});

device.delete('/data', async (req, res) => {
  const category = parse(z.enum(['all', ...CATEGORIES]), req.query.category ?? 'all');
  await deleteData(req.device.id, category);
  await audit(req, 'data.deleted', { device: req.device.id, detail: { category, by: 'device' } });
  background(drainDeletions());
  res.status(204).end();
});

device.post('/unregister', async (req, res) => {
  const id = req.device.id;
  if (await currentConsent(id)) {
    const c = await currentConsent(id);
    await q(`insert into consents (device_id, action, features, notice_version, notice_text) values ($1,'withdrawn','{}',$2,$3)`,
      [id, c.notice_version, c.notice_text]);
  }
  await deleteData(id, 'all');
  await q('delete from devices where id = $1', [id]);
  await audit(req, 'device.unregistered', { device: id });
  dropDevice(id);
  background(drainDeletions());
  broadcast('devices', id);
  res.status(204).end();
});
