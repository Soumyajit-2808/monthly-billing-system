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
| `JWT_SECRET` | **Yes** | *(64-char random)* | Cryptographically secure random string (>= 32 chars, non-placeholder) for signing JWT tokens. Validated at startup in `production`. |
| `APP_URL` / `FRONTEND_URL` | **Yes** | `https://billing.example.org` | Public HTTPS frontend base URL used for password-reset links (`/reset-password#token=...`). Both are validated if set; `APP_URL` takes precedence. |
| `CORS_ORIGIN` | **Yes** | `https://monthly-billing-system.pages.dev` | Comma-separated list of allowed HTTPS frontend production origins (malformed, HTTP, or loopback origins are rejected in `production`). |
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

### Greenfield Bootstrap vs. Existing Database Upgrades

- **Existing Initialized Database (Schema Upgrades):** Run **only** `npm run migrate` (against `DIRECT_URL`). Do **not** run `bootstrap-schema.js` against an existing database; `bootstrap-schema.js` inspects `public` catalog emptiness under `pg_advisory_xact_lock` and **fails closed** with `NON_EMPTY_CATALOG` (exit code `1`) if any relation, non-extension function, or user type already exists.
- **Greenfield Production Database (Completely Empty PostgreSQL Database):** Follow the exact 6-step sequence below in order.

#### Greenfield Production Database Bootstrap & Provisioning Sequence

> [!NOTE]
> **Application Scope & Rates/Weights Policy:**
> - **Practical Preparation Tool:** This application is a practical tool for preparing monthly quantities and claims for manual transcription onto physical paper forms. It does **not** certify official government claims; authorities independently verify physical paper records through their existing processes.
> - **No Documentary-Proof Gate for Ordinary Use:** Ordinary application usage and production deployment do **not** require official documentary-proof uploads or documentary-provenance certification (`8G-12C`).
> - **Configurable Defaults:** Migrations `001`–`024` (25 canonical migrations), including persistent **Rates & Weights** defaults (Migrations `020`–`023`) and opening-stock constraints (Migration `024`), are ready for standard deployment. Users with appropriate permissions can review and update practical defaults through **Rates & Weights** without changing existing permissions or configuration behaviour.
> - **Optional Formal Evidence Tooling:** The `8G-12A`/`8G-12B` governance utilities (`evidence-governance.js`, Migration `019`, `provision-form2-rates.js`) remain available for optional formal verification workflows if an operator explicitly chooses to record external documentary provenance.

1. **Configure and Verify the Database Environment:**
   - Provision the PostgreSQL database (e.g., Neon) and verify both `DATABASE_URL` (pooled runtime endpoint) and `DIRECT_URL` (direct unpooled DDL endpoint).
   - Ensure the target database is completely empty (no pre-existing application tables, views, functions, or custom types in schema `public`).
   - **Important:** `bootstrap-schema.js` and `bootstrap-admin.js` disable ambient `backend/.env` fallback and require `DATABASE_URL` to be explicitly set in the process environment using `postgresql://` or `postgres://` with an explicit hostname and port (`1`–`65535`), without coordinate-overriding query parameters (`host`, `port`, `database`, `dbname`, `db`, `user`, `password`).

2. **Bootstrap the Baseline DDL Schema (`backend/scripts/bootstrap-schema.js`):**
   - Dry-run first to verify target connectivity, catalog emptiness, and `backend/schema/baseline_schema.sql` without modifying the database:
     ```bash
     # Local loopback target:
     DATABASE_URL="postgresql://user:pass@localhost:5432/monthly_billing" \
       node backend/scripts/bootstrap-schema.js --dry-run

     # Remote cloud target (e.g., Neon DIRECT_URL) — requires BOTH --allow-remote and --confirm-target:
     DATABASE_URL="$DIRECT_URL" \
       node backend/scripts/bootstrap-schema.js --dry-run --allow-remote --confirm-target "<dbName>@<host>:<port>"
     ```
   - Execute the baseline DDL bootstrap (Layer 1 DDL only; fails closed with exit code `1` on non-empty catalog, exit code `2` on target validation error, or exit code `3` on `FATAL_IN_DOUBT_COMMIT`):
     ```bash
     # Remote cloud target:
     DATABASE_URL="$DIRECT_URL" \
       node backend/scripts/bootstrap-schema.js --allow-remote --confirm-target "<dbName>@<host>:<port>"
     ```
   - *(PowerShell: set `$env:DATABASE_URL = $env:DIRECT_URL` before running `node backend/scripts/bootstrap-schema.js ...`.)*

