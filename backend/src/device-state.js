import { config, FEATURES } from './config.js';
import { one, q, tx } from './db.js';
import { ApiError } from './errors.js';
import { broadcast, sendToDevice } from './realtime.js';
import { notify } from './records.js';
import { queueDeletion } from './storage.js';

export const currentConsent = async (deviceId, client) => {
  const c = await one('select * from consents where device_id = $1 order by id desc limit 1', [deviceId], client);
  return c && c.action !== 'withdrawn' ? c : null;
};

const granted = (perms, f) => Boolean(perms[f]) && perms[f] !== 'none';

/**
 * inactive: no live consent. blocked: consent, but Android grants none of the chosen features.
 * limited: some are missing. active: everything the user agreed to is really working.
 */
export function monitoringState(consent, perms) {
  if (!consent) return 'inactive';
  const wanted = FEATURES.filter((f) => consent.features[f]);
  const ok = wanted.filter((f) => granted(perms, f));
  if (!ok.length) return 'blocked';
  return ok.length < wanted.length || perms.gallery === 'partial' && consent.features.gallery ? 'limited' : 'active';
}

export async function refreshMonitoring(deviceId, before) {
  const consent = await currentConsent(deviceId);
  const d = await one('select * from devices where id = $1', [deviceId]);
  const next = monitoringState(consent, d.permissions);
  if (next !== d.monitoring) await q('update devices set monitoring = $2 where id = $1', [deviceId, next]);
  if (before && consent) {
    const lost = FEATURES.filter((f) => consent.features[f] && granted(before.permissions, f) && !granted(d.permissions, f));
    if (lost.length) await notify(deviceId, 'permissions_revoked', lost.join(','));
  }
  return { ...d, monitoring: next };
}

/**
 * `live` is true for the WebSocket, and for a check-in that says when the next one comes (`nextSec`).
 * Any other HTTP status is contact, not being online.
 */
export async function applyStatus(deviceId, s, live) {
  // Android may run the next check-in late, so it gets half as long again before it counts as missed.
  const grace = s.nextSec ? s.nextSec * 1.5 + 30 : null;
  const before = await one('select * from devices where id = $1', [deviceId]);
  if (!before) throw new ApiError(410, 'device_removed');
  await q(
    `update devices set battery = coalesce($2, battery), charging = coalesce($3, charging),
       permissions = coalesce($4, permissions), android_version = coalesce($5, android_version),
       app_version = coalesce($6, app_version), last_seen_at = now(),
       online = online or $7, socket_seen_at = case when $7 then now() else socket_seen_at end,
       online_until = case when $7 then now() + make_interval(secs => $8) else online_until end
     where id = $1`,
    [deviceId, s.battery, s.charging, s.permissions, s.androidVersion, s.appVersion, live, grace]);
  const overdue = before.online && before.online_until && before.online_until < new Date();
  // Nobody had a dashboard open to notice it was gone; report the gap now rather than never.
  if (live && overdue) await notify(deviceId, 'device_offline');
  if (live && (!before.online || overdue) && before.socket_seen_at) await notify(deviceId, 'device_online');
  await refreshMonitoring(deviceId, before);
  broadcast('devices', deviceId);
}

export async function sweepOffline(afterSec) {
  const rows = await q(`update devices set online = false
     where online and coalesce(online_until, socket_seen_at + make_interval(secs => $1)) < now() returning id`, [afterSec]);
  for (const r of rows) {
    await notify(r.id, 'device_offline');
    broadcast('devices', r.id);
  }
}

export const deviceConfig = (d) => ({
  locationIntervalSec: d.location_interval_sec, syncOriginalMedia: d.sync_original_media,
  checkInSec: config.checkInSec, idleCheckInSec: config.idleCheckInSec,
});
export const pushConfig = (d) => sendToDevice(d.id, { type: 'config', config: deviceConfig(d) });

const TABLES = {
  activity: ['usage_sessions', 'installed_apps', 'activity_events'],
  text: ['text_entries'], location: ['locations'], gallery: ['media'],
};
export const CATEGORIES = Object.keys(TABLES);

/** Deletes collected data; category 'all' covers every category plus notifications. */
export async function deleteData(deviceId, category) {
  await tx(async (c) => {
    // Same lock the ingest path takes, so nothing slips in half-way through.
    await q('select 1 from devices where id = $1 for update', [deviceId], c);
    for (const cat of category === 'all' ? CATEGORIES : [category]) {
      if (cat === 'gallery') {
        const keys = await q('select object_key, thumb_key from media where device_id = $1', [deviceId], c);
        await queueDeletion(keys.flatMap((k) => [k.object_key, k.thumb_key]), c);
      }
      for (const t of TABLES[cat]) await q(`delete from ${t} where device_id = $1`, [deviceId], c);
    }
    if (category === 'all') await q('delete from notifications where device_id = $1', [deviceId], c);
  });
  broadcast('data_deleted', deviceId);
}
