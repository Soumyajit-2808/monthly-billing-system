-- Migration 021: Least-Privilege Governance SELECT + Key-Column FOR SHARE Grants for billing_func_owner
-- Grants SELECT and single-key-column UPDATE (required by PostgreSQL for SELECT ... FOR SHARE)
-- to billing_func_owner (NOLOGIN, NOINHERIT) on governance/evidence tables locked by
-- SECURITY DEFINER fn_submit_month(). Does NOT grant table-wide UPDATE, INSERT, DELETE,
-- or TRUNCATE, and preserves app_user as strictly SELECT-only.
--
-- Note: Executed inside migrate.js's outer transaction wrapper; do NOT use
-- top-level BEGIN/COMMIT/ROLLBACK/SAVEPOINT statements here.

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'billing_func_owner') THEN
        GRANT SELECT, UPDATE (schedule_id) ON public.schedule_active_governance TO billing_func_owner;
        GRANT SELECT, UPDATE (id) ON public.form_1_norm_sets TO billing_func_owner;
        GRANT SELECT, UPDATE (id) ON public.documentary_evidence TO billing_func_owner;
        GRANT SELECT, UPDATE (id) ON public.form_2_rate_batches TO billing_func_owner;
    END IF;
END $$;