3. **Run the Canonical Migration Runner (`backend/src/migrate.js`):**
   - Apply all 25 canonical migrations (`001`–`007`, `milestone7a_lifecycle_and_inventory.sql`, `008`–`024`) against the direct unpooled endpoint:
     ```bash
     DATABASE_URL="$DIRECT_URL" npm --prefix backend run migrate
     ```
   - This step is fail-closed: any unregistered `.sql` file (`UNAPPROVED_MIGRATION_FILE`), checksum drift, or unmet Milestone 7A preflight invariant (`FATAL_PREFLIGHT_ABORT`) aborts atomically.
   - Pre-existing `form_2_rate_batches` rows without `evidence_id` are classified as `LEGACY_UNVERIFIED`; new unlinked batches default to `UNLINKED_PROVISIONING`. Migration `019` enforces `VERIFIED` + scope-compatible evidence linkage triggers and updates `fn_submit_month()` to emit `snapshot_version: 3` when active governance pointers exist while preserving `snapshot_version: 2` when unactivated.
   - **Migration `020` (`020_persistent_rates_weights_config.sql`):** Creates `app_rate_configurations` and `app_rate_config_history`, seeds the initial persistent Form 1 weights and Form 2 rates for `ICDS_WB_CENTRE_236_STD`, provides the `SECURITY DEFINER` `fn_save_app_rate_config()` routine (used by `GET/PUT /api/rates-config` and the **Rates & Weights** UI tab with optimistic concurrency), and updates `fn_submit_month()` to read the active `app_rate_configurations` row for future submissions while preserving previously submitted/locked `calculation_snapshot` records untouched.
   - **Migrations `023`–`024`:** Migration `023` adds persistent Group 2 rice norms (`rice_g2_mother`, `rice_g2_child`) to `app_rate_configurations`. Migration `024` adds and validates non-negative `CHECK` constraints (`opening_rice`, `opening_dal`, `opening_oil`, `opening_salt >= 0`) on `public.months` after verifying no existing negative opening-stock rows exist (negative `*_received` loan/adjustment values on `daily_records` remain unaffected).

