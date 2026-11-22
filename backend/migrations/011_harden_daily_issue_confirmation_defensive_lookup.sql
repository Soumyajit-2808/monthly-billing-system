-- ============================================================================
-- Migration: 011_harden_daily_issue_confirmation_defensive_lookup.sql
-- Description: Hardens sp_confirm_daily_issue against concurrent record deletion:
--              1. Adds explicit IF NOT FOUND check after second daily_records lookup.
--              2. Employs IS DISTINCT FROM for null-safe parent-month revalidation.
-- Author: Senior PostgreSQL Architect, Database Security Engineer
-- Mode: Forward-only, Transactional DDL for ICDS West Bengal Centre 236
-- ============================================================================

-- Fail clearly if required security principal role does not exist (do not silently create)
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'billing_func_owner') THEN
        RAISE EXCEPTION 'MIGRATION_FAILED: Security principal role "billing_func_owner" does not exist'
            USING ERRCODE = '42704';
    END IF;
END $$;

-- ----------------------------------------------------------------------------
-- HARDENED PROCEDURE: sp_confirm_daily_issue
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
    v_month_owner_id INTEGER;
    v_month_status VARCHAR(20);
    v_current_hash VARCHAR(64);
    v_rec_month_id INTEGER;
BEGIN
    -- 1. Validate argument non-nullity
    IF p_requesting_user_id IS NULL THEN
        RAISE EXCEPTION 'INVALID_REQUESTING_USER: requesting_user_id must not be null' USING ERRCODE = '28000';
    END IF;

    IF p_actor_user_id IS NULL THEN
        RAISE EXCEPTION 'INVALID_ACTOR_USER: actor_user_id must not be null' USING ERRCODE = '28000';
    END IF;

    -- 2. Resolve month_id without locking daily_records
    SELECT month_id INTO v_month_id FROM daily_records WHERE id = p_record_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'DAILY_RECORD_NOT_FOUND: Record % does not exist', p_record_id USING ERRCODE = 'P0002';
    END IF;

    -- 3. Acquire transaction-level advisory lock on parent month (Global Hierarchy Level 1)
    PERFORM pg_advisory_xact_lock(hashtext('month_lock'), v_month_id);

    -- 4. Lock parent month row (Global Hierarchy Level 2)
    SELECT user_id, status INTO v_month_owner_id, v_month_status FROM months WHERE id = v_month_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'MONTH_NOT_FOUND: Month % does not exist', v_month_id USING ERRCODE = 'P0002';
    END IF;

    -- 5. Verify month is in DRAFT status
    IF v_month_status <> 'DRAFT' THEN
        RAISE EXCEPTION 'MONTH_NOT_IN_DRAFT: Month % has status %', v_month_id, v_month_status USING ERRCODE = '25001';
    END IF;

    -- 6. Validate requesting user and actor existence in users table
    PERFORM 1 FROM users WHERE id = p_requesting_user_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'UNAUTHORIZED_REQUESTER: User % does not exist', p_requesting_user_id USING ERRCODE = '42501';
    END IF;

    PERFORM 1 FROM users WHERE id = p_actor_user_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'UNAUTHORIZED_ACTOR: Actor % does not exist', p_actor_user_id USING ERRCODE = '42501';
    END IF;

    -- Impersonation rejection: actor cannot confirm on behalf of another user
    IF p_requesting_user_id <> p_actor_user_id THEN
        RAISE EXCEPTION 'FORBIDDEN_ACTOR_IMPERSONATION: Actor % cannot act as user %', p_actor_user_id, p_requesting_user_id USING ERRCODE = '42501';
    END IF;

    -- Tenant isolation / ownership rejection: user must own the parent month
    IF v_month_owner_id <> p_actor_user_id THEN
        RAISE EXCEPTION 'UNAUTHORIZED_MONTH_ACCESS: User % does not own month %', p_actor_user_id, v_month_id USING ERRCODE = '42501';
    END IF;

    -- 7. Lock the daily record (Global Hierarchy Level 3)
    SELECT month_id INTO v_rec_month_id FROM daily_records WHERE id = p_record_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'DAILY_RECORD_NOT_FOUND: Record % does not exist', p_record_id USING ERRCODE = 'P0002';
    END IF;

    -- 8. Revalidate parent month link (Null-safe ternary comparison)
    IF v_rec_month_id IS DISTINCT FROM v_month_id THEN
        RAISE EXCEPTION 'RECORD_PARENT_MONTH_MUTATED: Month ID changed concurrently' USING ERRCODE = '40001';
    END IF;

    -- 9. Compute canonical fingerprint
    v_current_hash := fn_compute_issue_fingerprint(p_record_id);
    IF v_current_hash IS NULL THEN
        RAISE EXCEPTION 'FINGERPRINT_COMPUTATION_FAILED: Record % cannot be hashed', p_record_id USING ERRCODE = '22000';
    END IF;

    -- 10. Update confirmation metadata
    UPDATE daily_records
    SET is_standard_issue_confirmed = TRUE,
        issue_confirmation_hash = v_current_hash,
        confirmed_at = CURRENT_TIMESTAMP,
        confirmed_by = p_actor_user_id
    WHERE id = p_record_id;
END;
$$;

-- Security Hardening & Privilege Restoration
ALTER PROCEDURE sp_confirm_daily_issue(INTEGER, INTEGER, INTEGER) OWNER TO billing_func_owner;
REVOKE ALL ON PROCEDURE sp_confirm_daily_issue(INTEGER, INTEGER, INTEGER) FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
        GRANT EXECUTE ON PROCEDURE sp_confirm_daily_issue(INTEGER, INTEGER, INTEGER) TO app_user;
    END IF;
END $$;
