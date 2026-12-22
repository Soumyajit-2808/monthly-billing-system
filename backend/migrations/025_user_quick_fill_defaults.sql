-- ============================================================================
-- Migration: 025_user_quick_fill_defaults.sql
-- Description: Create public.user_quick_fill_defaults for authenticated,
--              account-level Attendance Quick Fill preferences, strictly
--              separate from daily_records.
--
-- Safety notes:
-- 1. Forward-only, additive migration (does not alter historical tables or
--    daily attendance records).
-- 2. All six attendance columns are nullable non-negative integers so blank
--    fields remain blank instead of defaulting to arbitrary numbers.
-- 3. Executed inside migrate.js's outer transaction wrapper; do NOT use
--    top-level BEGIN/COMMIT/ROLLBACK/SAVEPOINT statements here.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.user_quick_fill_defaults (
    user_id INTEGER PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
    pregnant_mothers INTEGER CHECK (pregnant_mothers IS NULL OR pregnant_mothers >= 0),
    lactating_mothers INTEGER CHECK (lactating_mothers IS NULL OR lactating_mothers >= 0),
    boys_6m_3y INTEGER CHECK (boys_6m_3y IS NULL OR boys_6m_3y >= 0),
    girls_6m_3y INTEGER CHECK (girls_6m_3y IS NULL OR girls_6m_3y >= 0),
    boys_3y_6y INTEGER CHECK (boys_3y_6y IS NULL OR boys_3y_6y >= 0),
    girls_3y_6y INTEGER CHECK (girls_3y_6y IS NULL OR girls_3y_6y >= 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON public.user_quick_fill_defaults TO app_user;
    END IF;
END $$;
