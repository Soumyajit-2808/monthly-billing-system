-- ============================================================================
-- Migration: 008_schedule_and_confirmation_architecture.sql
-- Description: Schedule architecture data model, deterministic historical backfill,
--              canonical issue fingerprinting, decoupled invalidation trigger,
--              tamper-proof daily confirmation procedure, and hardened submission validator.
-- Author: Senior PostgreSQL Architect, Database Security Engineer, Backend Architect
-- Mode: Idempotent, Transactional DDL for ICDS West Bengal Centre 236
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. SECURITY & ROLE PREREQUISITES
-- ----------------------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS pgcrypto;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'billing_func_owner') THEN
        CREATE ROLE billing_func_owner NOLOGIN NOINHERIT;
    END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 2. SCHEDULE DATA MODEL (Schedule Sets & Day Mappings)
-- ----------------------------------------------------------------------------

-- Schedule Set Definitions
CREATE TABLE IF NOT EXISTS schedules (
    id SERIAL PRIMARY KEY,
    code VARCHAR(50) NOT NULL UNIQUE,
    name VARCHAR(100) NOT NULL,
    description TEXT,
    is_active BOOLEAN DEFAULT true NOT NULL,
    created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP NOT NULL
);

-- Backwards-compatibility column additions if table pre-existed in baseline
ALTER TABLE schedules ADD COLUMN IF NOT EXISTS code VARCHAR(50);
ALTER TABLE schedules ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE schedules ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT true NOT NULL;
ALTER TABLE schedules ADD COLUMN IF NOT EXISTS created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP NOT NULL;

-- Backfill code column if null on pre-existing rows
UPDATE schedules SET code = COALESCE(name, 'SCHEDULE_' || id::text) WHERE code IS NULL;
ALTER TABLE schedules ALTER COLUMN code SET NOT NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint 
        WHERE conrelid = 'schedules'::regclass AND contype = 'u' AND conname = 'uq_schedules_code'
    ) AND NOT EXISTS (
        SELECT 1 FROM pg_index i 
        JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
        WHERE i.indrelid = 'schedules'::regclass AND i.indisunique AND a.attname = 'code'
    ) THEN
        ALTER TABLE schedules ADD CONSTRAINT uq_schedules_code UNIQUE (code);
    END IF;
END $$;

-- Day-to-Group Mappings
CREATE TABLE IF NOT EXISTS schedule_days (
    id SERIAL PRIMARY KEY,
    schedule_id INTEGER NOT NULL REFERENCES schedules(id) ON DELETE RESTRICT,
    weekday INTEGER NOT NULL CHECK (weekday >= 0 AND weekday <= 6),
    menu_group VARCHAR(20) NOT NULL CHECK (menu_group IN ('GROUP_1', 'GROUP_2', 'SUNDAY')),
    UNIQUE (schedule_id, weekday)
);

ALTER TABLE schedule_days ADD COLUMN IF NOT EXISTS menu_group VARCHAR(20);

-- Backfill menu_group for any legacy schedule_days rows based on weekday
UPDATE schedule_days
SET menu_group = CASE 
    WHEN weekday IN (1, 3, 5) THEN 'GROUP_1'
    WHEN weekday IN (2, 4, 6) THEN 'GROUP_2'
    ELSE 'SUNDAY'
END
WHERE menu_group IS NULL;

ALTER TABLE schedule_days ALTER COLUMN menu_group SET NOT NULL;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_schedule_days_weekday' AND conrelid = 'schedule_days'::regclass) THEN
        ALTER TABLE schedule_days ADD CONSTRAINT chk_schedule_days_weekday CHECK (weekday >= 0 AND weekday <= 6);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_schedule_days_menu_group' AND conrelid = 'schedule_days'::regclass) THEN
        ALTER TABLE schedule_days ADD CONSTRAINT chk_schedule_days_menu_group CHECK (menu_group IN ('GROUP_1', 'GROUP_2', 'SUNDAY'));
    END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 3. SEED CENTRE 236 STANDARD SCHEDULE SET
-- ----------------------------------------------------------------------------
INSERT INTO schedules (id, code, name, description)
VALUES (1, 'ICDS_WB_CENTRE_236_STD', 'Standard Centre 236 Weekly Rotation', 'Mon/Wed/Fri Group 1; Tue/Thu/Sat Group 2; Sun Sunday')
ON CONFLICT (id) DO UPDATE 
SET code = EXCLUDED.code,
    name = EXCLUDED.name,
    description = EXCLUDED.description;

