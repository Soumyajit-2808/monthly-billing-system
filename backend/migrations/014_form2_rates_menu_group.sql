-- Migration 014: Form 2 explicit menu_group architecture (Approach B)
-- Adds explicit menu_group dimension ('GROUP_1' | 'GROUP_2') to form_2_rates,
-- safely reconciles the approved 12 legacy rows in local development onto the single
-- active weekly schedule (ICDS_WB_CENTRE_236_STD / id = 1), deactivates legacy
-- schedule id = 2 ('GROUP_2') without deleting it, enforces NOT NULL + CHECK +
-- composite UNIQUE (category, rate_status, schedule_id, menu_group), and preserves
-- foreign keys, monetary values, and least-privilege grants.
--
-- Note: Executed inside migrate.js's outer transaction wrapper; do NOT use
-- top-level BEGIN/COMMIT/ROLLBACK/SAVEPOINT statements here.

ALTER TABLE form_2_rates
    ADD COLUMN IF NOT EXISTS menu_group VARCHAR(20);

DO $$
DECLARE
    v_null_schedule_count INTEGER := 0;
    v_invalid_domain_count INTEGER := 0;
    v_invalid_group_count INTEGER := 0;
    v_total_rows INTEGER := 0;
    v_std_schedule_id INTEGER;
    v_std_is_active BOOLEAN;
    v_legacy_code VARCHAR(100);
    v_legacy_name VARCHAR(255);
    v_matched_count INTEGER := 0;
    v_conflict_count INTEGER := 0;
    v_months_ref_count INTEGER := 0;
    v_f1_ref_count INTEGER := 0;
    v_f2_ref_count INTEGER := 0;
    v_remaining_unmapped INTEGER := 0;
    v_non_std_rows INTEGER := 0;
    v_post_total_rows INTEGER := 0;
    v_group2_sched_count INTEGER := 0;
    v_conname TEXT;
