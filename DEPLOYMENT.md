# Production Deployment Guide — Monthly Billing System

This document provides the authoritative, production-validated guide for deploying the **Monthly Billing System (ICDS West Bengal)** into a cloud environment.

---

## 1. System Architecture Overview

- **Backend API:** Node.js 24.x (Express 5), raw parameterized PostgreSQL queries (`pg`), and security middleware (`helmet`, `cors`, `express-rate-limit`, `bcrypt`, `jsonwebtoken`).
- **Database:** PostgreSQL (v14–v17, Neon Serverless) with repeat-safe, checksum-verified migration runner (`backend/src/migrate.js`).
- **Frontend SPA:** React 18, Vite 6, Tailwind CSS, Lucide icons, and bilingual Noto Sans Bengali typography.
- **Client-Side OCR:** Self-hosted Tesseract.js (WebAssembly / Web Worker) with Bengali (`ben`) and English (`eng`) models stored statically in `/public`. Processing is 100% private and runs entirely within the user's browser.
- **Print / PDF Engine:** High-fidelity client-side CSS `@media print` formatting rendering Form 1 and Form 2 to exact A4 landscape specifications.

---

## 2. Node.js Runtime Pinning

The application is application-validated on **Node.js v24.14.1**. Node 22 and Node 26 are currently untested in this repository and must not be used without separate verification.

Runtime pinning is enforced across local and cloud environments through:
1. **Package Manifests:** `backend/package.json` and `frontend/package.json` specify:
   ```json
   "engines": {
     "node": "^24.0.0",
     "npm": ">=10.0.0"
   }
   ```
2. **Runtime Version Files:** `.node-version` containing `24.14.1` exists at the repository root, in `backend/.node-version`, and in `frontend/.node-version`. Both Render and Cloudflare Pages automatically detect this file.
3. **Cloudflare Pages Environment Variable:** Explicitly configure `NODE_VERSION=24.14.1` in the Cloudflare Pages dashboard to guarantee Node 24 is used during Vite bundling.

---

## 3. Backend Deployment (Render)

### Prerequisites & Node.js Version
- **Runtime:** Node.js 24.x (`^24.0.0`).
- **Package Manager:** npm `>= 10.0.0`.

### Hosting Options & Execution Commands

#### Option A: Render Free Web Service (Controlled Zero-Cost Pilot)
- **Instance Specs:** 512 MB RAM, shared CPU. Free tier spins down after 15 minutes of inactivity (30–50s cold start). Outbound SMTP ports (25, 465, 587) are blocked; transactional email must use Resend via HTTPS (Port 443).
- **Build Command:**
  ```bash
  npm ci
  ```
- **Start Command (Chained Migration Execution):**
  ```bash
  DATABASE_URL="$DIRECT_URL" npm run migrate && npm start
  ```
  *PowerShell Equivalent for local testing:*
  ```powershell
  $env:DATABASE_URL = $env:DIRECT_URL; npm run migrate; npm start
  ```

#### Option B: Render Starter Web Service (Minimum-Cost Production)
- **Instance Specs:** 512 MB RAM, 0.5 vCPU ($7.00/month). 24/7 Always-On (zero cold starts). Outbound SMTP (Port 587) is unblocked for Brevo SMTP.
- **Build Command:**
  ```bash
  npm ci
  ```
- **Pre-Deploy Command (Dedicated Migration Step):**
  ```bash
  DATABASE_URL="$DIRECT_URL" npm run migrate
  ```
- **Start Command:**
  ```bash
  npm start
  ```

### Backend Environment Variables

Configure the following environment variables in the Render Dashboard (**Environment** tab):

