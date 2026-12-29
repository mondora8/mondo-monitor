import { timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { one, q, tx } from '../db.js';
import { decrypt, encrypt, hashPassword, sha256, verifyPassword } from '../crypto.js';
import { issueRefresh, requireRole, revokeFamily, rotateRefresh, signAccess } from '../auth.js';
import { ApiError, notFound, parse } from '../errors.js';
import { attempts } from '../rate-limit.js';
import { audit } from '../records.js';

export const auth = Router();
export const users = Router();

const COOKIE = 'mm_refresh';
const cookie = {
  httpOnly: true, sameSite: 'strict', secure: config.production, path: '/api/auth',
};
const setCookie = (res, token) => res.cookie(COOKIE, token, { ...cookie, maxAge: config.adminRefreshDays * 864e5 });
const publicAdmin = (a) => ({ id: a.id, email: a.email, name: decrypt(a.name_enc), role: a.role });

const email = z.string().trim().toLowerCase().max(200).pipe(z.email());
const password = z.string().min(12, 'use at least 12 characters').max(200);

auth.post('/login', attempts('login-ip', 30),
  attempts('login-account', 10, (req) => `acct:${String(req.body?.email).trim().toLowerCase().slice(0, 200)}`),
  async (req, res) => {
    const b = parse(z.object({ email, password: z.string().max(200) }), req.body);
    const a = await one('select * from admins where email = $1', [b.email]);
    const ok = await verifyPassword(b.password, a?.password_hash);
    if (!ok || a.disabled) {
      await audit(req, 'login.failed', { actor: { type: 'admin', id: a?.id || null, label: b.email } });
      throw new ApiError(401, 'bad_credentials', 'Email or password is incorrect');
    }
    await q('update admins set last_login_at = now() where id = $1', [a.id]);
    await audit(req, 'login.success', { actor: { type: 'admin', id: a.id, label: a.email } });
    setCookie(res, await issueRefresh('admin', a.id));
    res.json({ accessToken: signAccess('admin', a.id), admin: publicAdmin(a) });
  });

/** Creates the first owner. Needs the secret from SETUP_TOKEN, and stops working once an account exists. */
auth.post('/setup', attempts('setup', 10), async (req, res) => {
  const b = parse(z.object({ token: z.string().max(200), email, name: z.string().trim().min(1).max(100), password }), req.body);
  const same = config.setupToken && timingSafeEqual(Buffer.from(sha256(b.token)), Buffer.from(sha256(config.setupToken)));
  if (!same) throw new ApiError(403, 'bad_setup_link', 'This setup link is not valid');
  const hash = await hashPassword(b.password);
  const a = await tx(async (c) => {
    await q('select pg_advisory_xact_lock(727275)', [], c);
    if (await one('select 1 from admins limit 1', [], c)) return null;
    return one(`insert into admins (email, name_enc, password_hash, role, last_login_at) values ($1,$2,$3,'owner', now()) returning *`,
      [b.email, encrypt(b.name), hash], c);
  });
  if (!a) throw new ApiError(409, 'already_set_up', 'The owner account already exists. Sign in instead.');
  await audit(req, 'owner.created', { actor: { type: 'admin', id: a.id, label: a.email } });
  setCookie(res, await issueRefresh('admin', a.id));
  res.status(201).json({ accessToken: signAccess('admin', a.id), admin: publicAdmin(a) });
});

auth.post('/refresh', async (req, res) => {
  // A custom header cannot be sent cross-site without CORS approval, which this API never gives.
  if (req.get('x-requested-with') !== 'mondo') throw new ApiError(403, 'forbidden');
  const r = await rotateRefresh('admin', req.cookies[COOKIE]);
  const a = await one('select * from admins where id = $1 and not disabled', [r.id]);
  if (!a) throw new ApiError(401, 'invalid_refresh', 'Sign in again');
  setCookie(res, r.refresh);
  res.json({ accessToken: signAccess('admin', a.id), admin: publicAdmin(a) });
});

auth.post('/logout', async (req, res) => {
  await revokeFamily(req.cookies[COOKIE]);
  res.clearCookie(COOKIE, cookie).status(204).end();
});

auth.post('/password', requireRole('viewer'), attempts('password', 10), async (req, res) => {
  const b = parse(z.object({ current: z.string().max(200), next: password }), req.body);
  const a = await one('select * from admins where id = $1', [req.admin.id]);
  if (!await verifyPassword(b.current, a.password_hash)) throw new ApiError(400, 'bad_credentials', 'Current password is incorrect');
  await q('update admins set password_hash = $2 where id = $1', [a.id, await hashPassword(b.next)]);
  await q('update refresh_tokens set revoked_at = now() where admin_id = $1 and revoked_at is null', [a.id]);
  setCookie(res, await issueRefresh('admin', a.id));
  await audit(req, 'password.changed');
  res.status(204).end();
});

const role = z.enum(['owner', 'admin', 'viewer']);
const uuid = z.uuid();

users.use(requireRole('owner'));
users.get('/', async (_req, res) => {
  const rows = await q('select * from admins order by created_at');
  res.json(rows.map((a) => ({ ...publicAdmin(a), disabled: a.disabled, lastLoginAt: a.last_login_at })));
});
users.post('/', async (req, res) => {
  const b = parse(z.object({ email, name: z.string().trim().min(1).max(100), role, password }), req.body);
  const a = await one(`insert into admins (email, name_enc, role, password_hash) values ($1,$2,$3,$4)
    on conflict (email) do nothing returning *`, [b.email, encrypt(b.name), b.role, await hashPassword(b.password)]);
  if (!a) throw new ApiError(409, 'exists', 'An account with this email already exists');
  await audit(req, 'user.created', { detail: { email: b.email, role: b.role } });
  res.status(201).json(publicAdmin(a));
});
users.patch('/:id', async (req, res) => {
  const id = parse(uuid, req.params.id);
  const b = parse(z.object({ role: role.optional(), disabled: z.boolean().optional() }), req.body);
  if (id === req.admin.id) throw new ApiError(400, 'self', 'You cannot change your own role or access');
  const a = await one(`update admins set role = coalesce($2, role), disabled = coalesce($3, disabled)
                        where id = $1 returning *`, [id, b.role, b.disabled]);
  if (!a) throw notFound('Account');
  if (b.disabled) await q('update refresh_tokens set revoked_at = now() where admin_id = $1 and revoked_at is null', [id]);
  await audit(req, 'user.updated', { detail: { email: a.email, ...b } });
  res.json({ ...publicAdmin(a), disabled: a.disabled });
});
users.delete('/:id', async (req, res) => {
  const id = parse(uuid, req.params.id);
  if (id === req.admin.id) throw new ApiError(400, 'self', 'You cannot delete your own account');
  const a = await one('delete from admins where id = $1 returning email', [id]);
  if (!a) throw notFound('Account');
  await audit(req, 'user.deleted', { detail: { email: a.email } });
  res.status(204).end();
});
