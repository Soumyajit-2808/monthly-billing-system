-- ============================================================================
-- Migration: 012_admin_maintenance.sql
-- Description: Establishes administrative authorization foundation and audit log:
--              1. Adds role ('WORKER', 'ADMIN') and is_active to public.users.
--              2. Creates append-only public.admin_audit_log for administrative tracking.
--              3. Configures honest attribution constraints and audit indexes.
-- Author: Senior PostgreSQL Architect, Database Security Engineer
-- Mode: Idempotent, Transactional DDL for ICDS West Bengal Centre 236
-- Milestone: 8E-3A
-- Architecture Note:
--   The sole-administrator invariant is application-enforced via
--   pg_advisory_xact_lock under Architecture C to prevent trigger
--   lock-order inversion deadlocks (Milestone 8E-2H review).
--   No BEFORE UPDATE OR DELETE row trigger is installed on public.users.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. USER AUTHORIZATION FIELDS
-- ----------------------------------------------------------------------------

-- Add role and is_active columns with safe defaults preserving existing users as active WORKERs
ALTER TABLE public.users 
    ADD COLUMN IF NOT EXISTS role VARCHAR(20) NOT NULL DEFAULT 'WORKER',
    ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true;

-- Ensure default values remain explicit if columns pre-existed without defaults
ALTER TABLE public.users 
    ALTER COLUMN role SET DEFAULT 'WORKER',
    ALTER COLUMN is_active SET DEFAULT true;

-- Add check constraint restricting role strictly to WORKER and ADMIN in Version 1
-- Note: SUPERVISOR is intentionally excluded from Version 1 until centre-mapping schemas exist.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint c
        JOIN pg_class t ON c.conrelid = t.oid
        JOIN pg_namespace n ON t.relnamespace = n.oid
        WHERE n.nspname = 'public' AND t.relname = 'users' AND c.conname = 'chk_users_role_valid'
    ) THEN
        ALTER TABLE public.users 
            ADD CONSTRAINT chk_users_role_valid CHECK (role IN ('WORKER', 'ADMIN'));
    END IF;
END $$;

-- Partial index for active user role lookups and administrator count validation
CREATE INDEX IF NOT EXISTS idx_users_role_active 
    ON public.users (role, is_active) 
    WHERE is_active = true;

-- ----------------------------------------------------------------------------
-- 2. ADMINISTRATIVE AUDIT TABLE
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.admin_audit_log (
    id BIGSERIAL PRIMARY KEY,
    actor_user_id INTEGER REFERENCES public.users(id),
    actor_attribution_type VARCHAR(30) NOT NULL,
    db_session_user VARCHAR(63) NOT NULL DEFAULT SESSION_USER,
    operation VARCHAR(60) NOT NULL,
    target_user_id INTEGER REFERENCES public.users(id),
    month_id INTEGER REFERENCES public.months(id),
    daily_record_id INTEGER,
    old_data JSONB,
    new_data JSONB,
    reason TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,

    -- Constraint: Actor attribution type check
    CONSTRAINT chk_admin_audit_attribution_type CHECK (
        actor_attribution_type IN ('APPLICATION', 'CLI_BOOTSTRAP', 'CLI_RECOVERY')
    ),

    -- Constraint: Restrict nullable actor attribution honestly to bootstrap/recovery
    -- Application actions MUST have an authenticated actor_user_id.
    -- Initial bootstrap and emergency recovery occur out-of-band via CLI where actor_user_id is NULL.
    CONSTRAINT chk_admin_audit_actor_attribution CHECK (
        (actor_attribution_type = 'APPLICATION' AND actor_user_id IS NOT NULL) OR
        (actor_attribution_type IN ('CLI_BOOTSTRAP', 'CLI_RECOVERY') AND actor_user_id IS NULL)
    ),

    -- Constraint: Operation name validation (non-empty string of at least 3 characters)
    CONSTRAINT chk_admin_audit_operation_valid CHECK (
        char_length(trim(operation)) >= 3
    ),

    -- Constraint: Mandatory non-empty administrative justification reason
    CONSTRAINT chk_admin_audit_reason_not_empty CHECK (
        char_length(trim(reason)) > 0
    )
);

-- ----------------------------------------------------------------------------
-- 3. ADMINISTRATIVE AUDIT INDEXES
-- ----------------------------------------------------------------------------

CREATE INDEX IF NOT EXISTS idx_admin_audit_log_created_at 
    ON public.admin_audit_log (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_admin_audit_log_actor_user_id 
    ON public.admin_audit_log (actor_user_id);

CREATE INDEX IF NOT EXISTS idx_admin_audit_log_target_user_id 
    ON public.admin_audit_log (target_user_id) 
    WHERE target_user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_admin_audit_log_month_id 
    ON public.admin_audit_log (month_id) 
    WHERE month_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_admin_audit_log_daily_record_id 
    ON public.admin_audit_log (daily_record_id) 
    WHERE daily_record_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_admin_audit_log_operation 
    ON public.admin_audit_log (operation);

-- ----------------------------------------------------------------------------
-- 4. DISCRETIONARY ACCESS CONTROL (DAC) & ARCHITECTURE C BOUNDARIES
-- ----------------------------------------------------------------------------
-- SECURITY NOTICE:
-- Under Architecture C, the Express application and administrative CLI connect
-- via a shared database credential (typically postgres or database owner).
-- In PostgreSQL, database superusers and object owners bypass table-level REVOKE.
-- Therefore, immutability of admin_audit_log against direct SQL modification by the
-- connection owner is not enforced by DAC alone; application-level discipline and
-- dedicated transaction boundaries are required.
-- If an unprivileged application role (app_user) exists in the cluster, grant INSERT/SELECT
-- and revoke destructive DML as a defense-in-depth measure.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT ON public.admin_audit_log TO app_user;
        GRANT USAGE, SELECT ON SEQUENCE public.admin_audit_log_id_seq TO app_user;
        REVOKE UPDATE, DELETE, TRUNCATE ON public.admin_audit_log FROM app_user;
    END IF;
END $$;
