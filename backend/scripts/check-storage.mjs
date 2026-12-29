// Proves that the Blob store accepts uploads the way phones send them, is private, and deletes.
import { randomUUID } from 'node:crypto';
import { blobDriver } from '../src/storage-blob.js';

const store = blobDriver();
const key = `selftest/${randomUUID()}.jpg`;
const body = Buffer.from('mondo storage check');
const must = (ok, what) => { if (!ok) throw new Error(`Storage check failed: ${what}`); };
try {
  const { url, headers } = await store.uploadUrl(key, 'image/jpeg', body.length);
  const put = await fetch(url, { method: 'PUT', body, headers: { 'content-type': 'image/jpeg', ...headers } });
  must(put.ok, `upload answered ${put.status} ${(await put.text()).slice(0, 300)}`);
  must(await store.objectSize(key) === body.length, 'size after upload');
  const view = await store.viewUrl(key);
  const got = await fetch(view);
  must(got.ok && Buffer.from(await got.arrayBuffer()).equals(body), `view answered ${got.status}`);
  must(got.headers.get('content-type')?.startsWith('image/jpeg'), `view type ${got.headers.get('content-type')}`);
  must(!(await fetch(view.split('?')[0])).ok, 'the file opens without a signed link');
  const big = await store.uploadUrl(key, 'image/jpeg', 4);
  must(!(await fetch(big.url, { method: 'PUT', body, headers: { 'content-type': 'image/jpeg', ...big.headers } })).ok, 'a larger file than announced was accepted');
} finally {
  await store.remove([key]);
}
must(await store.objectSize(key) === null, 'file still there after deletion');
console.log('Storage check passed: upload, view, private, size limit, delete.');
