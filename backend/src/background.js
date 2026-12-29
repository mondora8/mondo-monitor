import { waitUntil } from '@vercel/functions';

/** Work that may finish after the reply. On Vercel the instance is kept alive for it; elsewhere it just runs. */
export function background(promise) {
  waitUntil(Promise.resolve(promise).catch((e) => console.error('background work failed:', e)));
}
