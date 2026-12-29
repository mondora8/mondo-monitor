// A minimal stand-in for the phone that speaks the real device API. Used by the tests and the simulator.
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';

export class DeviceClient {
  constructor(baseUrl) { this.base = baseUrl; }
  async call(method, path, body) {
    const r = await fetch(`${this.base}/api/device${path}`, {
      method, headers: { 'content-type': 'application/json', authorization: `Bearer ${this.access || ''}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    const json = text ? JSON.parse(text) : null;
    if (!r.ok) throw Object.assign(new Error(json?.message || r.statusText), { status: r.status, code: json?.error });
    return json;
  }
  async enroll(code, info = {}) {
    const r = await this.call('POST', '/enroll', {
      code, manufacturer: 'Simulated', model: 'Test phone', androidVersion: '16', sdkInt: 36, appVersion: 'simulator', ...info,
    });
    this.id = r.deviceId; this.access = r.accessToken; this.refresh = r.refreshToken;
    return r;
  }
  consent(features, permissions) {
    return this.call('POST', '/consent', { features, permissions, noticeVersion: 'simulator', notice: 'Simulated consent notice' });
  }
  sync(items, apps) {
    return this.call('POST', '/sync', { items: items.map((i) => ({ id: randomUUID(), ...i })), apps });
  }
  async upload(meta, bytes, thumb) {
    const init = await this.call('POST', '/media/init', { ...meta, size: bytes.length, thumbSize: thumb.length });
    if (init.done) return init;
    const put = async ({ url, headers }, body, type) => {
      const r = await fetch(url, { method: 'PUT', body, headers: { 'content-type': type, ...headers } });
      if (!r.ok) throw new Error(`upload failed: ${r.status} ${await r.text()}`);
    };
    await put(init.thumb, thumb, 'image/jpeg');
    if (init.original) await put(init.original, bytes, meta.mime);
    return { ...init, ...(await this.call('POST', `/media/${init.id}/complete`, {})) };
  }
  connect(onMessage = () => {}) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`${this.base.replace(/^http/, 'ws')}/ws`);
      ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', kind: 'device', token: this.access })));
      ws.on('message', (m) => {
        const msg = JSON.parse(m);
        if (msg.type === 'ready') resolve(ws); else onMessage(msg);
      });
      ws.on('error', reject);
      this.ws = ws;
    });
  }
  checkIn(status, nextSec) { return this.call('POST', '/status', { ...status, nextSec }); }
  status(status) { this.ws.send(JSON.stringify({ type: 'status', status })); }
}
