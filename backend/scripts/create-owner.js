// Usage: OWNER_PASSWORD='...' npm run create-owner -- you@example.com "Your name"
import { migrate, one, pool } from '../src/db.js';
import { encrypt, hashPassword } from '../src/crypto.js';
const [email, name = 'Owner'] = process.argv.slice(2);
const pw = process.env.OWNER_PASSWORD || '';
if (!email?.includes('@') || pw.length < 12) {
  console.error("Usage: OWNER_PASSWORD='at least 12 characters' npm run create-owner -- you@example.com \"Your name\"");
  process.exit(1);
}
await migrate();
const r = await one(`insert into admins (email, name_enc, password_hash, role) values ($1,$2,$3,'owner')
  on conflict (email) do nothing returning id`, [email.trim().toLowerCase(), encrypt(name), await hashPassword(pw)]);
console.log(r ? 'Owner created.' : 'That email already has an account; nothing changed.');
await pool.end();