-- Ensure schedules sequence does not collide on future inserts
SELECT setval(pg_get_serial_sequence('schedules', 'id'), COALESCE((SELECT MAX(id) FROM schedules), 1));

-- Seed all 7 weekdays for Schedule 1
INSERT INTO schedule_days (schedule_id, weekday, menu_group)
VALUES
    (1, 1, 'GROUP_1'),
    (1, 2, 'GROUP_2'),
    (1, 3, 'GROUP_1'),
    (1, 4, 'GROUP_2'),
    (1, 5, 'GROUP_1'),
    (1, 6, 'GROUP_2'),
    (1, 0, 'SUNDAY')
ON CONFLICT (schedule_id, weekday) DO UPDATE
SET menu_group = EXCLUDED.menu_group;

-- ----------------------------------------------------------------------------
-- 4. ALTER TABLE: months (Schedule, Calendar & Formula Dependencies)
-- ----------------------------------------------------------------------------
ALTER TABLE months
    ADD COLUMN IF NOT EXISTS schedule_id INTEGER REFERENCES schedules(id) ON DELETE RESTRICT,
    ADD COLUMN IF NOT EXISTS calendar_source VARCHAR(100) DEFAULT 'WB_GOVT_NOTIFICATION' NOT NULL,
    ADD COLUMN IF NOT EXISTS calendar_revision INTEGER DEFAULT 1 NOT NULL,
    ADD COLUMN IF NOT EXISTS formula_version INTEGER DEFAULT 1 NOT NULL;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_months_calendar_revision' AND conrelid = 'months'::regclass) THEN
        ALTER TABLE months ADD CONSTRAINT chk_months_calendar_revision CHECK (calendar_revision >= 1);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_months_formula_version' AND conrelid = 'months'::regclass) THEN
        ALTER TABLE months ADD CONSTRAINT chk_months_formula_version CHECK (formula_version >= 1);
    END IF;
END $$;

-- Deterministic Historical Backfill: Assign existing months to Standard Schedule Set 1
UPDATE months
SET schedule_id = 1,
    calendar_source = COALESCE(calendar_source, 'WB_GOVT_NOTIFICATION'),
    calendar_revision = COALESCE(calendar_revision, 1),
    formula_version = COALESCE(formula_version, 1)
WHERE schedule_id IS NULL;

-- Strict Integrity Guard: Fail migration if any unassigned months remain
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM months WHERE schedule_id IS NULL) THEN
        RAISE EXCEPTION 'BACKFILL_INTEGRITY_VIOLATION: Unassigned schedule_id detected on existing months';
    END IF;
    ALTER TABLE months ALTER COLUMN schedule_id SET NOT NULL;
END $$;

CREATE INDEX IF NOT EXISTS idx_months_schedule_id ON months(schedule_id);

-- ----------------------------------------------------------------------------
-- ----------------------------------------------------------------------------
-- 5. ALTER TABLE: daily_records (Confirmation Metadata & Indexes)
-- ----------------------------------------------------------------------------
ALTER TABLE daily_records
    ADD COLUMN IF NOT EXISTS is_standard_issue_confirmed BOOLEAN DEFAULT false NOT NULL,
    ADD COLUMN IF NOT EXISTS issue_confirmation_hash VARCHAR(64),
    ADD COLUMN IF NOT EXISTS confirmed_at TIMESTAMP WITHOUT TIME ZONE,
    ADD COLUMN IF NOT EXISTS confirmed_by INTEGER REFERENCES users(id),
    ADD COLUMN IF NOT EXISTS record_date DATE,
    ADD COLUMN IF NOT EXISTS attendance_mue INTEGER,
    ADD COLUMN IF NOT EXISTS attendance_mother INTEGER,
    ADD COLUMN IF NOT EXISTS attendance_chatu INTEGER DEFAULT 0,
    ADD COLUMN IF NOT EXISTS attendance_pw INTEGER,
    ADD COLUMN IF NOT EXISTS attendance_pw_ext INTEGER DEFAULT 0,
    ADD COLUMN IF NOT EXISTS attendance_snack INTEGER DEFAULT 0,
    ADD COLUMN IF NOT EXISTS rice_issued_kg NUMERIC(10,3),
    ADD COLUMN IF NOT EXISTS dal_issued_kg NUMERIC(10,3),
    ADD COLUMN IF NOT EXISTS oil_issued_kg NUMERIC(10,3),
    ADD COLUMN IF NOT EXISTS salt_issued_kg NUMERIC(10,3);

