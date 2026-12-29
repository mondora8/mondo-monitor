import { WebSocketServer } from 'ws';
import { z } from 'zod';
import { loadAdmin, loadDevice } from './auth.js';
import { background } from './background.js';
import { config } from './config.js';
import { q } from './db.js';

const admins = new Set();
const devices = new Map(); // device id -> socket

/**
 * Tells dashboards that something changed, never what it now says: they refetch over the API, where
 * the role check runs. That way a viewer's socket cannot leak a location or message.
 */
export function broadcast(topic, deviceId = null, extra = {}) {
  if (config.checkInSec) return background(q('insert into changes (topic, device_id, extra) values ($1,$2,$3)', [topic, deviceId, extra]));
  const msg = JSON.stringify({ topic, deviceId, ...extra });
  for (const ws of admins) if (ws.readyState === ws.OPEN) ws.send(msg);
}
export function sendToDevice(id, msg) {
  const ws = devices.get(id);
  if (!ws || ws.readyState !== ws.OPEN) return false;
  ws.send(JSON.stringify(msg));
  return true;
}
export function dropDevice(id) {
  sendToDevice(id, { type: 'removed' });
  devices.get(id)?.close(4410, 'device removed');
}

const hello = z.object({ type: z.literal('auth'), kind: z.enum(['admin', 'device']), token: z.string() });

export function attachRealtime(server, { onStatus }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    const { pathname } = new URL(req.url, 'http://x');
    const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',').pop().trim();
    if (pathname !== '/ws' || (config.production && proto !== 'https')) return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws));
  });

  wss.on('connection', (ws) => {
    let device = null, authed = false, chain = Promise.resolve();
    ws.alive = true;
    ws.on('pong', () => { ws.alive = true; });
    ws.on('error', () => {});
    // Tokens travel in the first message, not the URL, so they stay out of proxy logs.
    const authTimer = setTimeout(() => ws.close(4401, 'not authenticated'), 10_000);
    let expiry;

    const handle = async (raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return ws.close(4400, 'bad message'); }
      if (!authed) {
        const h = hello.safeParse(msg);
        if (!h.success) return ws.close(4401, 'not authenticated');
        try {
          if (h.data.kind === 'admin') {
            const a = await loadAdmin(h.data.token);
            // Closing at token expiry makes the dashboard come back with a freshly checked one.
            expiry = setTimeout(() => ws.close(4401, 'token expired'), Math.max(0, a.exp * 1000 - Date.now()));
            admins.add(ws);
          } else {
            device = await loadDevice(h.data.token);
            devices.get(device.id)?.close(4409, 'replaced');
            devices.set(device.id, ws);
          }
        } catch (e) {
          return ws.close(e.status === 410 ? 4410 : 4401, e.code || 'not authenticated');
        }
        clearTimeout(authTimer);
        authed = true;
        ws.send(JSON.stringify({ type: 'ready' }));
        return;
      }
      if (device && msg.type === 'status') {
        try {
          await onStatus(device.id, msg.status);
        } catch (e) {
          if (e.status === 410) return ws.close(4410, 'device removed');
          console.error('status message failed:', e.message);
        }
      }
    };
    // One at a time, in order: a status must not overtake the authentication before it.
    ws.on('message', (raw) => { chain = chain.then(() => handle(raw)).catch((e) => console.error(e)); });
    ws.on('close', () => {
      clearTimeout(authTimer);
      clearTimeout(expiry);
      admins.delete(ws);
      if (device && devices.get(device.id) === ws) devices.delete(device.id);
    });
  });

  const ping = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive) { ws.terminate(); continue; }
      ws.alive = false;
      ws.ping();
    }
  }, 30_000);
  return () => { clearInterval(ping); for (const ws of wss.clients) ws.terminate(); };
}
