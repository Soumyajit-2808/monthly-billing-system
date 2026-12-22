-- ============================================================================
-- Migration: 024_months_opening_stock_non_negative.sql
-- Description: Add and validate non-negative CHECK constraints on
--              public.months (opening_rice, opening_dal, opening_oil,
--              opening_salt).
--
-- Safety notes:
-- 1. Forward-only migration. Historical migrations (001-023) are untouched.
-- 2. Adds each CHECK constraint as NOT VALID first, checks existing rows
--    without modifying any data, and aborts constraint validation with a
--    diagnostic listing table, row IDs, and offending columns if any negative
--    opening-stock values exist.
-- 3. Validates all four constraints only when zero negative rows exist.
-- 4. Executed inside migrate.js's outer transaction wrapper; do NOT use
--    top-level BEGIN/COMMIT/ROLLBACK/SAVEPOINT statements here.
-- 5. Daily negative *_received stock loans/adjustments on daily_records are
--    intentionally unaffected by this migration.
-- ============================================================================

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_months_opening_rice_non_negative'
          AND conrelid = 'public.months'::regclass
    ) THEN
        ALTER TABLE public.months
            ADD CONSTRAINT chk_months_opening_rice_non_negative
            CHECK (opening_rice >= 0) NOT VALID;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_months_opening_dal_non_negative'
          AND conrelid = 'public.months'::regclass
    ) THEN
        ALTER TABLE public.months
            ADD CONSTRAINT chk_months_opening_dal_non_negative
            CHECK (opening_dal >= 0) NOT VALID;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_months_opening_oil_non_negative'
          AND conrelid = 'public.months'::regclass
    ) THEN
        ALTER TABLE public.months
            ADD CONSTRAINT chk_months_opening_oil_non_negative
            CHECK (opening_oil >= 0) NOT VALID;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_months_opening_salt_non_negative'
          AND conrelid = 'public.months'::regclass
    ) THEN
        ALTER TABLE public.months
            ADD CONSTRAINT chk_months_opening_salt_non_negative
            CHECK (opening_salt >= 0) NOT VALID;
    END IF;
END $$;

DO $$
DECLARE
    v_invalid_count INTEGER := 0;
    v_invalid_details TEXT := '';
BEGIN
    SELECT
        COUNT(*)::int,
        COALESCE(
            string_agg(
                format(
                    'id=%s(user_id=%s, %s/%s: %s)',
                    id,
                    user_id,
                    month,
                    year,
                    concat_ws(
                        ', ',
                        CASE WHEN opening_rice < 0 THEN 'opening_rice=' || opening_rice::text END,
                        CASE WHEN opening_dal < 0 THEN 'opening_dal=' || opening_dal::text END,
                        CASE WHEN opening_oil < 0 THEN 'opening_oil=' || opening_oil::text END,
                        CASE WHEN opening_salt < 0 THEN 'opening_salt=' || opening_salt::text END
                    )
                ),
                '; '
                ORDER BY id
            ),
            ''
        )
    INTO v_invalid_count, v_invalid_details
    FROM public.months
    WHERE opening_rice < 0
       OR opening_dal < 0
       OR opening_oil < 0
       OR opening_salt < 0;

    IF v_invalid_count > 0 THEN
        RAISE EXCEPTION
            'MIGRATION_024_INVALID_OPENING_STOCK: Table public.months has % row(s) with negative opening stock [%]. Constraint validation stopped; manual resolution is required without modifying data automatically.',
            v_invalid_count,
            v_invalid_details
            USING ERRCODE = 'check_violation';
    END IF;
END $$;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_months_opening_rice_non_negative'
          AND conrelid = 'public.months'::regclass
          AND NOT convalidated
    ) THEN
        ALTER TABLE public.months VALIDATE CONSTRAINT chk_months_opening_rice_non_negative;
    END IF;

    IF EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_months_opening_dal_non_negative'
          AND conrelid = 'public.months'::regclass
          AND NOT convalidated
    ) THEN
        ALTER TABLE public.months VALIDATE CONSTRAINT chk_months_opening_dal_non_negative;
    END IF;

    IF EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_months_opening_oil_non_negative'
          AND conrelid = 'public.months'::regclass
          AND NOT convalidated
    ) THEN
        ALTER TABLE public.months VALIDATE CONSTRAINT chk_months_opening_oil_non_negative;
    END IF;

    IF EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_months_opening_salt_non_negative'
          AND conrelid = 'public.months'::regclass
          AND NOT convalidated
    ) THEN
        ALTER TABLE public.months VALIDATE CONSTRAINT chk_months_opening_salt_non_negative;
    END IF;
END $$;