-- Synchronize record_date with date for backwards and forwards compatibility
UPDATE daily_records SET record_date = date WHERE record_date IS NULL AND date IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_daily_records_confirmed_by ON daily_records(confirmed_by);

-- ----------------------------------------------------------------------------
-- 6. CANONICAL ISSUE FINGERPRINT COMPUTATION
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_compute_issue_fingerprint(
    p_record_id INTEGER
)
RETURNS VARCHAR(64)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    v_rec RECORD;
    v_m RECORD;
    v_menu_group VARCHAR(20);
    v_canonical_text TEXT;
    v_date DATE;
    v_weekday INTEGER;
    v_rice NUMERIC(10,3);
    v_dal NUMERIC(10,3);
    v_oil NUMERIC(10,3);
    v_salt NUMERIC(10,3);
BEGIN
    SELECT * INTO v_rec FROM daily_records WHERE id = p_record_id;
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    SELECT * INTO v_m FROM months WHERE id = v_rec.month_id;
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    v_date := COALESCE(v_rec.record_date, v_rec.date);
    v_weekday := EXTRACT(DOW FROM v_date)::INTEGER;

    -- Centre 236 Sunday and Schedule Semantics
    IF v_rec.status <> 'WORKING' THEN
        v_menu_group := 'NON_WORKING';
    ELSIF v_weekday = 0 AND v_rec.status = 'WORKING' THEN
        -- Sunday manually marked as WORKING follows Group 2
        v_menu_group := 'GROUP_2';
    ELSE
        SELECT sd.menu_group INTO v_menu_group
        FROM schedule_days sd
        WHERE sd.schedule_id = v_m.schedule_id AND sd.weekday = v_weekday;

        IF v_menu_group IS NULL THEN
            v_menu_group := 'UNCONFIGURED';
        END IF;
    END IF;

    -- Handle commodity issue quantities safely whether named rice_issued or rice_issued_kg
    v_rice := COALESCE(v_rec.rice_issued_kg, v_rec.rice_issued, 0.000);
    v_dal := COALESCE(v_rec.dal_issued_kg, v_rec.dal_issued, 0.000);
    v_oil := COALESCE(v_rec.oil_issued_kg, v_rec.oil_issued, 0.000);
    v_salt := COALESCE(v_rec.salt_issued_kg, v_rec.salt_issued, 0.000);

    v_canonical_text := concat_ws('|',
        v_m.id::TEXT,
        to_char(v_date, 'YYYY-MM-DD'),
        v_rec.status,
        COALESCE(v_rec.attendance_mue, (COALESCE(v_rec.boys_6m_3y, 0) + COALESCE(v_rec.girls_6m_3y, 0) + COALESCE(v_rec.boys_3y_6y, 0) + COALESCE(v_rec.girls_3y_6y, 0)))::TEXT,
        COALESCE(v_rec.attendance_mother, (COALESCE(v_rec.pregnant_mothers, 0) + COALESCE(v_rec.lactating_mothers, 0)))::TEXT,
        COALESCE(v_rec.attendance_chatu, 0)::TEXT,
        COALESCE(v_rec.attendance_pw, COALESCE(v_rec.pregnant_mothers, 0))::TEXT,
        COALESCE(v_rec.attendance_pw_ext, 0)::TEXT,
        COALESCE(v_rec.attendance_snack, 0)::TEXT,
        v_menu_group,
        v_m.calendar_source,
        v_m.calendar_revision::TEXT,
        trim(to_char(v_rice, '999999990.999')),
        trim(to_char(v_dal, '999999990.999')),
        trim(to_char(v_oil, '999999990.999')),
        trim(to_char(v_salt, '999999990.999')),
        v_m.formula_version::TEXT
    );

    RETURN encode(sha256(v_canonical_text::bytea), 'hex');
END;
$$;
ALTER FUNCTION fn_compute_issue_fingerprint(INTEGER) OWNER TO billing_func_owner;
REVOKE ALL ON FUNCTION fn_compute_issue_fingerprint(INTEGER) FROM PUBLIC;

