// Runs during a Vercel build. Only production builds may touch the database, and only once it is connected.
if (process.env.VERCEL_ENV !== 'production') console.log('Not a production build: database left alone.');
else if (!process.env.DATABASE_URL) console.log('No database connected yet: skipped.');
else {
  // Schema changes need a direct connection, not the pooled one.
  process.env.DATABASE_URL = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
  await import('../src/migrate-cli.js');
}
