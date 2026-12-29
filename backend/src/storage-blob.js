import { BlobNotFoundError, del, head, issueSignedToken, presignUrl } from '@vercel/blob';

/** A private Vercel Blob store. Nothing in it opens without a link signed here. */
export function blobDriver() {
  let reader;
  // One read delegation signs many links locally, instead of a call to Vercel per thumbnail.
  const readToken = async () => {
    if (!reader || reader.until < Date.now() + 15 * 60e3) {
      const until = Date.now() + 60 * 60e3;
      reader = { until, token: issueSignedToken({ operations: ['get'], validUntil: until }) };
      reader.token.catch(() => { reader = undefined; });
    }
    return reader.token;
  };
  return {
    async uploadUrl(pathname, contentType, size) {
      const validUntil = Date.now() + 60 * 60e3;
      const token = await issueSignedToken({ pathname, operations: ['put'], validUntil, maximumSizeInBytes: size });
      const { presignedUrl } = await presignUrl(token, {
        operation: 'put', access: 'private', pathname, validUntil, maximumSizeInBytes: size, addRandomSuffix: false, allowOverwrite: true,
      });
      return { url: presignedUrl, headers: { 'x-api-version': '12', 'x-vercel-blob-access': 'private', 'x-content-type': contentType } };
    },
    async viewUrl(pathname) {
      const { presignedUrl } = await presignUrl(await readToken(), {
        operation: 'get', access: 'private', pathname, validUntil: Date.now() + 10 * 60e3,
      });
      return presignedUrl;
    },
    async objectSize(pathname) {
      try {
        return (await head(pathname)).size;
      } catch (e) {
        if (e instanceof BlobNotFoundError) return null;
        throw e;
      }
    },
    async remove(keys) { await del(keys); return []; },
  };
}