-- ----------------------------------------------------------------------------
-- 7. DECOUPLED INVALIDATION TRIGGER (Without Inverted-Lock Deadlock)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION trg_daily_record_invalidate()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    v_month_status VARCHAR(20);
BEGIN
    -- Verify parent month is in DRAFT status
    SELECT status INTO v_month_status FROM months WHERE id = COALESCE(NEW.month_id, OLD.month_id);
    IF v_month_status <> 'DRAFT' THEN
        RAISE EXCEPTION 'MONTH_NOT_IN_DRAFT: Parent month % has status %', COALESCE(NEW.month_id, OLD.month_id), v_month_status
            USING ERRCODE = '25001';
    END IF;

    -- Synchronize record_date and date if either is set
    IF NEW.date IS NOT NULL AND NEW.record_date IS NULL THEN
        NEW.record_date := NEW.date;
    ELSIF NEW.record_date IS NOT NULL AND NEW.date IS NULL THEN
        NEW.date := NEW.record_date;
    END IF;

    -- Automatic Invalidation on any fingerprint input modification
    IF (NEW.attendance_mue IS DISTINCT FROM OLD.attendance_mue OR
        NEW.attendance_mother IS DISTINCT FROM OLD.attendance_mother OR
        NEW.attendance_chatu IS DISTINCT FROM OLD.attendance_chatu OR
        NEW.attendance_pw IS DISTINCT FROM OLD.attendance_pw OR
        NEW.attendance_pw_ext IS DISTINCT FROM OLD.attendance_pw_ext OR
        NEW.attendance_snack IS DISTINCT FROM OLD.attendance_snack OR
        NEW.rice_issued_kg IS DISTINCT FROM OLD.rice_issued_kg OR
        NEW.dal_issued_kg IS DISTINCT FROM OLD.dal_issued_kg OR
        NEW.oil_issued_kg IS DISTINCT FROM OLD.oil_issued_kg OR
        NEW.salt_issued_kg IS DISTINCT FROM OLD.salt_issued_kg OR
        NEW.rice_issued IS DISTINCT FROM OLD.rice_issued OR
        NEW.dal_issued IS DISTINCT FROM OLD.dal_issued OR
        NEW.oil_issued IS DISTINCT FROM OLD.oil_issued OR
        NEW.salt_issued IS DISTINCT FROM OLD.salt_issued OR
        NEW.pregnant_mothers IS DISTINCT FROM OLD.pregnant_mothers OR
        NEW.lactating_mothers IS DISTINCT FROM OLD.lactating_mothers OR
        NEW.boys_6m_3y IS DISTINCT FROM OLD.boys_6m_3y OR
        NEW.girls_6m_3y IS DISTINCT FROM OLD.girls_6m_3y OR
        NEW.boys_3y_6y IS DISTINCT FROM OLD.boys_3y_6y OR
        NEW.girls_3y_6y IS DISTINCT FROM OLD.girls_3y_6y OR
        NEW.status IS DISTINCT FROM OLD.status OR
        NEW.record_date IS DISTINCT FROM OLD.record_date OR
        NEW.date IS DISTINCT FROM OLD.date) THEN
      
        IF OLD.is_standard_issue_confirmed IS TRUE OR OLD.issue_confirmation_hash IS NOT NULL THEN
            NEW.is_standard_issue_confirmed := FALSE;
            NEW.issue_confirmation_hash := NULL;
            NEW.confirmed_at := NULL;
            NEW.confirmed_by := NULL;
        END IF;
    END IF;

    -- Block direct manual confirmation activation without metadata
    IF NEW.is_standard_issue_confirmed IS TRUE THEN
        IF NEW.issue_confirmation_hash IS NULL OR NEW.confirmed_at IS NULL OR NEW.confirmed_by IS NULL THEN
            RAISE EXCEPTION 'CANNOT_CONFIRM_WITHOUT_METADATA' USING ERRCODE = '23502';
        END IF;
    END IF;

    RETURN NEW;
END;
$$;
ALTER FUNCTION trg_daily_record_invalidate() OWNER TO billing_func_owner;

DROP TRIGGER IF EXISTS enforce_daily_record_invalidation ON daily_records;
CREATE TRIGGER enforce_daily_record_invalidation
BEFORE UPDATE ON daily_records
FOR EACH ROW
EXECUTE FUNCTION trg_daily_record_invalidate();