4. **(Optional) Register & Verify Documentary Evidence (`backend/scripts/evidence-governance.js`) for Formal Audit Workflows:**
   - **Not required for ordinary use or deployment.** Standard deployments use the configurable **Rates & Weights** defaults provisioned by Migrations `020`–`023`. Skip this step unless your organization explicitly wants to register external circulars and link them via the `8G-12A`/`8G-12B` governance tables.
   - When used, this workflow registers Form 1 / Form 2 documentary circulars in `UNVERIFIED` state, then records verification (`UNVERIFIED -> VERIFIED`, enforcing separation of duties: both `verified_by_operator != registered_by_operator` and `approver_name != registered_by_operator` after case/whitespace normalization):
   - **Verification Is Not Activation:** Transitioning evidence to `VERIFIED` records attestation only and does **not** activate Form 1 norms or Form 2 rates for any schedule. `8G-12B` activation (Migration `019` and `backend/src/services/evidence-activation.service.js`) transactionally enforces `VERIFIED` status, scope compatibility, schedule applicability, and effective-date validity before activation (a foreign-key reference alone does not prove that linked evidence is verified or scope-compatible).
     - **Bash / Linux:**
       ```bash
       DATABASE_URL="$DIRECT_URL" \
         node backend/scripts/evidence-governance.js \
         --action register --file <evidence-manifest.json> \
         --allow-remote --confirm-target "<dbName>@<canonicalHost>:<port>"

       DATABASE_URL="$DIRECT_URL" \
         node backend/scripts/evidence-governance.js \
         --action verify --evidence-id <id> --file <verification.json> \
         --allow-remote --confirm-target "<dbName>@<canonicalHost>:<port>"
       ```
     - **Windows PowerShell:**
       ```powershell
       $env:DATABASE_URL = $env:DIRECT_URL
       node backend/scripts/evidence-governance.js --action register --file <evidence-manifest.json> --allow-remote --confirm-target "<dbName>@<canonicalHost>:<port>"
       node backend/scripts/evidence-governance.js --action verify --evidence-id <id> --file <verification.json> --allow-remote --confirm-target "<dbName>@<canonicalHost>:<port>"
       Remove-Item Env:DATABASE_URL
       ```
   - Verify that the active canonical schedule `ICDS_WB_CENTRE_236_STD` exists in `schedules` (seeded by Migration `008`).
   - Once approved documentary rate evidence and human approval are obtained, provision all **12 required `form_2_rates` rows** (`6` `CURRENT` + `6` `PREVIOUS` for `GROUP_1`: `CHATU`, `EGG`, `POTATO`; and `GROUP_2`: `VEGETABLE`, `EGG`, `POTATO` under `ICDS_WB_CENTRE_236_STD`) using `backend/scripts/provision-form2-rates.js`:
     - **Bash / Linux:**
       ```bash
       DATABASE_URL="$DIRECT_URL" \
         node backend/scripts/provision-form2-rates.js \
         --file <approved-rates-manifest.json> \
         --allow-remote --confirm-target "<dbName>@<canonicalHost>:<port>"
       ```
     - **Windows PowerShell:**
       ```powershell
       $env:DATABASE_URL = $env:DIRECT_URL
       node backend/scripts/provision-form2-rates.js --file <approved-rates-manifest.json> --allow-remote --confirm-target "<dbName>@<canonicalHost>:<port>"
       Remove-Item Env:DATABASE_URL
       ```
   - Pass `--dry-run` first to validate the manifest, target, locks, and existing database state without committing.
   - Independently verify all 12 rows (`mother_rate`, `child_rate`, `rate_status`, `menu_group`, `schedule_id`) if you use `provision-form2-rates.js` to load a formal rate batch. *(Ordinary application usage relies on the configurable **Rates & Weights** defaults seeded by Migration `020`.)*

5. **Bootstrap the Initial Administrator (`backend/scripts/bootstrap-admin.js`):**
   - After an initial active user account exists and zero active administrators are present, promote that user via `bootstrap-admin.js` (see **Section 9.2** for full argument and lock-ordering details):
     - **Bash / Linux:**
       ```bash
       DATABASE_URL="$DIRECT_URL" \
         node backend/scripts/bootstrap-admin.js <userId> \
         --confirm-target "<dbName>@<canonicalHost>:<port>" \
         --reason "Initial Centre 236 administrator provisioning"
       ```
     - **Windows PowerShell:**
       ```powershell
       $env:DATABASE_URL = $env:DIRECT_URL
       node backend/scripts/bootstrap-admin.js <userId> --confirm-target "<dbName>@<canonicalHost>:<port>" --reason "Initial Centre 236 administrator provisioning"
       ```
       *(Note: `$env:DATABASE_URL` remains set in the current PowerShell session. Clear it afterward when it is no longer needed:)*
       ```powershell
       Remove-Item Env:DATABASE_URL
       ```
   - Fails closed if any active administrator already exists (exit code `3`) or if target confirmation mismatches (`TARGET_CONFIRMATION_MISMATCH`, exit code `1`).

6. **Perform Application Startup and Readiness Checks:**
   - Start the backend (`npm --prefix backend start`, which executes `node server.js`). Before binding the HTTP listener, `validateStartupConfig()` (`backend/src/utils/startupConfig.js`) fails fast in `production` if `JWT_SECRET`, `APP_URL`/`FRONTEND_URL`, `CORS_ORIGIN`, or email configuration (`EMAIL_PROVIDER` = `resend` or `smtp`, non-sandbox `EMAIL_FROM`, and provider credentials) is missing or invalid.
   - Verify `GET /api/health` returns HTTP `200` with `status: "ok"` and `database: "connected"`, and complete the **Section 8 Post-Deployment Verification Checklist**.

