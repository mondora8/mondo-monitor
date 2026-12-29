import { blobDriver } from './storage-blob.js';
import { s3Driver } from './storage-s3.js';
import { config } from './config.js';
import { q } from './db.js';

/** uploadUrl gives { url, headers } for a plain PUT; objectSize gives bytes, or null when the object is not there. */
const driver = config.blob ? blobDriver() : s3Driver();
export const { uploadUrl, viewUrl, objectSize } = driver;

export const queueDeletion = (keys, client) =>
  q('insert into storage_deletions(key) select unnest($1::text[]) on conflict do nothing', [keys], client);

/** Deletes queued objects; whatever storage does not confirm stays queued for the next run. */
export async function drainDeletions() {
  for (;;) {
    const rows = await q(`select key from storage_deletions
       where deleted_at is null or queued_at < now() - interval '70 minutes' order by attempts, queued_at limit 500`);
    if (!rows.length) return;
    const keys = rows.map((r) => r.key);
    let failed = new Set(keys);
    try {
      failed = new Set(await driver.remove(keys));
    } catch (e) {
      console.error('storage delete failed, will retry:', e.message);
    }
    const ok = keys.filter((k) => !failed.has(k));
    await q("delete from storage_deletions where key = any($1) and queued_at < now() - interval '70 minutes'", [ok]);
    await q('update storage_deletions set deleted_at = now() where key = any($1)', [ok]);
    if (failed.size) {
      await q('update storage_deletions set attempts = attempts + 1 where key = any($1)', [[...failed]]);
      return;
    }
  }
}
