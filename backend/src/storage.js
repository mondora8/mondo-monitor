import {
  DeleteObjectsCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { config } from './config.js';
import { q } from './db.js';

const make = (endpoint) => new S3Client({
  region: config.s3.region, endpoint, forcePathStyle: config.s3.forcePathStyle,
  requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED',
});
const s3 = make(config.s3.endpoint);
// Signatures cover the host name, so links must be signed for the address the phone and browser use.
const signer = make(config.s3.publicEndpoint);
const Bucket = config.s3.bucket;

export const uploadUrl = (Key, ContentType, ContentLength) =>
  getSignedUrl(signer, new PutObjectCommand({ Bucket, Key, ContentType, ContentLength }), {
    expiresIn: 3600, signableHeaders: new Set(['content-type', 'content-length', 'host']),
  });

export const viewUrl = (Key, ContentType) =>
  getSignedUrl(signer, new GetObjectCommand({
    Bucket, Key, ResponseContentType: ContentType, ResponseCacheControl: 'private, max-age=300',
  }), { expiresIn: 600 });

/** Size in bytes, or null when the object is not there. Other S3 errors are thrown. */
export async function objectSize(Key) {
  try {
    return (await s3.send(new HeadObjectCommand({ Bucket, Key }))).ContentLength;
  } catch (e) {
    if (e?.$metadata?.httpStatusCode === 404) return null;
    throw e;
  }
}

export const queueDeletion = (keys, client) =>
  q('insert into storage_deletions(key) select unnest($1::text[]) on conflict do nothing', [keys], client);

/** Deletes queued objects; whatever S3 does not confirm stays queued for the next run. */
export async function drainDeletions() {
  for (;;) {
    const rows = await q(`select key from storage_deletions
       where deleted_at is null or queued_at < now() - interval '70 minutes' order by attempts, queued_at limit 500`);
    if (!rows.length) return;
    const keys = rows.map((r) => r.key);
    let failed = new Set(keys);
    try {
      const r = await s3.send(new DeleteObjectsCommand({ Bucket, Delete: { Objects: keys.map((Key) => ({ Key })) } }));
      failed = new Set((r.Errors || []).map((e) => e.Key));
    } catch (e) {
      console.error('S3 delete failed, will retry:', e.message);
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
