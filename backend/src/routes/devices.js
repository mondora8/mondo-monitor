// Endpoints the dashboard calls. Viewers see status and app usage; media, text and location need 'admin'.
import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { background } from '../background.js';
import { one, q } from '../db.js';
import { decrypt, encrypt, hashEnrollmentCode, newEnrollmentCode } from '../crypto.js';
import { requireRole } from '../auth.js';
import { ApiError, notFound, parse } from '../errors.js';
import { audit } from '../records.js';
import { broadcast, dropDevice, sendToDevice } from '../realtime.js';
import { drainDeletions, queueDeletion, viewUrl } from '../storage.js';
import { CATEGORIES, currentConsent, deleteData, pushConfig, sweepOffline } from '../device-state.js';

export const devices = Router();
export const misc = Router();

const viewer = requireRole('viewer'), admin = requireRole('admin'), owner = requireRole('owner');
const uuid = z.uuid(), day = z.iso.date();
const name = z.string().trim().min(1, 'enter a name').max(100);

const shape = (d) => ({
  id: d.id, name: decrypt(d.name_enc), manufacturer: d.manufacturer, model: d.model, androidVersion: d.android_version,
  appVersion: d.app_version, battery: d.battery, charging: d.charging, online: d.online, lastSeenAt: d.last_seen_at,
  monitoring: d.monitoring, permissions: d.permissions, features: d.features || {}, registeredAt: d.created_at,
  locationIntervalSec: d.location_interval_sec, syncOriginalMedia: d.sync_original_media,
});
const SELECT = `select d.*, case when c.action <> 'withdrawn' then c.features end as features from devices d
  left join lateral (select action, features from consents where device_id = d.id order by id desc limit 1) c on true`;
async function load(req) {
  const d = await one(`${SELECT} where d.id = $1`, [parse(uuid, req.params.id)]);
  if (!d) throw notFound('Device');
  return d;
}

devices.get('/', viewer, async (_req, res) => {
  res.json((await q(`${SELECT} order by d.created_at`)).map(shape));
});
devices.get('/:id', viewer, async (req, res) => res.json(shape(await load(req))));

devices.patch('/:id', admin, async (req, res) => {
  const d = await load(req);
  const b = parse(z.object({
    name: name.optional(), locationIntervalSec: z.number().int().min(60).max(86400).optional(), syncOriginalMedia: z.boolean().optional(),
  }), req.body);
  const u = await one(`update devices set name_enc = coalesce($2, name_enc), location_interval_sec = coalesce($3, location_interval_sec),
     sync_original_media = coalesce($4, sync_original_media) where id = $1 returning *`,
  [d.id, b.name ? encrypt(b.name) : null, b.locationIntervalSec, b.syncOriginalMedia]);
  pushConfig(u);
  await audit(req, 'device.updated', { device: d.id, detail: { ...b, name: b.name ? 'renamed' : undefined } });
  broadcast('devices', d.id);
  res.json(shape({ ...u, features: d.features }));
});

devices.post('/:id/sync', admin, async (req, res) => {
  const d = await load(req);
  if (config.checkInSec) await q('update devices set sync_requested_at = now() where id = $1', [d.id]);
  else if (!sendToDevice(d.id, { type: 'sync' })) throw new ApiError(409, 'offline', 'The device is not connected right now');
  await audit(req, 'device.sync_requested', { device: d.id });
  res.status(202).json({ ok: true });
});

devices.delete('/:id', owner, async (req, res) => {
  const d = await load(req);
  await deleteData(d.id, 'all');
  await q('delete from devices where id = $1', [d.id]);
  dropDevice(d.id);
  await audit(req, 'device.deleted', { device: d.id });
  background(drainDeletions());
  broadcast('devices', d.id);
  res.status(204).end();
});
devices.delete('/:id/data', owner, async (req, res) => {
  const d = await load(req);
  const category = parse(z.enum(['all', ...CATEGORIES]), req.query.category);
  await deleteData(d.id, category);
  await audit(req, 'data.deleted', { device: d.id, detail: { category, by: 'admin' } });
  background(drainDeletions());
  res.status(204).end();
});

// ---- activity
devices.get('/:id/apps', viewer, async (req, res) => {
  const d = await load(req);
  res.json(await q(`select package, label, version, installed_at as "installedAt", updated_at as "updatedAt"
     from installed_apps where device_id = $1 order by lower(label)`, [d.id]));
});