BEGIN
    -- 1. Fail closed if any row has NULL schedule_id
    SELECT COUNT(*) INTO v_null_schedule_count
    FROM form_2_rates
    WHERE schedule_id IS NULL;

    IF v_null_schedule_count > 0 THEN
        RAISE EXCEPTION 'Migration 014 blocked: % form_2_rates row(s) have NULL schedule_id', v_null_schedule_count;
    END IF;

    -- 2. Fail closed on unknown category or rate_status
    SELECT COUNT(*) INTO v_invalid_domain_count
    FROM form_2_rates
    WHERE category NOT IN ('VEGETABLE', 'POTATO', 'EGG', 'CHATU')
       OR rate_status NOT IN ('CURRENT', 'PREVIOUS');

    IF v_invalid_domain_count > 0 THEN
        RAISE EXCEPTION 'Migration 014 blocked: % form_2_rates row(s) have invalid category or rate_status', v_invalid_domain_count;
    END IF;

    -- 3. Fail closed if any pre-populated menu_group is outside allowed values
    SELECT COUNT(*) INTO v_invalid_group_count
    FROM form_2_rates
    WHERE menu_group IS NOT NULL
      AND menu_group NOT IN ('GROUP_1', 'GROUP_2');

    IF v_invalid_group_count > 0 THEN
        RAISE EXCEPTION 'Migration 014 blocked: % form_2_rates row(s) have invalid menu_group value', v_invalid_group_count;
    END IF;

    -- 4. Verify canonical weekly schedule exists and is active
    SELECT id, is_active
    INTO v_std_schedule_id, v_std_is_active
    FROM schedules
    WHERE code = 'ICDS_WB_CENTRE_236_STD';

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Migration 014 blocked: canonical schedule code ICDS_WB_CENTRE_236_STD does not exist';
    END IF;

    IF v_std_is_active IS DISTINCT FROM TRUE THEN
        RAISE EXCEPTION 'Migration 014 blocked: canonical schedule ICDS_WB_CENTRE_236_STD (id=%) is not active', v_std_schedule_id;
    END IF;

    SELECT COUNT(*) INTO v_total_rows FROM form_2_rates;

    -- 5A. Fresh database fast path (0 rows in form_2_rates, e.g. baseline + 001..013)
    IF v_total_rows = 0 THEN
        SELECT COUNT(*) INTO v_group2_sched_count
        FROM schedules
        WHERE code = 'GROUP_2' OR name = 'GROUP_2';

        IF v_group2_sched_count > 0 THEN
            RAISE EXCEPTION 'Migration 014 blocked: found % GROUP_2 schedule row(s) while form_2_rates is empty', v_group2_sched_count;
        END IF;
    ELSE
        -- 5B. Legacy development database reconciliation path
        IF v_std_schedule_id <> 1 THEN
            RAISE EXCEPTION 'Migration 014 blocked: expected canonical schedule id=1 for legacy reconciliation, found id=%', v_std_schedule_id;
        END IF;

        SELECT code, name
        INTO v_legacy_code, v_legacy_name
        FROM schedules
        WHERE id = 2;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Migration 014 blocked: legacy schedule id=2 not found while form_2_rates has % row(s)', v_total_rows;
        END IF;

        IF v_legacy_code IS DISTINCT FROM 'GROUP_2' OR v_legacy_name IS DISTINCT FROM 'GROUP_2' THEN
            RAISE EXCEPTION 'Migration 014 blocked: legacy schedule id=2 mismatch (code=%, name=%)', v_legacy_code, v_legacy_name;
        END IF;

        IF v_total_rows <> 12 THEN
            RAISE EXCEPTION 'Migration 014 blocked: expected exactly 12 approved legacy form_2_rates rows, found %', v_total_rows;
        END IF;

        -- Strictly verify every single approved legacy row (id, category, rate_status, schedule_id, mother_rate, child_rate)
        WITH expected_legacy(id, category, rate_status, schedule_id, mother_rate, child_rate, target_menu_group) AS (
            VALUES
                (3,  'POTATO'::VARCHAR(50),    'PREVIOUS'::VARCHAR(20), 1, 0.84::NUMERIC(10,2), 0.00::NUMERIC(10,2), 'GROUP_1'::VARCHAR(20)),
                (4,  'POTATO'::VARCHAR(50),    'CURRENT'::VARCHAR(20),  1, 0.84::NUMERIC(10,2), 0.00::NUMERIC(10,2), 'GROUP_1'::VARCHAR(20)),
                (7,  'EGG'::VARCHAR(50),       'PREVIOUS'::VARCHAR(20), 1, 6.50::NUMERIC(10,2), 6.50::NUMERIC(10,2), 'GROUP_1'::VARCHAR(20)),
                (8,  'EGG'::VARCHAR(50),       'CURRENT'::VARCHAR(20),  1, 8.50::NUMERIC(10,2), 8.50::NUMERIC(10,2), 'GROUP_1'::VARCHAR(20)),
                (11, 'CHATU'::VARCHAR(50),     'PREVIOUS'::VARCHAR(20), 1, 0.00::NUMERIC(10,2), 1.67::NUMERIC(10,2), 'GROUP_1'::VARCHAR(20)),
                (12, 'CHATU'::VARCHAR(50),     'CURRENT'::VARCHAR(20),  1, 0.00::NUMERIC(10,2), 1.67::NUMERIC(10,2), 'GROUP_1'::VARCHAR(20)),
                (1,  'VEGETABLE'::VARCHAR(50), 'PREVIOUS'::VARCHAR(20), 2, 0.23::NUMERIC(10,2), 0.11::NUMERIC(10,2), 'GROUP_2'::VARCHAR(20)),
                (2,  'VEGETABLE'::VARCHAR(50), 'CURRENT'::VARCHAR(20),  2, 0.23::NUMERIC(10,2), 0.41::NUMERIC(10,2), 'GROUP_2'::VARCHAR(20)),
                (5,  'POTATO'::VARCHAR(50),    'PREVIOUS'::VARCHAR(20), 2, 1.40::NUMERIC(10,2), 0.98::NUMERIC(10,2), 'GROUP_2'::VARCHAR(20)),
                (6,  'POTATO'::VARCHAR(50),    'CURRENT'::VARCHAR(20),  2, 1.40::NUMERIC(10,2), 1.68::NUMERIC(10,2), 'GROUP_2'::VARCHAR(20)),
                (9,  'EGG'::VARCHAR(50),       'PREVIOUS'::VARCHAR(20), 2, 6.50::NUMERIC(10,2), 3.25::NUMERIC(10,2), 'GROUP_2'::VARCHAR(20)),
                (10, 'EGG'::VARCHAR(50),       'CURRENT'::VARCHAR(20),  2, 8.50::NUMERIC(10,2), 4.25::NUMERIC(10,2), 'GROUP_2'::VARCHAR(20))
        )
        SELECT COUNT(*) INTO v_matched_count
        FROM form_2_rates r
        JOIN expected_legacy e
          ON r.id = e.id
         AND r.category = e.category
         AND r.rate_status = e.rate_status
         AND r.schedule_id = e.schedule_id
         AND r.mother_rate = e.mother_rate
         AND r.child_rate = e.child_rate
         AND (r.menu_group IS NULL OR r.menu_group = e.target_menu_group);

        IF v_matched_count <> 12 THEN
            RAISE EXCEPTION 'Migration 014 blocked: form_2_rates data does not match the 12 approved legacy rows (matched=%)', v_matched_count;
        END IF;

        -- Pre-consolidation duplicate/conflict check across target key (category, rate_status, schedule_id=1, menu_group)
        WITH projected AS (
            SELECT
                category,
                rate_status,
                1 AS target_schedule_id,
                CASE
                    WHEN schedule_id = 1 THEN 'GROUP_1'
                    WHEN schedule_id = 2 THEN 'GROUP_2'
                END AS target_menu_group
            FROM form_2_rates
        )
        SELECT COUNT(*) INTO v_conflict_count
        FROM (
            SELECT category, rate_status, target_schedule_id, target_menu_group
            FROM projected
            GROUP BY category, rate_status, target_schedule_id, target_menu_group
            HAVING COUNT(*) > 1
        ) dup;

        IF v_conflict_count > 0 THEN
            RAISE EXCEPTION 'Migration 014 blocked: pre-consolidation target key conflict detected (% groups)', v_conflict_count;
        END IF;
    END IF;

    -- 5C. Dynamically discover and drop legacy 3-column (category, rate_status, schedule_id)
    --     unique constraint(s) BEFORE consolidating GROUP_2 rows onto schedule_id = 1
    --     so POTATO and EGG rows do not collide on the legacy 3-column key.
    FOR v_conname IN
        SELECT c.conname
        FROM pg_constraint c
        JOIN pg_class t ON c.conrelid = t.oid
        JOIN pg_namespace n ON t.relnamespace = n.oid
        WHERE n.nspname = current_schema()
          AND t.relname = 'form_2_rates'
          AND c.contype = 'u'
          AND array_length(c.conkey, 1) = 3
          AND (
              SELECT array_agg(a.attname::TEXT ORDER BY u.ord)
              FROM unnest(c.conkey) WITH ORDINALITY AS u(attnum, ord)
              JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = u.attnum
          ) @> ARRAY['category', 'rate_status', 'schedule_id']::TEXT[]
    LOOP
        EXECUTE format('ALTER TABLE form_2_rates DROP CONSTRAINT %I', v_conname);
    END LOOP;

    -- 5D. Explicit approved 12-row reconciliation (preserve monetary rates and row IDs)
    IF v_total_rows > 0 THEN
        UPDATE form_2_rates
        SET menu_group = 'GROUP_1'
        WHERE id IN (3, 4, 7, 8, 11, 12)
          AND schedule_id = 1;

        UPDATE form_2_rates
        SET schedule_id = 1,
            menu_group = 'GROUP_2'
        WHERE id IN (1, 2, 5, 6, 9, 10)
          AND schedule_id = 2;

        -- Post-reconciliation row & reference verification
        SELECT COUNT(*) INTO v_post_total_rows FROM form_2_rates;
        IF v_post_total_rows <> 12 THEN
            RAISE EXCEPTION 'Migration 014 aborted: unexpected row count after reconciliation (%)', v_post_total_rows;
        END IF;

        SELECT COUNT(*) INTO v_remaining_unmapped
        FROM form_2_rates
        WHERE menu_group IS NULL OR menu_group NOT IN ('GROUP_1', 'GROUP_2');

        IF v_remaining_unmapped > 0 THEN
            RAISE EXCEPTION 'Migration 014 aborted: % form_2_rates row(s) remained unmapped after reconciliation', v_remaining_unmapped;
        END IF;

        SELECT COUNT(*) INTO v_non_std_rows
        FROM form_2_rates
        WHERE schedule_id <> 1;

        IF v_non_std_rows > 0 THEN
            RAISE EXCEPTION 'Migration 014 aborted: % form_2_rates row(s) not assigned to canonical schedule_id=1', v_non_std_rows;
        END IF;

        -- Ensure zero remaining references to legacy schedule id=2 before deactivation
        SELECT COUNT(*) INTO v_months_ref_count FROM months WHERE schedule_id = 2;
        SELECT COUNT(*) INTO v_f1_ref_count FROM form_1_rates WHERE schedule_id = 2;
        SELECT COUNT(*) INTO v_f2_ref_count FROM form_2_rates WHERE schedule_id = 2;

        IF v_months_ref_count > 0 OR v_f1_ref_count > 0 OR v_f2_ref_count > 0 THEN
            RAISE EXCEPTION 'Migration 014 blocked: legacy schedule_id=2 still referenced (months=%, form_1_rates=%, form_2_rates=%)',
                v_months_ref_count, v_f1_ref_count, v_f2_ref_count;
        END IF;

        -- Preserve historical schedule id=2 row and mark it inactive
        UPDATE schedules
        SET is_active = FALSE
        WHERE id = 2
          AND code = 'GROUP_2'
          AND name = 'GROUP_2';
    END IF;