-- ----------------------------------------------------------------------------
-- 8. TAMPER-PROOF CONFIRMATION PROCEDURE (sp_confirm_daily_issue)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE PROCEDURE sp_confirm_daily_issue(
    p_record_id INTEGER,
    p_requesting_user_id INTEGER,
    p_actor_user_id INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    v_month_id INTEGER;
    v_req_role VARCHAR(50);
    v_actor_role VARCHAR(50);
    v_month_owner_id INTEGER;
    v_month_status VARCHAR(20);
    v_current_hash VARCHAR(64);
    v_rec_month_id INTEGER;
BEGIN
    IF p_requesting_user_id IS NULL THEN
        RAISE EXCEPTION 'INVALID_REQUESTING_USER: requesting_user_id must not be null' USING ERRCODE = '28000';
    END IF;

    IF p_actor_user_id IS NULL THEN
        RAISE EXCEPTION 'INVALID_ACTOR_USER: actor_user_id must not be null' USING ERRCODE = '28000';
    END IF;

    -- 1. Resolve month_id without locking daily_records
    SELECT month_id INTO v_month_id FROM daily_records WHERE id = p_record_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'DAILY_RECORD_NOT_FOUND: Record % does not exist', p_record_id USING ERRCODE = 'P0002';
    END IF;

    -- 2. Acquire transaction-level advisory lock on parent month (Global Hierarchy Level 1)
    PERFORM pg_advisory_xact_lock(hashtext('month_lock'), v_month_id);

    -- 3. Lock parent month row (Global Hierarchy Level 2)
    SELECT user_id, status INTO v_month_owner_id, v_month_status FROM months WHERE id = v_month_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'MONTH_NOT_FOUND: Month % does not exist', v_month_id USING ERRCODE = 'P0002';
    END IF;

    -- 4. Verify month is in DRAFT status
    IF v_month_status <> 'DRAFT' THEN
        RAISE EXCEPTION 'MONTH_NOT_IN_DRAFT: Month % has status %', v_month_id, v_month_status USING ERRCODE = '25001';
    END IF;

    -- 5. Validate requesting user and actor
    SELECT role INTO v_req_role FROM users WHERE id = p_requesting_user_id AND is_active = true;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'UNAUTHORIZED_REQUESTER: User % is not an active user', p_requesting_user_id USING ERRCODE = '42501';
    END IF;

    SELECT role INTO v_actor_role FROM users WHERE id = p_actor_user_id AND is_active = true;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'UNAUTHORIZED_ACTOR: Actor % is not an active user', p_actor_user_id USING ERRCODE = '42501';
    END IF;

    IF v_req_role = 'WORKER' THEN
        IF p_requesting_user_id <> p_actor_user_id THEN
            RAISE EXCEPTION 'FORBIDDEN_ACTOR_IMPERSONATION: Worker cannot act as another user' USING ERRCODE = '42501';
        END IF;
        IF v_month_owner_id <> p_actor_user_id THEN
            RAISE EXCEPTION 'UNAUTHORIZED_MONTH_ACCESS: Worker does not own month %', v_month_id USING ERRCODE = '42501';
        END IF;
    ELSIF v_req_role = 'SUPERVISOR' OR v_req_role = 'ADMIN' THEN
        NULL;
    ELSE
        RAISE EXCEPTION 'UNAUTHORIZED_ROLE: Role % not permitted', v_req_role USING ERRCODE = '42501';
    END IF;

    -- 6. Lock the daily record (Global Hierarchy Level 3)
    SELECT month_id INTO v_rec_month_id FROM daily_records WHERE id = p_record_id FOR UPDATE;

    -- 7. Revalidate parent month link
    IF v_rec_month_id <> v_month_id THEN
        RAISE EXCEPTION 'RECORD_PARENT_MONTH_MUTATED: Month ID changed concurrently' USING ERRCODE = '40001';
    END IF;

    -- 8. Compute canonical fingerprint
    v_current_hash := fn_compute_issue_fingerprint(p_record_id);
    IF v_current_hash IS NULL THEN
        RAISE EXCEPTION 'FINGERPRINT_COMPUTATION_FAILED: Record % cannot be hashed', p_record_id USING ERRCODE = '22000';
    END IF;

    -- 9. Update confirmation columns
    UPDATE daily_records
    SET is_standard_issue_confirmed = TRUE,
        issue_confirmation_hash = v_current_hash,
        confirmed_at = CURRENT_TIMESTAMP,
        confirmed_by = p_actor_user_id,
        updated_at = CURRENT_TIMESTAMP
    WHERE id = p_record_id;
END;
$$;
ALTER PROCEDURE sp_confirm_daily_issue(INTEGER, INTEGER, INTEGER) OWNER TO billing_func_owner;
REVOKE ALL ON PROCEDURE sp_confirm_daily_issue(INTEGER, INTEGER, INTEGER) FROM PUBLIC;

-- ----------------------------------------------------------------------------
-- 9. HARDENED SUBMISSION VALIDATOR (fn_validate_month_for_submission)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_validate_month_for_submission(
    p_month_id INTEGER
)
RETURNS VOID
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    v_m RECORD;
    v_rec RECORD;
    v_computed_hash VARCHAR(64);
BEGIN
    SELECT * INTO v_m FROM months WHERE id = p_month_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'MONTH_NOT_FOUND: Month % does not exist', p_month_id
            USING ERRCODE = 'P0002';
    END IF;

    IF v_m.status <> 'DRAFT' THEN
        RAISE EXCEPTION 'INVALID_STATUS_FOR_SUBMISSION: Month % has status %; must be DRAFT', p_month_id, v_m.status
            USING ERRCODE = '25001';
    END IF;

    FOR v_rec IN
        SELECT * FROM daily_records
        WHERE month_id = p_month_id AND status = 'WORKING'
        ORDER BY COALESCE(record_date, date)
    LOOP
        -- Strict NULL and FALSE safety using IS NOT TRUE
        IF v_rec.is_standard_issue_confirmed IS NOT TRUE THEN
            RAISE EXCEPTION 'UNCONFIRMED_STANDARD_ISSUE: Date % has unconfirmed standard commodity issues',
                COALESCE(v_rec.record_date, v_rec.date)
                USING ERRCODE = 'check_violation';
        END IF;

        IF v_rec.issue_confirmation_hash IS NULL THEN
            RAISE EXCEPTION 'NULL_CONFIRMATION_HASH: Date % has NULL confirmation hash',
                COALESCE(v_rec.record_date, v_rec.date)
                USING ERRCODE = 'check_violation';
        END IF;

        -- Recompute fingerprint using authoritative dependencies
        v_computed_hash := fn_compute_issue_fingerprint(v_rec.id);
        IF v_computed_hash IS DISTINCT FROM v_rec.issue_confirmation_hash THEN
            RAISE EXCEPTION 'STALE_ISSUE_FINGERPRINT: Date % confirmation fingerprint mismatch (inputs changed after confirmation)',
                COALESCE(v_rec.record_date, v_rec.date)
                USING ERRCODE = 'check_violation';
        END IF;
    END LOOP;
END;
$$;
ALTER FUNCTION fn_validate_month_for_submission(INTEGER) OWNER TO billing_func_owner;
REVOKE ALL ON FUNCTION fn_validate_month_for_submission(INTEGER) FROM PUBLIC;

-- ----------------------------------------------------------------------------
-- 10. PRIVILEGE BOUNDARY & ACCESS CONTROL
-- ----------------------------------------------------------------------------
ALTER TABLE schedules OWNER TO billing_func_owner;
ALTER TABLE schedule_days OWNER TO billing_func_owner;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'billing_func_owner') THEN
        IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'users') THEN
            GRANT SELECT ON users TO billing_func_owner;
        END IF;
        IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'months') THEN
            GRANT SELECT, UPDATE ON months TO billing_func_owner;
        END IF;
        IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'daily_records') THEN
            GRANT SELECT, UPDATE ON daily_records TO billing_func_owner;
        END IF;
        IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'holidays') THEN
            GRANT SELECT ON holidays TO billing_func_owner;
        END IF;
    END IF;
END $$;

DO $$
DECLARE
    r text;
BEGIN
    FOR r IN SELECT unnest(ARRAY['billing_app', 'app_user'])
    LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
            EXECUTE format('GRANT USAGE ON SCHEMA public TO %I', r);
            EXECUTE format('GRANT SELECT, INSERT ON schedules, schedule_days, months, daily_records TO %I', r);
            EXECUTE format('GRANT EXECUTE ON FUNCTION fn_compute_issue_fingerprint(INTEGER) TO %I', r);
            EXECUTE format('GRANT EXECUTE ON PROCEDURE sp_confirm_daily_issue(INTEGER, INTEGER, INTEGER) TO %I', r);
            EXECUTE format('GRANT EXECUTE ON FUNCTION fn_validate_month_for_submission(INTEGER) TO %I', r);
        END IF;
    END LOOP;
END $$;