/** Totals per day and per app. Days are the phone's own calendar days. */
devices.get('/:id/usage', viewer, async (req, res) => {
  const d = await load(req);
  const r = parse(z.object({ from: day, to: day }), req.query);
  const args = [d.id, r.from, r.to];
  const ms = 'sum(extract(epoch from ended_at - started_at) * 1000)::bigint';
  const [days, apps, updated] = await Promise.all([
    q(`select day, ${ms} as "screenMs", count(*)::int as "screenOns" from usage_sessions
        where device_id = $1 and kind = 'screen' and day between $2 and $3 group by day order by day`, args),
    q(`select s.package, coalesce(max(a.label), s.package) as label, sum(s.n)::int as opens, sum(s.ms)::bigint as ms, max(s.last) as "lastUsedAt"
         from (select package, count(*) n, ${ms} ms, max(ended_at) as last from usage_sessions
                where device_id = $1 and kind = 'app' and day between $2 and $3 group by package) s
         left join installed_apps a on a.device_id = $1 and a.package = s.package
        group by s.package order by ms desc`, args),
    one('select max(ended_at) as at from usage_sessions where device_id = $1', [d.id]),
  ]);
  res.json({ days, apps, updatedAt: updated.at });
});

devices.get('/:id/timeline', viewer, async (req, res) => {
  const d = await load(req);
  const r = parse(z.object({ day }), req.query);
  const sessions = await q(`select s.kind, s.package, coalesce(a.label, s.package) as label, s.started_at as "startedAt", s.ended_at as "endedAt"
      from usage_sessions s left join installed_apps a on a.device_id = s.device_id and a.package = s.package
     where s.device_id = $1 and s.day = $2 and s.kind = 'app' order by s.started_at desc limit 1000`, [d.id, r.day]);
  const events = await q(`select type, detail_enc, at from activity_events where device_id = $1
      and day = $2 order by at desc limit 500`, [d.id, r.day]);
  res.json({ sessions, events: events.map((e) => ({ type: e.type, at: e.at, detail: decrypt(e.detail_enc) })) });
});

const page = z.object({ before: z.coerce.number().int().optional(), limit: z.coerce.number().int().min(1).max(200).default(50) });
devices.get('/:id/text', admin, async (req, res) => {
  const d = await load(req), p = parse(page, req.query);
  const rows = await q(`select * from text_entries where device_id = $1 and ($2::bigint is null or id < $2) order by id desc limit $3`,
    [d.id, p.before, p.limit]);
  await audit(req, 'text.viewed', { device: d.id, once: true });
  res.json(rows.map((r) => ({ id: r.id, at: r.at, field: r.field, text: decrypt(r.text_enc) })));
});

// ---- location
const location = (r) => ({ id: r.id, at: r.at, receivedAt: r.received_at, ...JSON.parse(decrypt(r.point_enc)) });
devices.get('/:id/locations', admin, async (req, res) => {
  const d = await load(req);
  const r = parse(z.object({ from: z.iso.datetime({ offset: true }), to: z.iso.datetime({ offset: true }) }), req.query);
  const [last, history] = await Promise.all([
    one('select * from locations where device_id = $1 order by at desc limit 1', [d.id]),
    q('select * from locations where device_id = $1 and at between $2 and $3 order by at desc limit 2000', [d.id, r.from, r.to]),
  ]);
  await audit(req, 'location.viewed', { device: d.id, once: true });
  res.json({ last: last ? location(last) : null, history: history.map(location) });
});

// ---- gallery
devices.get('/:id/media', admin, async (req, res) => {
  const d = await load(req);
  const p = parse(z.object({
    kind: z.enum(['photo', 'video']).optional(), offset: z.coerce.number().int().min(0).default(0), limit: z.coerce.number().int().min(1).max(100).default(48),
  }), req.query);
  const rows = await q(`select *, count(*) over ()::int as total from media where device_id = $1 and status = 'ready'
      and ($2::text is null or kind = $2) order by uploaded_at desc, id limit $3 offset $4`, [d.id, p.kind, p.limit, p.offset]);
  await audit(req, 'gallery.viewed', { device: d.id, once: true });
  res.json({
    total: rows[0]?.total ?? 0,
    items: await Promise.all(rows.map(async (m) => ({
      id: m.id, kind: m.kind, mime: m.mime, name: decrypt(m.name_enc), size: m.size_bytes, width: m.width, height: m.height,
      durationMs: m.duration_ms, takenAt: m.taken_at, uploadedAt: m.uploaded_at, thumbUrl: await viewUrl(m.thumb_key, 'image/jpeg'),
      hasOriginal: m.has_original,
    }))),
  });
});
const media = async (req) => {
  const m = await one('select * from media where id = $1', [parse(uuid, req.params.id)]);
  if (!m) throw notFound('Media');
  return m;
};
misc.get('/media/:id/original', admin, async (req, res) => {
  const m = await media(req);
  if (m.status !== 'ready' || !m.has_original) throw notFound('Original file');
  await audit(req, 'media.opened', { device: m.device_id, detail: { media: m.id } });
  res.json({ url: await viewUrl(m.object_key, m.mime) });
});
misc.delete('/media/:id', admin, async (req, res) => {
  const m = await media(req);
  await queueDeletion([m.object_key, m.thumb_key]);
  await q('delete from media where id = $1', [m.id]);
  await audit(req, 'media.deleted', { device: m.device_id, detail: { media: m.id } });
  background(drainDeletions());
  broadcast('gallery', m.device_id);
  res.status(204).end();
});