END $$;

-- 6. Enforce NOT NULL on schedule_id and menu_group
ALTER TABLE form_2_rates
    ALTER COLUMN schedule_id SET NOT NULL;

ALTER TABLE form_2_rates
    ALTER COLUMN menu_group SET NOT NULL;

-- 7. Enforce allowed menu_group values
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint c
        JOIN pg_class t ON c.conrelid = t.oid
        JOIN pg_namespace n ON t.relnamespace = n.oid
        WHERE n.nspname = current_schema()
          AND t.relname = 'form_2_rates'
          AND c.conname = 'form_2_rates_menu_group_check'
    ) THEN
        ALTER TABLE form_2_rates
            ADD CONSTRAINT form_2_rates_menu_group_check
            CHECK (menu_group IN ('GROUP_1', 'GROUP_2'));
    END IF;
END $$;

-- 8. Create composite UNIQUE (category, rate_status, schedule_id, menu_group)
--    after reconciliation and verify foreign key integrity
DO $$
DECLARE
    v_fk_count INTEGER := 0;
BEGIN
    IF EXISTS (
        SELECT 1
        FROM form_2_rates
        GROUP BY category, rate_status, schedule_id, menu_group
        HAVING COUNT(*) > 1
    ) THEN
        RAISE EXCEPTION 'Migration 014 aborted: duplicate (category, rate_status, schedule_id, menu_group) rows detected';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint c
        JOIN pg_class t ON c.conrelid = t.oid
        JOIN pg_namespace n ON t.relnamespace = n.oid
        WHERE n.nspname = current_schema()
          AND t.relname = 'form_2_rates'
          AND c.contype = 'u'
          AND array_length(c.conkey, 1) = 4
          AND (
              SELECT array_agg(a.attname::TEXT ORDER BY u.ord)
              FROM unnest(c.conkey) WITH ORDINALITY AS u(attnum, ord)
              JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = u.attnum
          ) @> ARRAY['category', 'rate_status', 'schedule_id', 'menu_group']::TEXT[]
    ) THEN
        ALTER TABLE form_2_rates
            ADD CONSTRAINT uq_form_2_rates_cat_status_sched_group
            UNIQUE (category, rate_status, schedule_id, menu_group);
    END IF;

    -- Verify foreign key constraint form_2_rates(schedule_id) -> schedules(id) remains intact
    SELECT COUNT(*) INTO v_fk_count
    FROM pg_constraint c
    JOIN pg_class t ON c.conrelid = t.oid
    JOIN pg_namespace n ON t.relnamespace = n.oid
    JOIN pg_class rt ON c.confrelid = rt.oid
    WHERE n.nspname = current_schema()
      AND t.relname = 'form_2_rates'
      AND rt.relname = 'schedules'
      AND c.contype = 'f';

    IF v_fk_count < 1 THEN
        RAISE EXCEPTION 'Migration 014 aborted: foreign key from form_2_rates to schedules is missing';
    END IF;
END $$;

-- 9. Preserve least-privilege read grants when billing_func_owner role exists
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'billing_func_owner') THEN
        GRANT SELECT ON schedules, schedule_days, form_2_rates TO billing_func_owner;
    END IF;
END $$;
