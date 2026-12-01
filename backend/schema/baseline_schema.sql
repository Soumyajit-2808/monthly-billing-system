-- ============================================================================
-- Canonical Pre-001 Baseline Schema for ICDS West Bengal Centre 236
-- File: backend/schema/baseline_schema.sql
-- 
-- Description:
-- Provisions the eight original foundation tables in their pure pre-migration state,
-- exactly as required before canonical migration 001 (001_create_user_profiles.sql).
--
-- Verified Invariants:
-- 1. Table 'users' contains foundation registration and OTP verification columns:
--    (id, name, email, password_hash, email_verified, verification_otp_hash,
--     verification_otp_expires_at, verification_otp_attempts, created_at).
--    Excludes: verification_otp_sent_at (004), idx_users_email_lower (005),
--              role/is_active (012), token_version/reset fields (013).
-- 2. Table 'schedules' contains only foundation columns (id, name).
--    Excludes: code, description, is_active, created_at (008).
-- 3. Table 'schedule_days' contains foundation weekday mapping (id, schedule_id, weekday).
--    Excludes: menu_group (008).
-- 4. Table 'form_1_rates' contains legacy structural definition (id, category,
--    mother_rate, child_rate, unit, schedule_id).
-- 5. Table 'form_2_rates' contains composite rate matrix definition (id, category,
--    rate_status, schedule_id, mother_rate, child_rate, UNIQUE(category, rate_status, schedule_id)).
--    Zero seed data is included in this baseline DDL.
-- 6. Table 'months' contains foundation multi-tenant billing header columns:
--    (id, month, year, opening_rice, opening_dal, opening_oil, opening_salt, user_id).
--    Contains: CONSTRAINT unique_user_month_year UNIQUE (user_id, month, year).
--    Excludes: created_at (added by 002), months_month_year_key (dropped by 002),
--              lifecycle/rate_snapshot columns (Milestone 7A), schedule_id (008).
-- 7. Table 'daily_records' contains foundation 14-column attendance and receipt register:
--    (id, month_id, date, status, pregnant_mothers, lactating_mothers, boys_6m_3y,
--     girls_6m_3y, boys_3y_6y, girls_3y_6y, rice_received, dal_received,
--     oil_received, salt_received).
--    Excludes: issue columns, confirmation columns, checks (Milestone 7A, 008).
-- 8. Table 'holidays' contains foundation calendar register:
--    (id, holiday_date, name, is_default).
--    Excludes: category, source_notification, is_awc_holiday, seed data (006).
-- ============================================================================

-- 1. Users Foundation Table
CREATE TABLE users (
    id SERIAL PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    email VARCHAR(255) NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    email_verified BOOLEAN DEFAULT false NOT NULL,
    verification_otp_hash TEXT,
    verification_otp_expires_at TIMESTAMP WITHOUT TIME ZONE,
    verification_otp_attempts INTEGER DEFAULT 0 NOT NULL,
    created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 2. Schedules Foundation Table
CREATE TABLE schedules (
    id SERIAL PRIMARY KEY,
    name VARCHAR(100) NOT NULL UNIQUE
);

-- 3. Schedule Days Foundation Table
CREATE TABLE schedule_days (
    id SERIAL PRIMARY KEY,
    schedule_id INTEGER NOT NULL REFERENCES schedules(id),
    weekday INTEGER NOT NULL,
    UNIQUE (schedule_id, weekday)
);

-- 4. Form 1 Rates Foundation Table (Legacy Schema)
CREATE TABLE form_1_rates (
    id SERIAL PRIMARY KEY,
    category VARCHAR(50) NOT NULL,
    mother_rate NUMERIC NOT NULL,
    child_rate NUMERIC NOT NULL,
    unit VARCHAR(10) NOT NULL,
    schedule_id INTEGER REFERENCES schedules(id)
);

-- 5. Form 2 Rates Foundation Table
CREATE TABLE form_2_rates (
    id SERIAL PRIMARY KEY,
    category VARCHAR(50) NOT NULL,
    rate_status VARCHAR(10) NOT NULL,
    schedule_id INTEGER NOT NULL REFERENCES schedules(id),
    mother_rate NUMERIC NOT NULL,
    child_rate NUMERIC NOT NULL,
    UNIQUE (category, rate_status, schedule_id)
);

-- 6. Months Foundation Table
CREATE TABLE months (
    id SERIAL PRIMARY KEY,
    month INTEGER NOT NULL,
    year INTEGER NOT NULL,
    opening_rice NUMERIC NOT NULL,
    opening_dal NUMERIC NOT NULL,
    opening_oil NUMERIC NOT NULL,
    opening_salt NUMERIC NOT NULL,
    user_id INTEGER NOT NULL REFERENCES users(id),
    CONSTRAINT unique_user_month_year UNIQUE (user_id, month, year)
);

-- 7. Daily Records Foundation Table
CREATE TABLE daily_records (
    id SERIAL PRIMARY KEY,
    month_id INTEGER NOT NULL REFERENCES months(id),
    date DATE NOT NULL,
    status VARCHAR(10) NOT NULL,
    pregnant_mothers INTEGER DEFAULT 0 NOT NULL,
    lactating_mothers INTEGER DEFAULT 0 NOT NULL,
    boys_6m_3y INTEGER DEFAULT 0 NOT NULL,
    girls_6m_3y INTEGER DEFAULT 0 NOT NULL,
    boys_3y_6y INTEGER DEFAULT 0 NOT NULL,
    girls_3y_6y INTEGER DEFAULT 0 NOT NULL,
    rice_received NUMERIC DEFAULT 0 NOT NULL,
    dal_received NUMERIC DEFAULT 0 NOT NULL,
    oil_received NUMERIC DEFAULT 0 NOT NULL,
    salt_received NUMERIC DEFAULT 0 NOT NULL
);

-- 8. Holidays Foundation Table
CREATE TABLE holidays (
    id SERIAL PRIMARY KEY,
    holiday_date DATE NOT NULL UNIQUE,
    name VARCHAR(100) NOT NULL,
    is_default BOOLEAN DEFAULT true NOT NULL
);
