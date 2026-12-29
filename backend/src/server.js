import { createServer } from 'node:http';
import { config } from './config.js';
import { migrate, one, pool, q } from './db.js';
import { encrypt, hashPassword } from './crypto.js';
import { createApp } from './app.js';
import { attachRealtime } from './realtime.js';
import { applyStatus, sweepOffline } from './device-state.js';
import { statusSchema } from './routes/device.js';
import { parse } from './errors.js';
import { drainDeletions, queueDeletion } from './storage.js';

async function bootstrapOwner() {
  if (!config.ownerEmail || !config.ownerPassword) return;
  if (await one('select 1 from admins limit 1')) return;
  if (config.ownerPassword.length < 12) throw new Error('BOOTSTRAP_OWNER_PASSWORD must be at least 12 characters');
  await q(`insert into admins (email, name_enc, password_hash, role) values ($1,$2,$3,'owner')`,
    [config.ownerEmail.trim().toLowerCase(), encrypt('Owner'), await hashPassword(config.ownerPassword)]);
  console.log('Created the first owner account.');
}

export async function applyRetention() {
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
  await q('delete from refresh_tokens where expires_at < now()');
  await q("delete from enrollment_codes where expires_at < now() - interval '1 day'");
}

export async function start(port = config.port) {
  await migrate();
  await bootstrapOwner();
  const server = createServer(createApp());
  const stopRealtime = attachRealtime(server, {
    onStatus: (id, raw) => applyStatus(id, parse(statusSchema, raw ?? {}), true),
  });
  const guard = (fn) => () => fn().catch((e) => console.error('background job failed:', e.message));
  const timers = [
    setInterval(guard(() => sweepOffline(config.offlineAfterSec)), Math.min(15, config.offlineAfterSec / 2) * 1000),
    setInterval(guard(async () => { await applyRetention(); await drainDeletions(); }), 3600e3),
  ];
  guard(async () => { await applyRetention(); await drainDeletions(); })();
  await new Promise((r) => server.listen(port, r));
  return {
    port: server.address().port,
    async stop() {
      timers.forEach(clearInterval);
      stopRealtime();
      await new Promise((r) => { server.close(r); server.closeAllConnections(); });
      await pool.end();
    },
  };
}

if (process.argv[1] === import.meta.filename) {
  const s = await start();
  console.log(`Mondo Monitor is listening on port ${s.port}`);
  for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, () => s.stop().then(() => process.exit(0)));
}
