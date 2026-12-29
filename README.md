# Mondo Monitor

Consent-based Android device monitoring with a web admin dashboard.

| Folder | What it is |
|---|---|
| `android/` | The phone app: Kotlin, Jetpack Compose, a foreground service and the Mondo keyboard |
| `backend/` | Node.js, Express, PostgreSQL, WebSockets, S3, JWT with rotating refresh tokens |
| `dashboard/` | React and Tailwind CSS. The backend serves its build |

## Run it locally

Needs Node 22+ and PostgreSQL.

```bash
cd backend && npm install && cp .env.example .env
```

Fill in `.env`: `DATABASE_URL`, two secrets from `openssl rand -base64 32`, and `BOOTSTRAP_OWNER_EMAIL` / `BOOTSTRAP_OWNER_PASSWORD` (12+ characters). For local storage without AWS, use:

```
S3_BUCKET=mondo-media
S3_ENDPOINT=http://localhost:4568
S3_FORCE_PATH_STYLE=true
AWS_ACCESS_KEY_ID=S3RVER
AWS_SECRET_ACCESS_KEY=S3RVER
```

For a phone on your network, use your computer's address instead of `localhost` in `S3_ENDPOINT`.
Variables already set in your shell win over `.env`; check this if S3 rejects the access key.

```bash
cd dashboard && npm install && npm run build
```
```bash
cd backend && npm run dev:s3
```
```bash
cd backend && npm run dev
```

Open http://localhost:8080. **Add device** gives a registration code. Without a phone, use the simulator, which goes through the real device API and labels itself "Simulated":

```bash
cd backend && npm run simulate -- http://localhost:8080 ABCDE-FGHJK
```

## The Android app

Open `android/` in Android Studio, or build from the command line (JDK 17+, Android SDK 37.1):

```bash
cd android && ./gradlew assembleDebug
```

Debug builds may use `http://` for local testing. Release builds only accept `https://`. For a release, create a key as shown in `keystore.properties.example`, then run `./gradlew bundleRelease`.

## Put it online

`docker-compose.yml` runs the app, PostgreSQL and Caddy (automatic HTTPS) on one server. The steps are at the top of the file. Any host that runs an always-on container also works. This is the best setup: phones keep a live connection and the dashboard updates at once.

- **S3**: a private bucket with "Block all public access" on. Give the server the rights in `docs/s3-policy.json`. No CORS setup is needed.
- **Google Maps**: enable the Maps JavaScript API, create a key restricted to your dashboard's address, set `GOOGLE_MAPS_API_KEY`.
- **Run one copy of the server.** Live updates are kept in memory, so a second copy would miss some of them.
- **Back up `DATA_ENCRYPTION_KEY`** somewhere other than the database backups. Without it, names, locations and typed text cannot be read.

### Hosting on Vercel

`vercel.json` and `api/index.mjs` run the same server as a Vercel Function. A connection held open all day would use up a small plan, so in this mode:

- phones check in every `CHECKIN_SEC` (60) while the screen is on and every `IDLE_CHECKIN_SEC` (1200) while it is off, and send what they collected with it. Location points keep the time they were taken;
- a phone counts as offline when a check-in is half as long again overdue;
- the dashboard asks for changes every 4 seconds while its tab is visible;
- housekeeping (retention, second pass of deletions) runs once a day.

1. Create a Vercel project from this repository.
2. Under Storage, create a **private** Blob store and a Postgres database (Neon), and connect both to the project. That sets `BLOB_READ_WRITE_TOKEN` and `DATABASE_URL`.
3. Add these variables for Production: `NODE_ENV=production` is set by Vercel itself; add `JWT_SECRET`, `DATA_ENCRYPTION_KEY`, `CRON_SECRET`, `SETUP_TOKEN` (random values), `CHECKIN_SEC=60`, and on a free plan `MAX_STORAGE_MB`, `MAX_UPLOADS_PER_MONTH` and `MAX_MEDIA_MB`.
4. Deploy, then open `https://<your address>/setup#<SETUP_TOKEN>` and create the owner account. The link works once.

Keep a copy of `DATA_ENCRYPTION_KEY` somewhere safe. Without it the stored data cannot be read. Vercel's free Hobby plan is for personal, non-commercial use.

## Tests

```bash
cd backend && npm test
```

This wipes the database in `DATABASE_URL`, which must have "test" in its name (default `mondo_test`).

```bash
cd android && MONDO_TEST_SERVER="http://localhost:8080 owner@example.com your-password" ./gradlew testDebugUnitTest
```

With `MONDO_TEST_SERVER` set, the app's real networking code runs against your backend. Without it, those tests are skipped.

## How it behaves

- **Consent is enforced twice.** The phone collects nothing before the person agrees, and the server refuses data for anything not covered by the current consent record.
- **The status is measured, not assumed.** *Monitoring* means every agreed permission works. *Partly working* and *Blocked* mean some or all are missing.
- **No hidden mode.** If notifications are switched off, collection stops. The app always has its launcher icon.
- **The keyboard records one field**: the message box in Mondo Monitor. In every other app and field it only types. Password fields, card numbers and bank accounts are left out, on the phone and again on the server.
- **Only the phone can switch monitoring on.** An administrator can change the location interval, but not what is shared.

### Limits set by Android

- **Doze**: when the phone lies still for a long time, Android cuts its network. It then shows as offline and catches up at the next maintenance window.
- **After a restart**, location resumes by itself only with "Allow all the time". Otherwise the notification says to open the app.
- **Some manufacturers** (Xiaomi, Huawei, Samsung and others) stop background apps aggressively. Exempt the app from battery optimisation there.
- **Installed apps** means apps with a launcher icon. Listing everything needs `QUERY_ALL_PACKAGES`, which Google Play restricts.
- **Force stop** ends everything until the app is opened again.

### Before using it with real people

Monitoring a person usually has legal conditions: information, consent that is freely given, a stated purpose, limited retention. These differ by country, and consent from employees is often not considered free. Get advice for your case. For Google Play, set `isMonitoringTool` in `AndroidManifest.xml` to the right value, publish a privacy policy, and declare background location, photo access and the special-use foreground service.

## Security summary

| Area | What is done |
|---|---|
| Transport | HTTPS required in production, HSTS, `wss://`, release app refuses cleartext |
| Stored data | AES-256-GCM for names, locations, typed text, file names and event details. App names, usage times and battery level are not encrypted by the app, so also turn on disk encryption for the database |
| Media | Private bucket, signed links that expire (10 minutes to view, 1 hour to upload) |
| Sign-in | scrypt, rate limits, 15-minute access tokens, rotating refresh tokens in an HttpOnly cookie, reuse detection |
| Roles | Owner, admin, viewer. Checked against the database on every request |
| Records | Audit log and consent log refuse edits and deletes in the database |
| Deletion | By category, by device, from the dashboard or the phone, including S3. Automatic after `RETENTION_DAYS` |
| On the phone | Tokens and queued data encrypted with an Android Keystore key, no backups |