| Variable Name | Required | Example / Default | Description |
| :--- | :--- | :--- | :--- |
| `NODE_ENV` | **Yes** | `production` | Set to `production`. Disables stack traces and strictly forbids mock email delivery. |
| `PORT` | No | `3000` | Port for Express listener. Automatically assigned by Render. |
| `TRUST_PROXY` | **Yes** | `1` | Number of reverse proxy hops to trust for rate-limiting. Set `1` for Render. |
| `DATABASE_URL` | **Yes** | `postgresql://user:pass@ep-xxx-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require` | **Neon Pooled Connection String.** Used by application runtime for connection pooling via PgBouncer. |
| `DIRECT_URL` | **Yes** | `postgresql://user:pass@ep-xxx.ap-southeast-1.aws.neon.tech/neondb?sslmode=require` | **Neon Direct Connection String.** Used for DDL migrations, `pg_dump`, and `pg_restore`. |
| `DB_SSL` | No | `true` | Required for Neon/Supabase cloud databases. |
| `DB_SSL_REJECT_UNAUTHORIZED` | No | `true` | Set `false` only if using self-signed internal certificates. |
| `DB_POOL_MAX` | No | `20` | Max client connections in the PostgreSQL pool. |
| `DB_IDLE_TIMEOUT` | No | `30000` | Milliseconds before an idle client is closed (30s). |
| `DB_CONNECT_TIMEOUT` | No | `5000` | Milliseconds before a connection attempt times out (5s, safely absorbs Neon compute wake-up). |
| `JWT_SECRET` | **Yes** | *(64-char random)* | Cryptographically secure random string for signing JWT tokens. |
| `CORS_ORIGIN` | **Yes** | `https://monthly-billing-system.pages.dev` | Comma-separated list of allowed frontend production origins. |
| `EMAIL_PROVIDER` | **Yes** | `resend` or `smtp` | Active email provider. Use `resend` on Render Free; `smtp` on Render Starter. |
| `RESEND_API_KEY` | Conditional | `re_...` | API key from Resend (required if `EMAIL_PROVIDER=resend`). |
| `EMAIL_FROM` | **Yes** | `ICDS Billing <noreply@yourdomain.com>` | Sender address (must use a verified custom domain on Resend for external workers). |
| `SMTP_HOST` | Conditional | `smtp-relay.brevo.com` | SMTP relay hostname (required if `EMAIL_PROVIDER=smtp`). |
| `SMTP_PORT` | Conditional | `587` | SMTP port (587 for TLS). |
| `SMTP_SECURE` | Conditional | `false` | Set `false` for port 587 STARTTLS. |
| `SMTP_USER` | Conditional | `your_brevo_account_email` | Brevo SMTP username. |
| `SMTP_PASS` | Conditional | `your_brevo_smtp_master_key` | Brevo SMTP master key. |

### Health Check Endpoint
- **URL:** `GET /api/health`
- **Success Response (HTTP 200):**
  ```json
  {
    "status": "ok",
    "message": "API and database are healthy",
    "database": "connected",
    "latencyMs": 14,
    "uptime": 3600,
    "timestamp": "2026-11-18T14:00:00.000Z"
  }
  ```
- **Failure Response (HTTP 503):** Returns `database: "disconnected"` and masks internal connection strings in production.

---

## 4. PostgreSQL Database Provisioning (Neon)

### Dual Endpoint Strategy
Neon separates runtime connection pooling from direct DDL compute access:
1. **Pooled Endpoint (`-pooler` in hostname):** Used for standard application queries in `DATABASE_URL`. Operates via PgBouncer in transaction mode.
2. **Direct Endpoint (no `-pooler` in hostname):** Used in `DIRECT_URL` for DDL migrations, `pg_dump`, and `pg_restore`. PgBouncer transaction mode rejects session-level locks and parameters required by migration and dump tools.

### Safe Migration Execution
To execute migrations against the direct endpoint without permanently replacing the application's pooled `DATABASE_URL`:
- **Linux / Render / CI:**
  ```bash
  DATABASE_URL="$DIRECT_URL" npm run migrate
  ```
- **Windows PowerShell:**
  ```powershell
  $env:DATABASE_URL = $env:DIRECT_URL; npm --prefix backend run migrate
  ```

### Deterministic Migration Architecture & Preflight Invariants (Milestone 8E-1)

The migration runner (`backend/src/migrate.js`) enforces a strictly ordered, closed-world, zero-drift pipeline executed via a single command:
```bash
npm run migrate
```