---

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

---

## 9. Administrative CLI Operations (Bootstrap & Disaster Recovery)

Under Architecture C (Milestone 8E-3), initial administrator provisioning and disaster recovery are performed via dedicated CLI utilities using shared database credentials.

### 9.1 Database Configuration & Target Confirmation Architecture (Hardened 8E-3D-7)

To prevent accidental execution or deceptive target diversion against the authoritative production database (`monthly_billing`), the CLI configuration architecture enforces strict operational boundaries:

1. **Mandatory Explicit PostgreSQL URL:**
   - Both CLI scripts require an explicitly supplied `DATABASE_URL` environment variable using protocol `postgresql:` or `postgres:`.
   - Ambient `backend/.env` fallback is **completely disabled** in administrative CLI utilities to eliminate silent database selection.
   - Omitting `DATABASE_URL` causes an immediate termination with an exit code of `1` before connecting to PostgreSQL.
2. **Mandatory Explicit Hostname and Port:**
   - The URL authority must explicitly specify both a hostname (e.g. `db.internal` or `localhost`) and a valid port between 1 and 65535 (e.g. `:5432`).
   - Omitting the hostname or port causes an immediate termination with exit code `1`, completely eliminating silent fallback to ambient `PGHOST` or `PGPORT`.
3. **Prohibited Query Parameter Overrides:**
   - Connection coordinates and credentials must be declared exclusively in the URL authority and path.
   - Query parameters that could ambiguously alter or override connection coordinates or credentials (`host`, `port`, `database`, `dbname`, `db`, `user`, `password`) are **strictly prohibited** and trigger immediate termination.
   - Only a strict allowlist of harmless connection parameters (`sslmode`, `sslcert`, `sslkey`, `sslrootcert`, `application_name`, `fallback_application_name`, `connect_timeout`, `options`) is permitted.
   - Duplicate query parameters (e.g. conflicting `?sslmode=...`), encoded slashes in database paths (`%2F`), and malformed percent-encoding (`%ZZ`) fail closed with exit code `1`.
4. **PostgreSQL Driver Cross-Verification & Direct Field Binding:**
   - Before any database connection pool is created, the script cross-validates its resolved coordinates against the installed PostgreSQL driver parser (`pg-connection-string`).
   - If the driver's effective destination differs from the disclosed target in any coordinate, execution aborts immediately.
   - The final `pg.Pool` is constructed using an explicit, immutable configuration object (`{ host, port, database, user, password, ssl, ... }`) rather than passing an ambiguous raw connection string, ensuring ambient environment variables cannot alter connection coordinates.
5. **Target Destination Disclosure:**
   - Prior to opening a database transaction, the script prints the resolved destination and canonical confirmation token:
     ```text
     Target Database  : <database> on <host>:<port>
     Expected Confirm : <database>@<canonicalHost>:<port>
     ```
   - Connection passwords, tokens, and secret parameters are never displayed.
6. **Mandatory Typed Complete-Destination Confirmation (Hardened 8E-3D-7):**
   - Whenever targeting the protected production database (`monthly_billing`), explicit typed confirmation matching the complete canonical destination format is strictly enforced:
     ```text
     <databaseName>@<canonicalHost>:<port>
     ```
   - **Database-Name-Only Confirmation Prohibited:** Providing only `monthly_billing` is strictly rejected with exit code `1` (`TARGET_CONFIRMATION_MISMATCH`).
   - **Supported Canonical Destination Examples:**
     - *Standard DNS Hostname:* `monthly_billing@db.internal:5432` or `monthly_billing@db.example.net:5432`
     - *IPv4 Address:* `monthly_billing@127.0.0.1:5432` or `monthly_billing@192.168.1.100:5433`
     - *Canonical IPv6 Address (brackets mandatory):* `monthly_billing@[2001:db8::1]:5432` or `monthly_billing@[::1]:5432`
   - **Interactive Mode:** Displays the expected confirmation format and prompts:
     `Type the exact destination '<databaseName>@<canonicalHost>:<port>' to confirm execution: `.
     Interactive execution fails closed immediately if EOF is reached or input is empty.
   - **Non-Interactive Mode:** Requires the complete destination string passed via `--confirm-target <destination>`.
   - **Strict Case Sensitivity & Exact Matching:** Partial matches, whitespace variations, and case mismatches (e.g. `Monthly_Billing@...`) are rejected.
   - **Environment Variable Isolation:** Environment variables (e.g. `CONFIRM_TARGET`) are never read or accepted to satisfy confirmation.
   - **Dual Confirmation Independence in Recovery:** In disaster recovery, target confirmation (`--confirm-target`) and emergency authorization (`--confirm EMERGENCY_RECOVER_ADMIN`) are completely independent; neither can satisfy the other.
