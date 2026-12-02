-- Migration 022: Least-Privilege Sequence USAGE Grant for billing_func_owner on form_2_rates_id_seq
-- Required by SECURITY DEFINER fn_save_app_rate_config() when executing
-- INSERT INTO public.form_2_rates ... ON CONFLICT DO UPDATE (evaluates nextval()).
-- Preserves app_user as SELECT-only on form_2_rates with zero sequence privileges.
--
-- Note: Executed inside migrate.js's outer transaction wrapper; do NOT use
-- top-level BEGIN/COMMIT/ROLLBACK/SAVEPOINT statements here.

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'billing_func_owner') THEN
        GRANT USAGE ON SEQUENCE public.form_2_rates_id_seq TO billing_func_owner;
    END IF;
END $$;