#### 1. Canonical Migration Sequence (Closed-World Policy)
All migrations execute in a single authoritative, immutable order:
1. `001_create_user_profiles.sql`
2. `002_update_months_table.sql`
3. `003_add_localization_preferences.sql`
4. `004_add_otp_cooldown.sql`
5. `005_case_insensitive_email.sql`
6. `006_holiday_categories_and_seed_wb_2026.sql`
7. `007_remove_bank_details.sql`
8. `milestone7a_lifecycle_and_inventory.sql` *(formally registered between 007 and 008)*
9. `008_schedule_and_confirmation_architecture.sql`
10. `009_restore_submission_validation_invariants.sql`
11. `010_fix_daily_issue_confirmation_schema_drift.sql`
12. `011_harden_daily_issue_confirmation_defensive_lookup.sql`

- **Closed-World Discovery:** Any `.sql` file in `backend/migrations/` that is not registered in the canonical sequence immediately aborts execution with `UNAPPROVED_MIGRATION_FILE` before any database queries execute.
- **Checksum Verification:** Every migration file is verified against its stored SHA-256 hash (`content.trim()`). Any unexpected drift or file tampering aborts execution immediately.
- **Atomic Transaction Wrapper Normalization:** For `milestone7a_lifecycle_and_inventory.sql`, an SQL-aware lexical state scanner replaces outer `BEGIN;` and `COMMIT;` statements with comments, allowing the runner's single atomic transaction to safely encapsulate both the DDL execution and the `schema_migrations` audit record.

#### 2. Milestone 7A Prerequisite Verification Gate
Immediately before migration `008_schedule_and_confirmation_architecture.sql` executes, the runner invokes an exhaustive preflight verification gate (`verifyMilestone7aPrerequisites`):
- **Role Isolation:** Asserts `billing_func_owner` exists as a `NOLOGIN, NOINHERIT` role, and verifies via recursive CTE that `app_user` possesses zero direct or transitive membership in `billing_func_owner`.
- **Public Schema ACL:** Asserts via `aclexplode()` that `PUBLIC` (`grantee = 0`) has NO `CREATE` privilege on schema `public`.
- **Target Tables & Columns:** Asserts all 4 Milestone 7A tables (`operational_incidents`, `inventory_events`, `borrowed_stock_liabilities`, `audit_logs`), 6 extended columns on `months`, and 9 extended columns on `daily_records`.
- **Lifecycle & Calendar Constraints:** Asserts `chk_months_status`, `chk_daily_records_issues_non_negative`, `chk_daily_records_attendance_non_negative`, and `uq_daily_records_month_date`.
- **Authoritative 15-Routine Matrix:** Asserts exactly 15 Milestone 7A routines exist in `public`, verifying identity arguments, return types, ownership by `billing_func_owner`, fixed search paths, and that exactly **8 privileged routines** have `prosecdef = true`, `PUBLIC` execution revoked (`grantee = 0`), and execution granted strictly to `app_user`.
- **Authoritative 8-Trigger Matrix:** Asserts exactly 8 user-defined triggers exist across the 5 tables with exact `tgtype` bitmasks, timing, and enabled status (`tgenabled = 'O'`).
- **Liability View:** Asserts `v_borrowed_liability_reconciliation` exists.

**Fail-Closed Invariant:** If any preflight requirement is unmet, the runner throws `FATAL_PREFLIGHT_ABORT`. Migration `008` is **never executed and never recorded**, leaving the database safely at its pre-008 state without partial drift.

---

## 5. Reconciled Backup & Disaster Recovery Policy

### Authoritative Backup Schedule
1. **Daily Automated Backup:** Scheduled strictly at **02:00 IST (20:30 UTC)** daily via automated runner.
2. **Pre-Finalization Checkpoint:** Manually triggered snapshot immediately before monthly billing calculations (25th of each month).
3. **Post-Finalization Checkpoint:** Manually triggered snapshot immediately after monthly billing finalization (last day of each month).
4. **Offline Administrative Archive:** Monthly download to an external physical storage drive at month-end.
5. **Periodic Restore Drill:** Executed into an isolated temporary database to empirically verify restore procedures and data integrity.

