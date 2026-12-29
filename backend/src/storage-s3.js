import {
  DeleteObjectsCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { config } from './config.js';

export function s3Driver() {
  const make = (endpoint) => new S3Client({
    region: config.s3.region, endpoint, forcePathStyle: config.s3.forcePathStyle,
    requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED',
  });
  const s3 = make(config.s3.endpoint);
  // Signatures cover the host name, so links must be signed for the address the phone and browser use.
  const signer = make(config.s3.publicEndpoint);
  const Bucket = config.s3.bucket;
  return {
    async uploadUrl(Key, ContentType, ContentLength) {
      const url = await getSignedUrl(signer, new PutObjectCommand({ Bucket, Key, ContentType, ContentLength }), {
        expiresIn: 3600, signableHeaders: new Set(['content-type', 'content-length', 'host']),
      });
      return { url, headers: {} };
    },
    viewUrl: (Key, ContentType) => getSignedUrl(signer, new GetObjectCommand({
      Bucket, Key, ResponseContentType: ContentType, ResponseCacheControl: 'private, max-age=300',
    }), { expiresIn: 600 }),
    async objectSize(Key) {
      try {
        return (await s3.send(new HeadObjectCommand({ Bucket, Key }))).ContentLength;
      } catch (e) {
        if (e?.$metadata?.httpStatusCode === 404) return null;
        throw e;
      }
    },
    /** Returns the keys that were not deleted. */
    async remove(keys) {
      const r = await s3.send(new DeleteObjectsCommand({ Bucket, Delete: { Objects: keys.map((Key) => ({ Key })) } }));
      return (r.Errors || []).map((e) => e.Key);
    },
  };
}
