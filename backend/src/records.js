import { one, q } from './db.js';
import { broadcast } from './realtime.js';

export async function audit(req, action, { device = null, detail = {}, actor, once = false } = {}) {
  const a = actor || (req?.admin ? { type: 'admin', id: req.admin.id, label: req.admin.email }
    : req?.device ? { type: 'device', id: req.device.id, label: req.device.model } : { type: 'system', id: null, label: 'system' });
  // The dashboard refetches as data arrives; log a viewing once per 10 minutes, not per refresh.
  if (once && await one(`select 1 from audit_logs where actor_id = $1 and action = $2
        and device_id is not distinct from $3 and at > now() - interval '10 minutes' limit 1`, [a.id, action, device])) return;
  await q(`insert into audit_logs (actor_type, actor_id, actor_label, action, device_id, detail, ip)
           values ($1,$2,$3,$4,$5,$6,$7)`, [a.type, a.id, a.label, action, device, detail, req?.ip || null]);
}

/** Routine arrivals (media, location) within an hour fold into one notification with a count. */
const FOLD = new Set(['media_uploaded', 'location_update']);
export async function notify(deviceId, type, detail = '', count = 1) {
  let id;
  if (FOLD.has(type)) {
    const row = await one(
      `update notifications set count = count + $3, at = now(), detail = $4 where id =
         (select id from notifications where device_id = $1 and type = $2 and at > now() - interval '1 hour'
           order by at desc limit 1) returning id`, [deviceId, type, count, detail]);
    if (row) {
      id = row.id;
      await q('delete from notification_reads where notification_id = $1', [id]);
    }
  }
  if (!id) {
    ({ id } = await one('insert into notifications (device_id, type, detail, count) values ($1,$2,$3,$4) returning id',
      [deviceId, type, detail, count]));
  }
  broadcast('notifications', deviceId, { notificationType: type, quiet: FOLD.has(type) });
}