### Recovery Objectives & Measured Benchmarks
- **Recovery Point Objective (RPO):**
  - **Daily Operations:** **24 Hours** (maximum 1 day of routine attendance records at risk under daily snapshot policy).
  - *Note on Finalization:* Manual snapshots triggered immediately before or after monthly finalization provide point-in-time safety checkpoints; however, **no sub-hour RPO is guaranteed** without continuous Write-Ahead Log (WAL) archiving or point-in-time recovery (PITR).
- **Recovery Time Objective (RTO):**
  - **Measured Local RTO:** **0.58 seconds** (empirically measured during local validation drill restoring 10 core tables, 7 migrations, 26 holidays, and synthetic records into an isolated database).
  - **Estimated Cloud RTO:** **15 to 30 Minutes** `[Estimated / Cloud-Untested]` (estimated duration for network transfer, compute provisioning, and Neon cloud database restoration).

> [!WARNING]
> **Local Backups Are Not Disaster Recovery:**
> Local backups stored on the same server or developer workstation protect against logical data corruption, buggy updates, or accidental row deletion. However, they **do not protect** against host destruction, filesystem corruption, datacenter failure, or PaaS provider account loss. True disaster recovery requires replicating encrypted backups to an independent offsite storage provider (e.g., encrypted cloud object storage) or offline air-gapped media.

### Security & Integrity Guarantees

#### 1. Atomic No-Overwrite Archive Publication
Backups are never written directly to their final destination filename:
1. `pg_dump` writes custom-format binary output (`-Fc`) to an exclusively created temporary dump file (`.tmp_dump_*`).
2. GPG encrypts the payload into a temporary staging archive (`.tmp_enc_*`).
3. GPG verifies the staging archive's integrity through a trial dry-run decryption pass to the null device.
4. The verified staging archive is published to its final destination using an atomic hard-link operation (`fs.linkSync`) via `publishArchiveNoOverwrite()`.
5. **Collision Refusal (`EEXIST`):** If the destination filename already exists, `linkSync` fails atomically with `EEXIST`. The publication aborts immediately, and the pre-existing archive is left completely untouched.
6. **Temporary Link Cleanup:** Upon successful link creation, the temporary staging link (`.tmp_enc_*`) is removed.
7. **Fail-Closed Policy:** If the host filesystem does not support hard links (e.g. `EPERM`, `ENOSYS`, `EXDEV`, `ENOTSUP` on FAT32, exFAT, unsupported network mounts, or restricted sandbox containers), the utility fails closed with an explicit error. It **never** silently falls back to `fs.renameSync()` or an unsafe overwrite.
8. Incomplete, corrupt, or colliding archives are never exposed under final production filenames.

#### 2. Temporary Plaintext Staging Security & Signal Limits
- Plaintext dump files are created with exclusive creation (`wx` flag) and restricted POSIX permissions (`0600` - owner read/write only).
- Best-effort signal handlers (`SIGINT`, `SIGTERM`, `SIGHUP`) terminate running child processes and unlink temporary staging dumps.
- *Limitation:* Uncatchable termination signals (`SIGKILL`, OOM kills, kernel panics, or sudden power loss) cannot trigger software signal handlers; in such catastrophic events, temporary files must be cleaned manually.

#### 3. Strict Restore Target Restrictions & Safeguards
The restore utility enforces multi-layered safety gates:
- **Local-Only Host Enforcement:** Rejects all non-local, remote, or cloud host targets (e.g., `neon.tech`, AWS RDS, external IP addresses).
- **Protected Database Blocklist:** Destructive restoration into `monthly_billing` (active development DB), `postgres` (system admin DB), `neondb` (cloud default), `template0`, and `template1` is strictly refused.
- **Production Environment Lockout:** Restoration is rejected if `NODE_ENV === 'production'`.
- **Identity Disclosure:** Displays database name, host, and port before confirmation (with credentials redacted).
- **Confirmation Requirement:** Requires typing the exact target database name in interactive mode, or passing `--confirm-destructive-restore` in automated scripts.
- **Zero Automatic Migrations:** Restores the exact captured schema and data without automatically running `migrate.js`.
- **Strict Exit-Code Handling:** Every non-zero `pg_restore` exit code is treated as fatal failure; no errors are suppressed.

