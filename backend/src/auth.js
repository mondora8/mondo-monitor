import jwt from 'jsonwebtoken';
import { randomUUID } from 'node:crypto';
import { config } from './config.js';
import { one, q, tx } from './db.js';
import { decrypt, newToken, sha256 } from './crypto.js';
import { ApiError } from './errors.js';

export function signAccess(kind, id) {
  return jwt.sign({ kind }, config.jwtSecret, {
    subject: id, expiresIn: config.accessTtlSec, algorithm: 'HS256', issuer: 'mondo-monitor',
  });
}
export function verifyAccess(token, kind) {
  try {
    const p = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'], issuer: 'mondo-monitor' });
    if (p.kind !== kind) throw new Error('wrong kind');
    return p;
  } catch {
    throw new ApiError(401, 'invalid_token', 'Sign in again');
  }
}

const col = (kind) => (kind === 'admin' ? 'admin_id' : 'device_id');
const days = (kind) => (kind === 'admin' ? config.adminRefreshDays : config.deviceRefreshDays);

export async function issueRefresh(kind, id, familyId = randomUUID(), client) {
  const token = newToken();
  await q(
    `insert into refresh_tokens (${col(kind)}, family_id, token_hash, expires_at)
     values ($1,$2,$3, now() + make_interval(days => $4))`,
    [id, familyId, sha256(token), days(kind)], client,
  );
  return token;
}

/**
 * Rotates a refresh token. Replaying a rotated token revokes its whole family, because either the
 * thief or the owner is holding a stale copy. A 60-second grace covers a phone (or a second
 * browser tab) that never received the reply to its last refresh.
 */
export async function rotateRefresh(kind, token) {
  const fail = new ApiError(401, 'invalid_refresh', 'Sign in again');
  if (!token) throw fail;
  const out = await tx(async (c) => {
    const row = await one(
      `select *, ${col(kind)} as subject, expires_at < now() as expired,
              rotated_at is not null and rotated_at < now() - interval '60 seconds' as replayed
         from refresh_tokens where token_hash = $1 for update`, [sha256(token)], c);
    if (!row || !row.subject || row.revoked_at || row.expired) return null;
    if (row.replayed) {
      await q('update refresh_tokens set revoked_at = now() where family_id = $1 and revoked_at is null', [row.family_id], c);
      return null;
    }
    await q('update refresh_tokens set rotated_at = coalesce(rotated_at, now()) where id = $1', [row.id], c);
    return { id: row.subject, refresh: await issueRefresh(kind, row.subject, row.family_id, c) };
  });
  if (!out) throw fail;
  return out;
}
export async function revokeFamily(token) {
  if (!token) return;
  await q(`update refresh_tokens set revoked_at = now() where revoked_at is null and family_id =
           (select family_id from refresh_tokens where token_hash = $1)`, [sha256(token)]);
}

const bearer = (req) => (req.get('authorization') || '').replace(/^Bearer /, '');

export async function loadAdmin(token) {
  const p = verifyAccess(token, 'admin');
  const a = await one('select * from admins where id = $1 and not disabled', [p.sub]);
  if (!a) throw new ApiError(401, 'invalid_token', 'Sign in again');
  return { id: a.id, email: a.email, name: decrypt(a.name_enc), role: a.role, exp: p.exp };
}

/** The role is read from the database on every request, so a demotion or lockout is immediate. */
const RANK = { viewer: 0, admin: 1, owner: 2 };
export const requireRole = (min) => async (req, _res, next) => {
  req.admin = await loadAdmin(bearer(req));
  if (RANK[req.admin.role] < RANK[min]) throw new ApiError(403, 'forbidden', 'Your role does not allow this');
  next();
};

export async function loadDevice(token) {
  const p = verifyAccess(token, 'device');
  const d = await one('select * from devices where id = $1', [p.sub]);
  if (!d) throw new ApiError(410, 'device_removed', 'This device is no longer registered');
  return d;
}
export const requireDevice = async (req, _res, next) => {
  req.device = await loadDevice(bearer(req));
  next();
};
