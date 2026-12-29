// Registers a simulated phone and keeps it connected, sending generated data through the real API.
// Usage: npm run simulate -- http://localhost:8080 ABCDE-FGHJK
import sharp from 'sharp';
import { DeviceClient } from './device-client.js';

const [server, code] = process.argv.slice(2);
if (!server || !code) { console.error('Usage: npm run simulate -- <server address> <registration code>'); process.exit(1); }
const d = new DeviceClient(server.replace(/\/$/, ''));
const { config } = await d.enroll(code, { manufacturer: 'Simulated', model: 'Phone' });
const perms = { activity: true, text: true, gallery: 'full', location: 'precise' };
await d.consent({ activity: true, text: true, gallery: true, location: true }, perms);

const apps = [['com.sim.chat', 'Chat'], ['com.sim.maps', 'Maps'], ['com.sim.mail', 'Mail'], ['com.sim.video', 'Video player'], ['com.sim.browser', 'Browser'], ['com.sim.camera', 'Camera']];
const iso = (t) => new Date(t).toISOString();
const localDay = (t) => { const x = new Date(t); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
const items = [];
let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
for (let back = 9; back >= 0; back--) {
  const base = new Date(); base.setDate(base.getDate() - back); base.setHours(7, 30, 0, 0);
  let t = back ? base.getTime() : Math.min(base.getTime(), Date.now() - 3 * 3600e3);
  while (t < Math.min(base.getTime() + 14 * 3600e3, Date.now() - 60e3)) {
    const start = t;
    for (let i = 0; i < 1 + rnd() * 3; i++) {
      const len = 30e3 + rnd() * 14 * 60e3, end = Math.min(t + len, Date.now());
      items.push({ type: 'session', kind: 'app', package: apps[Math.floor(rnd() ** 1.6 * apps.length)][0], day: localDay(t), at: iso(t), endedAt: iso(end) });
      t = end + 1000;
    }
    items.push({ type: 'session', kind: 'screen', package: '', day: localDay(start), at: iso(start), endedAt: iso(Math.min(t, Date.now())) });
    t += rnd() * 90 * 60e3;
  }
}
let lat = 40.4168, lng = -3.7038;
const step = () => { lat += (rnd() - 0.4) * 0.002; lng += (rnd() - 0.4) * 0.002; return { type: 'location', at: iso(Date.now()), lat, lng, accuracy: 5 + rnd() * 20, battery: 78 }; };
for (let m = 60; m > 0; m -= 5) items.push({ ...step(), at: iso(Date.now() - m * 60e3) });
items.push({ type: 'event', name: 'app_opened', day: localDay(Date.now()), at: iso(Date.now()) },
  { type: 'text', app: 'com.mondo.monitor', field: 'Check-in', at: iso(Date.now()), text: 'Simulated check-in: arrived on site.' });
for (let i = 0; i < items.length; i += 400) await d.sync(items.slice(i, i + 400), i ? undefined : apps.map(([p, l]) => ({ package: p, label: l, version: '1.0', installedAt: '2026-01-05T10:00:00Z' })));
for (let i = 0; i < 6; i++) {
  const svg = (w) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${w}" viewBox="0 0 10 10"><rect width="10" height="10" fill="hsl(${150 + i * 25} 35% ${35 + i * 5}%)"/><circle cx="${2 + i}" cy="4" r="2" fill="hsl(40 70% 75%)"/><text x="5" y="9" font-size="1" fill="#fff" text-anchor="middle">SIMULATED ${i + 1}</text></svg>`);
  await d.upload({ clientId: `sim-${i}`, kind: 'photo', mime: 'image/jpeg', name: `simulated-${i + 1}.jpg`, width: 1200, height: 1200, takenAt: iso(Date.now() - i * 864e5) },
    await sharp(svg(1200)).jpeg().toBuffer(), await sharp(svg(400)).jpeg().toBuffer());
}
let interval = 300;
if (config.checkInSec) {
  // Hosts without WebSockets: check in, and take settings and sync requests from the answer.
  for (;;) {
    const r = await d.checkIn({ battery: 78, charging: false, permissions: perms }, config.checkInSec);
    interval = r.config.locationIntervalSec;
    if (r.sync) { await d.sync([step()]); console.log('Sync requested by the dashboard'); }
    console.log('Checked in. Press Ctrl+C to go offline.');
    await new Promise((f) => setTimeout(f, config.checkInSec * 1000));
  }
}
const send = () => d.status({ battery: 78, charging: false, permissions: perms });
await d.connect((m) => {
  if (m.type === 'config') { interval = m.config.locationIntervalSec; console.log('Location interval is now', interval, 's'); }
  if (m.type === 'sync') { d.sync([step()]); console.log('Sync requested by the dashboard'); }
  if (m.type === 'removed') { console.log('Removed by an administrator'); process.exit(0); }
});
send(); setInterval(send, 30e3);
let last = Date.now(); setInterval(() => { if (Date.now() - last >= interval * 1000) { last = Date.now(); d.sync([step()]).catch(() => {}); } }, 1000);
d.ws.on('close', () => process.exit(0));
console.log('Simulated phone is connected. Press Ctrl+C to go offline.');
