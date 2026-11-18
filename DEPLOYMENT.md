# Production Deployment Guide — Monthly Billing System

This document provides a comprehensive guide for deploying the **Monthly Billing System (ICDS West Bengal)** into a production cloud environment.

---

## 1. System Architecture Overview

- **Backend API:** Node.js (v18+, v20+, v22+, v24+) with Express 5, raw parameterized PostgreSQL queries (`pg`), and security middleware (`helmet`, `cors`, `express-rate-limit`, `bcrypt`, `jsonwebtoken`).
- **Database:** PostgreSQL (v14–v17) with repeat-safe, checksum-verified migration runner (`backend/src/migrate.js`).
- **Frontend SPA:** React 18, Vite 6, Tailwind CSS, Lucide icons, and bilingual Noto Sans Bengali typography.
- **Client-Side OCR:** Self-hosted Tesseract.js (WebAssembly / Web Worker) with Bengali (`ben`) and English (`eng`) models stored statically in `/public`. Processing is 100% private and runs entirely within the user's browser.
- **Print / PDF Engine:** High-fidelity client-side CSS `@media print` formatting rendering Form 1 and Form 2 to exact A4 landscape specifications.

---

## 2. Backend Deployment

### Prerequisites & Node.js Version
- **Runtime:** Node.js `>= 18.0.0` (LTS 20.x or 22.x recommended).
- **Package Manager:** npm `>= 9.0.0`.

### Installation & Execution
```bash
# Navigate to backend directory
cd backend

# Install production dependencies
npm ci --only=production

# Run database migrations
npm run migrate

# Start the production server
npm start
```

### Backend Environment Variables

Configure the following environment variables on your hosting provider (e.g., Render, Railway, Fly.io, AWS ECS, DigitalOcean):

| Variable Name | Required | Default | Description |
| :--- | :--- | :--- | :--- |
| `NODE_ENV` | **Yes** | `development` | Set to `production`. Disables verbose errors and strictly blocks mock email delivery. |
| `PORT` | No | `3000` | Port on which the Express server listens. Automatically provided by most PaaS hosts. |
| `TRUST_PROXY` | **Yes** | `1` | Number of reverse proxy hops to trust (set `1` for Render, Railway, Fly.io, Cloudflare). |
| `DATABASE_URL` | **Yes** | - | PostgreSQL connection URI: `postgresql://user:pass@host:5432/dbname?sslmode=require`. |
| `DB_SSL` | No | `false` | Explicitly set `true` to require SSL for database connections. |
| `DB_SSL_REJECT_UNAUTHORIZED` | No | `true` | Set `false` only if your managed cloud database uses self-signed certificates. |
| `DB_POOL_MAX` | No | `20` | Maximum concurrent connections in the PostgreSQL client pool. |
| `DB_IDLE_TIMEOUT` | No | `30000` | Milliseconds before an idle PostgreSQL client is closed (default: 30s). |
| `DB_CONNECT_TIMEOUT` | No | `5000` | Milliseconds before a connection attempt times out (default: 5s). |
| `JWT_SECRET` | **Yes** | - | Cryptographically secure random string (minimum 32-64 characters) for signing auth tokens. |
| `CORS_ORIGIN` | **Yes** | - | Comma-separated list of allowed frontend production domains (e.g. `https://billing.example.org,https://awc-billing.vercel.app`). |
| `EMAIL_PROVIDER` | **Yes** | `resend` | Active transactional email provider: `resend` or `smtp`. (`mock` is forbidden in production). |
| `RESEND_API_KEY` | Conditional | - | API key from Resend (required if `EMAIL_PROVIDER=resend`). |
| `EMAIL_FROM` | **Yes** | `onboarding@resend.dev` | Sender address (must use a verified domain in production, e.g. `ICDS Billing <noreply@yourdomain.com>`). |
| `SMTP_HOST` | Conditional | - | SMTP relay hostname (required if `EMAIL_PROVIDER=smtp`, e.g. `smtp-relay.brevo.com`). |
| `SMTP_PORT` | Conditional | `587` | SMTP port (`587` for TLS, `465` for SSL). |
| `SMTP_SECURE` | Conditional | `false` | Set `true` if connecting to port 465. |
| `SMTP_USER` | Conditional | - | SMTP authentication username. |
| `SMTP_PASS` | Conditional | - | SMTP authentication password / API key. |

### Health Check Endpoint
- **URL:** `GET /api/health`
- **Success Response (HTTP 200):**
  ```json
  {
    "status": "ok",
    "message": "API and database are healthy",
    "database": "connected",
    "latencyMs": 12,
    "uptime": 3600,
    "timestamp": "2026-11-16T00:00:00.000Z"
  }
  ```
- **Failure Response (HTTP 503):** Returns `database: "disconnected"` and masks internal connection strings in production.

---

## 3. PostgreSQL Database Provisioning & Management

### Supported Services
Compatible with any standard PostgreSQL 14+ database, including free-tier cloud options:
- **Neon** (Serverless PostgreSQL with SSL)
- **Supabase** (Managed PostgreSQL)
- **Railway** / **Render PostgreSQL**