### Cryptographically Secure Backup & Restore Commands
> [!IMPORTANT]
> Never pass GPG passphrases via command-line arguments (e.g. `--passphrase "$KEY"`), as this exposes the secret in the operating system process table (`ps aux` / `/proc`). Passphrases must be supplied via file descriptor pipes (`--passphrase-fd 0`).

#### Option A: Built-in Application Utilities (Recommended, Cross-Platform)
The repository includes automated, cross-platform backup and restore utilities under `backend/scripts/`:
- **Run Encrypted Backup:**
  ```bash
  # Reads DIRECT_URL, dumps via pg_dump custom format (-Fc), encrypts via GPG AES-256 atomically
  BACKUP_PASSPHRASE="your_secure_passphrase" npm --prefix backend run backup
  ```
- **Run Safe Restoration into Isolated Test Database:**
  ```bash
  # Decrypts archive via stdin pipe and safely restores into target database with safeguards
  BACKUP_PASSPHRASE="your_secure_passphrase" npm --prefix backend run restore -- \
    backend/backups/backup_name.dump.gpg --target-db=monthly_billing_test --confirm-destructive-restore
  ```

#### Option B: Direct Shell CLI Execution

##### Logical Backup Creation (Two-Step Staging to Avoid Stdin Collision):
- **Linux / CI Runner:**
  ```bash
  # 1. Generate custom-format PostgreSQL dump to temporary file
  pg_dump -Fc --no-owner --no-privileges -f "temp_backup.dump" "$DIRECT_URL"

  # 2. Encrypt using GPG AES-256 reading passphrase strictly via stdin
  printf '%s\n' "$BACKUP_PASSPHRASE" | gpg --batch --yes --pinentry-mode loopback \
    --passphrase-fd 0 --symmetric --cipher-algo AES256 \
    -o "backup_$(date +%Y%m%d_%H%M%S).dump.gpg" "temp_backup.dump"

  # 3. Securely remove unencrypted temporary dump
  rm -f "temp_backup.dump"
  ```
- **Windows PowerShell:**
  ```powershell
  # 1. Generate custom-format PostgreSQL dump
  & "C:\Program Files\PostgreSQL\18\bin\pg_dump.exe" -Fc --no-owner --no-privileges -f "temp_backup.dump" "$env:DIRECT_URL"

  # 2. Encrypt using GPG AES-256 with passphrase piped via stdin
  $env:BACKUP_PASSPHRASE | gpg --batch --yes --pinentry-mode loopback `
    --passphrase-fd 0 --symmetric --cipher-algo AES256 `
    -o "backup_$(Get-Date -Format 'yyyyMMdd_HHmmss').dump.gpg" "temp_backup.dump"

  # 3. Securely remove unencrypted temporary dump
  Remove-Item "temp_backup.dump" -Force
  ```

##### Safe Database Restoration (Isolated Local Target Only):
- **Linux:**
  ```bash
  # 1. Decrypt archive to temporary dump using stdin passphrase pipe
  printf '%s\n' "$BACKUP_PASSPHRASE" | gpg --decrypt --batch --yes --pinentry-mode loopback \
    --passphrase-fd 0 -o "restore_temp.dump" "backup_archive.dump.gpg"

  # 2. Restore into target database with clean ownership handling
  pg_restore --clean --if-exists --no-owner --no-privileges -d "$TARGET_DB_URL" "restore_temp.dump"

  # 3. Securely remove unencrypted temporary file
  rm -f "restore_temp.dump"
  ```
