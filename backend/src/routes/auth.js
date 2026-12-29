import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { config } from '../config.js';
import { one, q } from '../db.js';
import { decrypt, encrypt, hashPassword, verifyPassword } from '../crypto.js';
import { issueRefresh, requireRole, revokeFamily, rotateRefresh, signAccess } from '../auth.js';
import { ApiError, notFound, parse } from '../errors.js';
import { audit } from '../records.js';

export const auth = Router();
export const users = Router();

const COOKIE = 'mm_refresh';
const cookie = {
  httpOnly: true, sameSite: 'strict', secure: config.production, path: '/api/auth',
};
const setCookie = (res, token) => res.cookie(COOKIE, token, { ...cookie, maxAge: config.adminRefreshDays * 864e5 });
const publicAdmin = (a) => ({ id: a.id, email: a.email, name: decrypt(a.name_enc), role: a.role });

const limiter = (windowMs, limit, keyGenerator) => rateLimit({
  windowMs, limit, standardHeaders: 'draft-7', legacyHeaders: false, skipSuccessfulRequests: true,
  ...(keyGenerator && { keyGenerator }),
  handler: (_q, res) => res.status(429).json({ error: 'too_many_attempts', message: 'Too many attempts. Wait 15 minutes and try again.' }),
});
const email = z.string().trim().toLowerCase().max(200).pipe(z.email());
const password = z.string().min(12, 'use at least 12 characters').max(200);

auth.post('/login', limiter(15 * 60e3, 30),
  limiter(15 * 60e3, 10, (req) => `acct:${String(req.body?.email).trim().toLowerCase().slice(0, 200)}`),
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

auth.post('/password', requireRole('viewer'), limiter(15 * 60e3, 10), async (req, res) => {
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
