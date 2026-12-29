// Runs during a Vercel build. Only production builds may touch the database and the file store.
if (process.env.VERCEL_ENV !== 'production') console.log('Not a production build: database and storage left alone.');
else {
  if (process.env.BLOB_READ_WRITE_TOKEN) await import('./check-storage.mjs');
  if (process.env.DATABASE_URL) {
    // Schema changes need a direct connection, not the pooled one.
    process.env.DATABASE_URL = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
    await import('../src/migrate-cli.js');
  } else console.log('No database connected yet: skipped.');
}
