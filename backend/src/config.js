function need(name) {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required environment variable ${name}. See backend/.env.example.`);
  return v;
}
const int = (name, d) => {
  const n = Number(process.env[name] ?? d);
  if (!Number.isFinite(n)) throw new Error(`${name} must be a number`);
  return n;
};

const encryptionKey = Buffer.from(need('DATA_ENCRYPTION_KEY'), 'base64');
if (encryptionKey.length !== 32) throw new Error('DATA_ENCRYPTION_KEY must be 32 bytes, base64 encoded');
const jwtSecret = need('JWT_SECRET');
if (jwtSecret.length < 32) throw new Error('JWT_SECRET must be at least 32 characters');

export const config = {
  production: process.env.NODE_ENV === 'production',
  port: int('PORT', 8080),
  databaseUrl: need('DATABASE_URL'),
  databaseSsl: process.env.DATABASE_SSL === 'true',
  jwtSecret,
  encryptionKey,
  accessTtlSec: int('ACCESS_TOKEN_TTL_SEC', 900),
  adminRefreshDays: int('ADMIN_REFRESH_DAYS', 7),
  deviceRefreshDays: int('DEVICE_REFRESH_DAYS', 180),
  trustProxy: int('TRUST_PROXY_HOPS', 1),
  // Set on hosts such as Vercel where nothing may stay connected all day: phones then check in every
  // CHECKIN_SEC while in use (IDLE_CHECKIN_SEC with the screen off), and dashboards ask for changes.
  checkInSec: int('CHECKIN_SEC', 0),
  idleCheckInSec: int('IDLE_CHECKIN_SEC', 1200),
  cronSecret: process.env.CRON_SECRET || '',
  // One-time secret for creating the first owner in the browser at /setup.
  setupToken: process.env.SETUP_TOKEN || '',
  // A Vercel Blob store is used when its token is present, S3 otherwise.
  blob: Boolean(process.env.BLOB_READ_WRITE_TOKEN),
  // 0 means no limit.
  maxStorageBytes: int('MAX_STORAGE_MB', 0) * 1024 * 1024,
  maxUploadsPerMonth: int('MAX_UPLOADS_PER_MONTH', 0),
  s3: {
    bucket: process.env.BLOB_READ_WRITE_TOKEN ? '' : need('S3_BUCKET'),
    region: process.env.S3_REGION || 'us-east-1',
    endpoint: process.env.S3_ENDPOINT || undefined,
    publicEndpoint: process.env.S3_PUBLIC_ENDPOINT || process.env.S3_ENDPOINT || undefined,
    forcePathStyle: process.env.S3_FORCE_PATH_STYLE === 'true',
  },
  maxMediaBytes: int('MAX_MEDIA_MB', 500) * 1024 * 1024,
  mapsKey: process.env.GOOGLE_MAPS_API_KEY || '',
  retentionDays: int('RETENTION_DAYS', 90),
  offlineAfterSec: int('OFFLINE_AFTER_SEC', 90),
  ownerEmail: process.env.BOOTSTRAP_OWNER_EMAIL || '',
  ownerPassword: process.env.BOOTSTRAP_OWNER_PASSWORD || '',
};

export const APP_PACKAGE = 'com.mondo.monitor';
export const FEATURES = ['activity', 'text', 'gallery', 'location'];
