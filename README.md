# Monthly Billing System (ICDS West Bengal)

An automated billing, stock accounting, and printable form-preparation tool for Integrated Child Development Services (ICDS) Anganwadi Centres (Centre 236, Balagarh Project).

The application helps prepare monthly quantities and claims for manual transcription onto physical paper forms. It does **not** certify official government claims; authorities independently verify physical paper records through their existing processes.

---

## Features

- **Calculation Engine:** Practical calculation engine structured to match West Bengal ICDS billing forms (Form 1 and Form 2), using configurable defaults in **Rates & Weights**.
  - **Form 1:** Stock and consumption register for Rice, Dal, Oil, and Salt with opening stock, receipts, and closing balances.
  - **Form 2:** Daily voucher and financial claims for Vegetables, Potato, Egg, and Chatu partitioned by Group 1, Group 2, and Sunday schedules.
- **Dual Operating Modes:**
  - **Guest Mode:** Fully stateless in-memory calculations and print previews without registration or database persistence.
  - **Registered Worker Mode:** Email OTP authentication, Centre Profile management, multi-month saving, carry-forward stock, and history management.
- **Bilingual Interface & Numerals:** Full localization in Bengali (বাংলা) and English with independent toggle for Arabic (0-9) and Bengali (০-৯) numerals.
- **Private Browser-Based OCR:** Upload photos or scans of official Anganwadi documents to automatically populate the 8 administrative profile fields using client-side WebAssembly OCR (Tesseract.js). Zero cloud OCR requests; zero document images or texts leave the browser.
- **Print & PDF Engine:** Client-side CSS `@media print` layout formatting Form 1 and Form 2 to official A4 landscape dimensions.
- **Hardened Security:** Helmet Content Security Policy, strict CORS allowlisting, database-backed OTP rate-limiting and cooldown, bcrypt password hashing, and owner-scoped data isolation.

---

## Tech Stack

- **Runtime:** Node.js 24.x (`^24.0.0`, application-validated on v24.14.1; `.node-version` pinned).
- **Backend:** Express 5, PostgreSQL (`pg`), `jsonwebtoken`, `bcrypt`, `resend`, `nodemailer`.
- **Frontend:** React 18, Vite 6, Tailwind CSS, Lucide icons, Noto Sans Bengali typography.
- **OCR Engine:** Tesseract.js (Client-side WebAssembly & Web Worker) with self-hosted Bengali and English trained models.
- **Database Architecture:** PostgreSQL (Neon Serverless with pooled connection for runtime queries and direct connection for DDL migrations).

---

## Local Development

### 1. Backend Setup
```bash
cd backend
npm install
# Configure local .env from .env.example
npm run migrate
npm run dev
```

### 2. Frontend Setup
```bash
cd frontend
npm install
npm run dev
```

---

## Production Deployment

For complete production instructions, environment variables, PostgreSQL provisioning, and email provider setup, see [DEPLOYMENT.md](DEPLOYMENT.md).

---

## Automated Tests

```bash
# Run backend test suite
npm --prefix backend test

# Run frontend test suite
npm --prefix frontend test

# Run frontend production build
npm --prefix frontend run build
```