7. **Operational Safeguard Notice:**
   - Typed confirmation is an operational error-prevention safeguard, not a cryptographic or database-level human authentication mechanism.

---

### 9.2 Initial Administrator Bootstrap (`bootstrap-admin.js`)

#### Operational Scope & Eligibility
- **When Appropriate:** Initial system deployment when Centre 236 has zero active administrators.
- **Strict Precondition:** The command acquires `role_mutation_lock` and verifies `COUNT(*) == 0` for active administrators. If any active administrator already exists, execution is automatically refused with an exit code of `3`.
- **Force / Bypass Policy:** No force, override, or bypass option is provided.

#### Invocation Syntax
```bash
# 1. Non-interactive production execution (requires explicit DATABASE_URL and complete --confirm-target destination)
DATABASE_URL="postgresql://billing_admin:REDACTED_PASSWORD@db.internal:5432/monthly_billing" \
  node backend/scripts/bootstrap-admin.js <userId> \
  --confirm-target monthly_billing@db.internal:5432 \
  --reason "Initial Centre 236 administrator provisioning"

# 2. Interactive execution (prompts for typed complete destination confirmation if targeting monthly_billing)
DATABASE_URL="postgresql://billing_admin:REDACTED_PASSWORD@db.internal:5432/monthly_billing" \
  node backend/scripts/bootstrap-admin.js <userId>
```

#### Argument Specification
- `<userId>` or `-u, --user-id <id>`: Positive integer ID of an existing, active user (mandatory).
- `-r, --reason <text>`: Administrative justification (optional; defaults to `"Initial administrator bootstrap via CLI"`).
- `--confirm-target <dest>`: Typed confirmation of complete target destination (e.g. `monthly_billing@db.internal:5432`; mandatory in non-interactive environments targeting `monthly_billing`).

#### Lock Ordering & Audit Guarantees
1. Resolves and displays destination (`Target Database : <db> on <host>:<port>` and `Expected Confirm : <db>@<host>:<port>`).
2. Enforces typed complete target destination confirmation.
3. Opens transaction: `BEGIN`.
4. `SELECT pg_advisory_xact_lock(hashtext('role_mutation_lock'), 0)` (Statement 1).
5. Verifies active administrator count is exactly 0.
6. Locks target user row `FOR UPDATE` and asserts `is_active = true`.
7. Promotes user role to `'ADMIN'`.
8. Inserts an immutable audit record into `public.admin_audit_log` with:
   - `actor_user_id = NULL`
   - `actor_attribution_type = 'CLI_BOOTSTRAP'`
   - `operation = 'CLI_ADMIN_BOOTSTRAP'`
   - Complete `old_data` and `new_data` role snapshots.
9. `COMMIT` releases locks atomically. Full rollback on any error.

---

### 9.3 Emergency Disaster Recovery (`recover-admin.js`)

#### Operational Scope & Eligibility
- **When Appropriate:** Disaster recovery when all primary administrators are permanently locked out, deactivated, lost, or inaccessible.
- **Operational Requirement:** Must not be used for routine role management. Requires formal change authorization.

