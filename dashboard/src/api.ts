export type Role = 'owner' | 'admin' | 'viewer';
export type Admin = { id: string; email: string; name: string; role: Role };
export type Feature = 'activity' | 'text' | 'gallery' | 'location';
export type Device = {
  id: string; name: string; manufacturer: string; model: string; androidVersion: string; appVersion: string;
  battery: number | null; charging: boolean | null; online: boolean; lastSeenAt: string | null;
  monitoring: 'inactive' | 'active' | 'limited' | 'blocked';
  permissions: { activity?: boolean; text?: boolean; gallery?: 'full' | 'partial' | 'none'; location?: 'precise' | 'approximate' | 'none' };
  features: Partial<Record<Feature, boolean>>; registeredAt: string; locationIntervalSec: number; syncOriginalMedia: boolean;
};
export type Point = { id: number; at: string; lat: number; lng: number; accuracy: number | null; battery: number | null };
export type Notice = { id: number; deviceId: string | null; deviceName: string | null; type: string; detail: string; count: number; at: string; read: boolean };

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

let access: string | null = null;
let refreshing: Promise<Admin | null> | null = null;
let onSignedOut = () => {};
export const setSignedOutHandler = (fn: () => void) => { onSignedOut = fn; };
export const token = () => access;

async function raw(method: string, path: string, body?: unknown) {
  let r: Response;
  try {
    r = await fetch(`/api${path}`, {
      method, credentials: 'same-origin',
      headers: { 'content-type': 'application/json', 'x-requested-with': 'mondo', ...(access && { authorization: `Bearer ${access}` }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'network', 'Cannot reach the server. Check your connection and try again.');
  }
  const text = await r.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* a proxy error page */ }
  if (!r.ok) throw new ApiError(r.status, json?.error || 'error', json?.message || `The server answered ${r.status}`);
  return json;
}

/** Uses the HttpOnly cookie. Returns null when signed out; throws if the server cannot be reached. */
export function refresh(): Promise<Admin | null> {
  refreshing ??= raw('POST', '/auth/refresh').then(
    (r) => { access = r.accessToken; return r.admin as Admin; },
    (e) => { if (e.status === 401) { access = null; return null; } throw e; },
  ).finally(() => { refreshing = null; });
  return refreshing;
}

export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  try {
    return await raw(method, path, body);
  } catch (e) {
    if (!(e instanceof ApiError) || e.status !== 401) throw e;
    if (!await refresh()) { onSignedOut(); throw e; }
    return raw(method, path, body);
  }
}
export const get = <T,>(path: string) => api<T>('GET', path);

export async function login(email: string, password: string): Promise<Admin> {
  const r = await raw('POST', '/auth/login', { email, password });
  access = r.accessToken;
  return r.admin;
}
export async function logout() {
  await raw('POST', '/auth/logout').catch(() => {});
  access = null;
}

export type Push = { topic: string; deviceId: string | null; notificationType?: string; quiet?: boolean };
/** Keeps a socket open, reconnecting with backoff. `onReady` also fires after each reconnect. */
export function connect(onPush: (p: Push) => void, onState: (live: boolean) => void) {
  let ws: WebSocket, stopped = false, delay = 1000, timer = 0;
  const open = () => {
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', kind: 'admin', token: access }));
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.type === 'ready') { delay = 1000; onState(true); } else onPush(m);
    };
    ws.onclose = async (e) => {
      if (stopped) return;
      onState(false);
      if (e.code === 4401) await refresh().then((a) => { if (!a) { stopped = true; onSignedOut(); } }, () => {});
      if (!stopped) timer = window.setTimeout(open, delay);
      delay = Math.min(delay * 2, 30_000);
    };
  };
  open();
  return () => { stopped = true; clearTimeout(timer); ws.close(); };
}
