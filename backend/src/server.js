import { createServer } from 'node:http';
import { config } from './config.js';
import { migrate, one, pool, q } from './db.js';
import { encrypt, hashPassword } from './crypto.js';
import { createApp } from './app.js';
import { attachRealtime } from './realtime.js';
import { applyStatus, sweepOffline } from './device-state.js';
import { statusSchema } from './routes/device.js';
import { parse } from './errors.js';
import { housekeeping } from './jobs.js';

async function bootstrapOwner() {
  if (!config.ownerEmail || !config.ownerPassword) return;
  if (await one('select 1 from admins limit 1')) return;
  if (config.ownerPassword.length < 12) throw new Error('BOOTSTRAP_OWNER_PASSWORD must be at least 12 characters');
  await q(`insert into admins (email, name_enc, password_hash, role) values ($1,$2,$3,'owner')`,
    [config.ownerEmail.trim().toLowerCase(), encrypt('Owner'), await hashPassword(config.ownerPassword)]);
  console.log('Created the first owner account.');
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
    setInterval(guard(housekeeping), 3600e3),
  ];
  guard(housekeeping)();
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