- **Windows PowerShell:**
  ```powershell
  # 1. Decrypt archive to temporary dump using stdin passphrase pipe
  $env:BACKUP_PASSPHRASE | gpg --decrypt --batch --yes --pinentry-mode loopback `
    --passphrase-fd 0 -o "restore_temp.dump" "backup_archive.dump.gpg"

  # 2. Restore into target database
  & "C:\Program Files\PostgreSQL\18\bin\pg_restore.exe" --clean --if-exists --no-owner --no-privileges -d "$env:TARGET_DB_URL" "restore_temp.dump"

  # 3. Securely remove unencrypted temporary file
  Remove-Item "restore_temp.dump" -Force
  ```

---

## 6. Frontend Deployment (Cloudflare Pages)

### Build Settings
Configure in the Cloudflare Dashboard under **Workers & Pages** > **Create application** > **Pages** > **Connect to Git**:
- **Framework Preset:** `Vite`
- **Root Directory:** `frontend`
- **Build Command:** `npm run build`
- **Build Output Directory:** `dist`

### Environment Variables
Configure under **Settings** > **Environment variables**:
| Variable Name | Value | Purpose |
| :--- | :--- | :--- |
| `VITE_API_URL` | `https://monthly-billing-backend.onrender.com` | Base URL of the backend API. |
| `NODE_VERSION` | `24.14.1` | **Explicitly forces Cloudflare Pages to use Node 24** during compilation. |

### Static Assets & Web Worker Requirements
The frontend includes self-hosted OCR models and WebAssembly workers in `/dist/`:
- `/tessdata/ben.traineddata.gz` (Bengali OCR model: ~1.37 MB)
- `/tessdata/eng.traineddata.gz` (English OCR model: ~2.95 MB)
- `/tesseract/worker.min.js` (Web Worker: ~111 KB)
- `/tesseract/core/` (WebAssembly LSTM binaries: ~2.85 MB each)

Cloudflare Pages enforces a 25 MiB maximum asset limit. Our largest file (`tesseract-core-simd-lstm.wasm.js` at 3.89 MB) is well within this ceiling.

---

## 7. Email & Transactional OTP Configuration

### Production Verification Requirements
Registration requires a 6-digit email OTP. In production, configure **one** of the following:

#### Option A: Resend with Custom Domain (Required on Render Free)
1. Add your custom domain in the [Resend Dashboard](https://resend.com/domains).
2. Configure DNS records (SPF, DKIM, MX).
3. Set backend environment variables:
   ```env
   EMAIL_PROVIDER=resend
   RESEND_API_KEY=re_your_api_key_here
   EMAIL_FROM=ICDS Monthly Billing <notifications@yourdomain.com>
   ```

#### Option B: Transactional SMTP Relay (Supported on Render Starter)
1. Create a free account on [Brevo](https://www.brevo.com/) (300 emails/day free tier).
2. Generate an SMTP key.
3. Set backend environment variables:
   ```env
   EMAIL_PROVIDER=smtp
   SMTP_HOST=smtp-relay.brevo.com
   SMTP_PORT=587
   SMTP_SECURE=false
   SMTP_USER=your_brevo_account_email
   SMTP_PASS=your_brevo_smtp_master_key
   EMAIL_FROM=ICDS Monthly Billing <notifications@yourdomain.com>
   ```
*(Note: Direct SMTP over ports 25, 465, and 587 is blocked on Render Free. Render Starter unblocks these ports).*

---

## 8. Post-Deployment Verification Checklist

Once deployed, perform the following smoke tests:

1. [ ] **Health Endpoint:** Verify `https://api.yourdomain.org/api/health` returns HTTP 200 with `database: "connected"`.
2. [ ] **CORS Verification:** Open browser DevTools on your frontend domain; verify API network requests succeed without CORS preflight blocks.
3. [ ] **Guest Billing Calculation:** Select October 2026, enter test attendance (4 mothers, 16 children on Oct 1), and verify Form 1 (1.24 kg rice) and Form 2 (₹141.96 financial claim).
4. [ ] **Form 1 & Form 2 PDF Generation:** Click "Print / Save as PDF" in both English and Bengali digit modes; confirm A4 landscape preview renders cleanly.
5. [ ] **User Registration & OTP:** Register a new user with a real email address; verify OTP arrives in inbox within 60 seconds.
6. [ ] **Centre Profile & OCR:** Upload a sample document scan in Centre Profile; verify Bengali/English numeral extraction and save the profile.
7. [ ] **Month History & Persistence:** Save a month, reload the application, and verify history list displays the saved month.
8. [ ] **Graceful Shutdown:** Trigger a deployment restart; verify in-flight requests drain without dropping active database transactions.