### Migration Execution
Migrations are forward-only, repeat-safe, and checksum-verified:
```bash
npm run migrate
```
- Migration records are persisted in `schema_migrations`.
- Tampering with applied migration files triggers a checksum mismatch warning to prevent database corruption.
- Migration `007_remove_bank_details.sql` safely drops legacy bank columns if migrating from an earlier version.

### Backup & Recovery Strategy
- **Automated Logical Backups:** Schedule daily `pg_dump` cron jobs:
  ```bash
  pg_dump -Fc --no-acl --no-owner "$DATABASE_URL" > "backup_$(date +%Y%m%d).dump"
  ```
- **Restoration:**
  ```bash
  pg_restore --clean --if-exists --no-acl --no-owner -d "$DATABASE_URL" backup_filename.dump
  ```

---

## 4. Frontend Deployment

### Prerequisites & Build
```bash
# Navigate to frontend directory
cd frontend

# Install dependencies
npm ci

# Build optimized production bundle
npm run build
```
- **Output Directory:** `frontend/dist/`
- Host the `dist/` directory on any modern static hosting service:
  - **Vercel**
  - **Cloudflare Pages**
  - **Netlify**
  - **AWS S3 + CloudFront**

### Frontend Environment Configuration
Create an environment variable on your static hosting dashboard:

| Variable Name | Required | Example | Description |
| :--- | :--- | :--- | :--- |
| `VITE_API_URL` | **Yes** (if separate domain) | `https://api.yourdomain.org` | Base URL of the backend API. Strips duplicate `/api` prefixes automatically. |

### Static Assets & Web Worker Requirements
The frontend includes self-hosted OCR models and WebAssembly workers in `/dist/`:
- `/tessdata/ben.traineddata.gz` (Bengali OCR model: ~1.37 MB)
- `/tessdata/eng.traineddata.gz` (English OCR model: ~2.95 MB)
- `/tesseract/worker.min.js` (Web Worker: ~111 KB)
- `/tesseract/core/` (WebAssembly LSTM binaries: ~2.85 MB)

**Recommended Cache Headers for Static Host:**
- HTML (`index.html`): `Cache-Control: no-cache, must-revalidate`
- JavaScript/CSS (`/assets/*`): `Cache-Control: public, max-age=31536000, immutable`
- OCR Assets (`/tessdata/*`, `/tesseract/*`): `Cache-Control: public, max-age=604800, stale-while-revalidate=86400`

---

## 5. Email & Transactional OTP Configuration

### Production Verification Requirements
Registration requires a 6-digit email OTP. In production, configure **one** of the following:

#### Option A: Resend with Custom Domain (Recommended Free Tier)
1. Add your custom domain (or subdomain, e.g., `billing.yourdomain.org`) in your [Resend Dashboard](https://resend.com/domains).
2. Configure the required DNS records (SPF, DKIM, MX).
3. Set in backend environment variables:
   ```env
   EMAIL_PROVIDER=resend
   RESEND_API_KEY=re_your_api_key_here
   EMAIL_FROM=ICDS Monthly Billing <notifications@billing.yourdomain.org>
   ```

#### Option B: Transactional SMTP Relay (e.g. Brevo Free Tier)
1. Register for a free account at [Brevo](https://www.brevo.com/) (300 emails/day free tier).
2. Generate an SMTP key.
3. Set in backend environment variables:
   ```env
   EMAIL_PROVIDER=smtp
   SMTP_HOST=smtp-relay.brevo.com
   SMTP_PORT=587
   SMTP_SECURE=false
   SMTP_USER=your_brevo_account_email
   SMTP_PASS=your_brevo_smtp_master_key
   EMAIL_FROM=ICDS Monthly Billing <notifications@yourdomain.com>
   ```

*Security Guard:* Setting `EMAIL_PROVIDER=mock` when `NODE_ENV=production` will cause the server to immediately throw a runtime error, preventing accidental unverified account creation in production.

---

## 6. Post-Deployment Verification Checklist

Once deployed, perform the following smoke tests:

1. [ ] **Health Endpoint:** Verify `https://api.yourdomain.org/api/health` returns HTTP 200 with `database: "connected"`.
2. [ ] **CORS Verification:** Open browser DevTools on your frontend domain; verify API network requests succeed without CORS preflight blocks.
3. [ ] **Guest Billing Calculation:** Select October 2026, enter test attendance (e.g. 4 mothers, 16 children on Oct 1), and verify Form 1 (1.24 kg rice) and Form 2 (₹141.96 financial claim).
4. [ ] **Form 1 & Form 2 PDF Generation:** Click "Print / Save as PDF" in both English and Bengali digit modes; confirm A4 landscape preview renders cleanly.
5. [ ] **User Registration & OTP:** Register a new user with a real email address; verify OTP arrives in inbox within 60 seconds.
6. [ ] **Centre Profile & OCR:** Upload a sample document scan in Centre Profile; verify Bengali/English numeral extraction and save the profile.
7. [ ] **Month History & Persistence:** Save a month, reload the application, and verify history list displays the saved month.
8. [ ] **Graceful Shutdown:** Trigger a deployment restart; verify in-flight requests drain without dropping active database transactions.