devices.get('/:id/consents', admin, async (req, res) => {
  const id = parse(uuid, req.params.id);
  res.json({
    current: Boolean(await currentConsent(id)),
    records: await q(`select id, action, features, notice_version as "noticeVersion", notice_text as notice, at
       from consents where device_id = $1 order by id desc limit 200`, [id]),
  });
});

// ---- registration codes
misc.get('/enrollments', admin, async (_req, res) => {
  const rows = await q('select * from enrollment_codes where used_at is null and expires_at > now() order by created_at desc');
  res.json(rows.map((r) => ({ id: r.id, name: decrypt(r.label_enc), expiresAt: r.expires_at })));
});
misc.post('/enrollments', admin, async (req, res) => {
  const b = parse(z.object({ name }), req.body);
  const code = newEnrollmentCode();
  const r = await one(`insert into enrollment_codes (code_hash, label_enc, created_by, expires_at)
     values ($1,$2,$3, now() + interval '24 hours') returning *`, [hashEnrollmentCode(code), encrypt(b.name), req.admin.id]);
  await audit(req, 'enrollment.created');
  res.status(201).json({ id: r.id, code, name: b.name, expiresAt: r.expires_at });
});
misc.delete('/enrollments/:id', admin, async (req, res) => {
  await q('delete from enrollment_codes where id = $1 and used_at is null', [parse(uuid, req.params.id)]);
  await audit(req, 'enrollment.cancelled');
  res.status(204).end();
});

// ---- notifications, audit, settings
misc.get('/notifications', viewer, async (req, res) => {
  const rows = await q(`select n.id, n.device_id as "deviceId", d.name_enc, n.type, n.detail, n.count, n.at, r.admin_id is not null as read
      from notifications n left join devices d on d.id = n.device_id
      left join notification_reads r on r.notification_id = n.id and r.admin_id = $1 order by n.at desc limit 200`, [req.admin.id]);
  res.json(rows.map(({ name_enc, ...n }) => ({ ...n, deviceName: name_enc ? decrypt(name_enc) : null })));
});
misc.post('/notifications/read', viewer, async (req, res) => {
  const b = parse(z.object({ ids: z.array(z.number().int()).max(500) }), req.body);
  await q(`insert into notification_reads (notification_id, admin_id)
     select id, $2 from notifications where id = any($1) on conflict do nothing`, [b.ids, req.admin.id]);
  res.status(204).end();
});
misc.get('/audit', owner, async (req, res) => {
  const p = parse(page, req.query);
  res.json(await q(`select id, actor_type as "actorType", actor_label as "actor", action, device_id as "deviceId", detail, ip, at
     from audit_logs where ($1::bigint is null or id < $1) order by id desc limit $2`, [p.before, p.limit]));
});
misc.get('/settings', viewer, (_req, res) => res.json({ mapsKey: config.mapsKey, retentionDays: config.retentionDays, live: !config.checkInSec }));

/** For dashboards on hosts without WebSockets: what changed since the last question. */
misc.get('/changes', viewer, async (req, res) => {
  const { after } = parse(z.object({ after: z.coerce.number().int().min(0).optional() }), req.query);
  await sweepOffline(config.offlineAfterSec);
  // Ids are handed out before rows become visible. Waiting a second keeps a slow one from being skipped.
  const settled = "at < clock_timestamp() - interval '1 second'";
  if (after === undefined) return res.json({ cursor: (await one(`select coalesce(max(id), 0) as id from changes where ${settled}`)).id, changes: [] });
  const rows = await q(`select id, topic, device_id as "deviceId", extra from changes where id > $1 and ${settled} order by id limit 500`, [after]);
  const unique = new Map(rows.map(({ id, extra, ...c }) => [JSON.stringify([c, extra]), { ...c, ...extra }]));
  res.json({ cursor: rows.at(-1)?.id ?? after, changes: [...unique.values()] });
});
