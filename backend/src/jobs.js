import { config } from './config.js';
import { q } from './db.js';
import { drainDeletions, queueDeletion } from './storage.js';

export async function applyRetention() {
  await q("delete from changes where at < now() - interval '1 day'");
  await q('delete from rate_hits where reset_at < now()');
  await q('delete from refresh_tokens where expires_at < now()');
  await q("delete from enrollment_codes where expires_at < now() - interval '1 day'");
  if (config.retentionDays <= 0) return;
  const d = [config.retentionDays];
  const old = "< now() - make_interval(days => $1)";
  await q(`delete from locations where at ${old}`, d);
  await q(`delete from text_entries where at ${old}`, d);
  await q(`delete from activity_events where at ${old}`, d);
  await q(`delete from usage_sessions where started_at ${old}`, d);
  await q(`delete from notifications where at ${old}`, d);
  const media = await q(`delete from media where coalesce(uploaded_at, created_at) ${old}
      or (status = 'pending' and created_at < now() - interval '7 days') returning object_key, thumb_key`, d);
  if (media.length) await queueDeletion(media.flatMap((m) => [m.object_key, m.thumb_key]));
}
export async function housekeeping() { await applyRetention(); await drainDeletions(); }
