import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { pool } from './db.js';
import { ApiError } from './errors.js';
import { sha256 } from './crypto.js';
import { housekeeping } from './jobs.js';
import { auth, users } from './routes/auth.js';
import { device } from './routes/device.js';
import { devices, misc } from './routes/devices.js';

export function createApp() {
  const app = express();
  app.set('trust proxy', config.trustProxy);
  app.get('/healthz', async (_req, res) => {
    await pool.query('select 1');
    res.json({ ok: true });
  });
  app.use((req, _res, next) => {
    if (config.production && !req.secure) throw new ApiError(403, 'https_required', 'Use HTTPS');
    next();
  });

  const s3 = config.blob ? 'https://*.private.blob.vercel-storage.com' : config.s3.publicEndpoint ? new URL(config.s3.publicEndpoint).origin : 'https://*.amazonaws.com';
  const google = ['https://*.googleapis.com', 'https://*.gstatic.com', 'https://*.google.com', 'https://*.googleusercontent.com'];
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", ...google, 'blob:'],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com'],
        imgSrc: ["'self'", 'data:', 'blob:', s3, ...google],
        mediaSrc: ["'self'", s3],
        connectSrc: ["'self'", 'data:', 'blob:', ...google],
        workerSrc: ['blob:'],
        frameAncestors: ["'none'"],
        upgradeInsecureRequests: config.production ? [] : null,
      },
    },
    strictTransportSecurity: config.production,
    // Maps checks the referring site against the key's allowed list.
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  }));
  app.use(express.json({ limit: '4mb' }), cookieParser());

  app.use('/api', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  // Vercel calls this once a day with the secret; other hosts run the same work on a timer.
  app.get('/api/cron/daily', async (req, res) => {
    if (!config.cronSecret || sha256(req.get('authorization') || '') !== sha256(`Bearer ${config.cronSecret}`)) throw new ApiError(401, 'unauthorized');
    await housekeeping();
    res.json({ ok: true });
  });
  app.use('/api/auth', auth);
  app.use('/api/users', users);
  app.use('/api/device', device);
  app.use('/api/devices', devices);
  app.use('/api', misc);
  app.use('/api', () => { throw new ApiError(404, 'not_found', 'No such endpoint'); });

  const dist = fileURLToPath(new URL('../../dashboard/dist', import.meta.url));
  if (existsSync(dist)) {
    app.use('/assets', express.static(`${dist}/assets`, { immutable: true, maxAge: '1y', fallthrough: false }));
    app.use(express.static(dist));
    app.get('/{*path}', (_req, res) => res.sendFile(`${dist}/index.html`));
  }

  app.use((err, req, res, _next) => {
    const status = err.status || 500;
    if (status >= 500) console.error(req.method, req.path, err);
    res.status(status).json({
      error: err.code && status < 500 ? String(err.code) : status < 500 ? 'bad_request' : 'server_error',
      message: status < 500 ? err.message : 'Something went wrong on the server',
    });
  });
  return app;
}
