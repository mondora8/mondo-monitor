import {
  createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scrypt, timingSafeEqual,
} from 'node:crypto';
import { promisify } from 'node:util';
import { config } from './config.js';

const scryptAsync = promisify(scrypt);

/** AES-256-GCM. Output: v1.<iv>.<tag>.<ciphertext>, base64url. */
export function encrypt(plain) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', config.encryptionKey, iv);
  const body = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), body.toString('base64url')].join('.');
}
export function decrypt(value) {
  if (value == null) return null;
  const [v, iv, tag, body] = value.split('.');
  if (v !== 'v1') throw new Error('unknown ciphertext version');
  const d = createDecipheriv('aes-256-gcm', config.encryptionKey, Buffer.from(iv, 'base64url'));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(body, 'base64url')), d.final()]).toString('utf8');
}

const N = 2 ** 15, R = 8, P = 3;
const opts = { N, r: R, p: P, maxmem: 128 * 1024 * 1024 };
export async function hashPassword(pw) {
  const salt = randomBytes(16);
  const key = await scryptAsync(pw, salt, 32, opts);
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}
const DUMMY = `scrypt$${Buffer.alloc(16).toString('base64')}$${Buffer.alloc(32).toString('base64')}`;
/** With no stored hash, still does the work, so response time does not reveal which accounts exist. */
export async function verifyPassword(pw, stored) {
  const [, salt, key] = (stored || DUMMY).split('$');
  const got = await scryptAsync(pw, Buffer.from(salt, 'base64'), 32, opts);
  return timingSafeEqual(got, Buffer.from(key, 'base64')) && Boolean(stored);
}

export const sha256 = (s) => createHash('sha256').update(s).digest('hex');
export const newToken = () => randomBytes(32).toString('base64url');

// No I, L, O, U, 0 or 1: the code is typed by hand.
const ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';
export function newEnrollmentCode() {
  let s = '';
  while (s.length < 10) {
    const b = randomBytes(1)[0];
    if (b < 240) s += ALPHABET[b % ALPHABET.length];
  }
  return `${s.slice(0, 5)}-${s.slice(5)}`;
}
export const hashEnrollmentCode = (code) =>
  createHmac('sha256', config.jwtSecret).update(`enroll:${code.toUpperCase().replace(/[^A-Z0-9]/g, '')}`).digest('hex');