#### Invocation Syntax
```bash
# Explicit execution with mandatory ticket reference, justification, and complete destination confirmation
DATABASE_URL="postgresql://billing_admin:REDACTED_PASSWORD@db.internal:5432/monthly_billing" \
  node backend/scripts/recover-admin.js <userId> \
  --ticket "INCIDENT-2026-XXXX" \
  --reason "Detailed justification of administrator lockout and emergency recovery authorization" \
  --confirm "EMERGENCY_RECOVER_ADMIN" \
  --confirm-target monthly_billing@db.internal:5432
```

#### Argument Specification
- `<userId>` or `-u, --user-id <id>`: Target user ID (must exist and be active).
- `-t, --ticket <id>`: Mandatory non-empty incident reference or ticket identifier.
- `-r, --reason <text>`: Mandatory non-empty explanation of the disaster scenario and authorization.
- `-c, --confirm <token>`: Explicit confirmation token strictly matching `EMERGENCY_RECOVER_ADMIN`. In interactive terminals, prompts interactively if omitted.
- `--confirm-target <dest>`: Typed confirmation of complete target destination (e.g. `monthly_billing@db.internal:5432`; mandatory in non-interactive environments targeting `monthly_billing`).

#### Lock Ordering & Audit Guarantees
1. Resolves and displays destination (`Target Database : <db> on <host>:<port>`).
2. Displays prominent emergency recovery warning banner.
3. Enforces target database confirmation and emergency recovery confirmation.
4. Opens transaction: `BEGIN`.
5. Acquires `role_mutation_lock` (`pg_advisory_xact_lock(hashtext('role_mutation_lock'), 0)`) as Statement 1.
6. Locks target user row `FOR UPDATE` and asserts `is_active = true`.
7. Promotes user role to `'ADMIN'`.
8. Inserts an immutable audit record into `public.admin_audit_log` with:
   - `actor_user_id = NULL`
   - `actor_attribution_type = 'CLI_RECOVERY'`
   - `operation = 'CLI_ADMIN_EMERGENCY_RECOVERY'`
   - `metadata` recording ticket ID, host, user, and execution timestamp.
9. `COMMIT` releases locks atomically. Full rollback on any error.

---

### 9.4 Security Notice & Architecture C Trust Boundaries

> [!WARNING] Shared Database Credential Trust Boundary
> Under Architecture C, CLI scripts connect using the shared application database credential (`DATABASE_URL`).
> In PostgreSQL, anyone with direct access to these credentials or the database host possesses raw SQL capabilities that can bypass application advisory locks or row-level constraints.
>
> Operational controls required:
> 1. CLI scripts MUST NOT be exposed to standard application workers, automated webhooks, or external web clients.
> 2. CLI attribution (`CLI_BOOTSTRAP`, `CLI_RECOVERY`, `CLI_RATE_PROVISION`) indicates the operational path taken; it does NOT represent independent cryptographic human non-repudiation by the database engine.
> 3. **Rate-Provisioning & Documentary-Governance Trust Boundary:** Under Architecture C, a database-owner credential — including the Express runtime when connected as the database owner — can bypass `app_user` `SELECT`-only grants and alter or forge `form_2_rates`, `form_2_rate_batches`, `documentary_evidence`, `documentary_evidence_events`, `form_1_norm_sets`, `schedule_evidence_bindings`, `schedule_active_governance`, and `admin_audit_log` records. Furthermore, `provision-form2-rates.js` and `evidence-governance.js` record supplied CLI `operator_identity` and `approver_name` metadata as administrative attribution only — not independently authenticated identity or proof of government authorization.
> 4. **`8G-12B` Activation Preconditions (Implemented in Migration `019` / `evidence-activation.service.js`):** Evidence verification does not activate evidence for any schedule, and a foreign-key reference alone does not prove that linked evidence is `VERIFIED` or scope-compatible. `8G-12B` transactionally enforces `VERIFIED` status, scope compatibility, schedule applicability, and effective-date validity before activating Form 1 norms or Form 2 rates.
> 5. Production execution of any administrative CLI script requires a formally approved operational procedure, change-management ticket, and database backup verification prior to invocation.

