-- Migration 015: Immutable Historical Billing Snapshot Capture on Submission
-- Replaces fn_submit_month() so that transitioning DRAFT -> SUBMITTED atomically
-- captures all 12 CURRENT and 12 PREVIOUS Form 2 rate values (6 CURRENT + 6 PREVIOUS
-- category/menu_group rows), schedule ID/code/weekday_map, and Form 1 calculation
-- norms into months.rate_snapshot (snapshot_version: 2), while preserving the 12
-- top-level keys required by fn_validate_rate_snapshot().
--
-- Concurrency & locking strategy:
--   1. Locks the target months row FOR UPDATE.
--   2. Acquires pg_advisory_xact_lock on hashtext('snapshot_schedule_' || schedule_id)
--      to serialize against concurrent cooperating schedule/rate writers (this advisory
--      lock coordinates cooperating writers only and does not block non-cooperating writers).
--   3. Captures and locks (FOR SHARE) schedules, schedule_days, and form_2_rates within
--      one unified CTE statement so all captured rows come from the same PostgreSQL
--      statement snapshot, failing closed if any required dependency is missing or invalid.
--   4. Persists rate_snapshot atomically alongside status = 'SUBMITTED' in one UPDATE.

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'billing_func_owner') THEN
        GRANT UPDATE (rate_snapshot) ON months TO billing_func_owner;
        GRANT UPDATE (category) ON form_2_rates TO billing_func_owner;
    END IF;
END $$;

CREATE OR REPLACE FUNCTION fn_submit_month(
    p_month_id INTEGER,
    p_actor_id INTEGER
) RETURNS VOID AS $$
DECLARE
    v_owner_id INTEGER;
    v_status VARCHAR(20);
    v_schedule_id INTEGER;
    v_schedule_code VARCHAR(100);
    v_schedule_active BOOLEAN;
    v_weekday_count INTEGER := 0;
    v_distinct_weekdays INTEGER := 0;
    v_weekday_map JSONB := '{}'::JSONB;
    v_current_rates JSONB := '{}'::JSONB;
    v_previous_rates JSONB := '{}'::JSONB;
    v_current_count INTEGER := 0;
    v_previous_count INTEGER := 0;
    v_snapshot JSONB;
    v_captured_at TEXT;

    -- Individual rate variables for strict completeness verification (12 CURRENT + 12 PREVIOUS values)
    v_c_g1_chatu_m NUMERIC(10,2);   v_c_g1_chatu_c NUMERIC(10,2);
    v_c_g1_egg_m NUMERIC(10,2);     v_c_g1_egg_c NUMERIC(10,2);
    v_c_g1_potato_m NUMERIC(10,2);  v_c_g1_potato_c NUMERIC(10,2);
    v_c_g2_veg_m NUMERIC(10,2);     v_c_g2_veg_c NUMERIC(10,2);
    v_c_g2_egg_m NUMERIC(10,2);     v_c_g2_egg_c NUMERIC(10,2);
    v_c_g2_potato_m NUMERIC(10,2);  v_c_g2_potato_c NUMERIC(10,2);

    v_p_g1_chatu_m NUMERIC(10,2);   v_p_g1_chatu_c NUMERIC(10,2);
    v_p_g1_egg_m NUMERIC(10,2);     v_p_g1_egg_c NUMERIC(10,2);
    v_p_g1_potato_m NUMERIC(10,2);  v_p_g1_potato_c NUMERIC(10,2);
    v_p_g2_veg_m NUMERIC(10,2);     v_p_g2_veg_c NUMERIC(10,2);
    v_p_g2_egg_m NUMERIC(10,2);     v_p_g2_egg_c NUMERIC(10,2);
    v_p_g2_potato_m NUMERIC(10,2);  v_p_g2_potato_c NUMERIC(10,2);
BEGIN
    -- 1. Lock target month row exclusively
    SELECT user_id, status, schedule_id
    INTO v_owner_id, v_status, v_schedule_id
    FROM months
    WHERE id = p_month_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'MONTH_NOT_FOUND: Month ID % does not exist', p_month_id;
    END IF;

    IF v_status IS DISTINCT FROM 'DRAFT' THEN
        RAISE EXCEPTION 'INVALID_STATUS_FOR_SUBMISSION: Month % has status %; must be DRAFT', p_month_id, v_status
            USING ERRCODE = '25001';
    END IF;

    IF v_schedule_id IS NULL THEN
        RAISE EXCEPTION 'MISSING_SCHEDULE_DEPENDENCY: Month % has no schedule_id assigned', p_month_id
            USING ERRCODE = 'check_violation';
    END IF;

    -- 2. Serialize against concurrent cooperating schedule/rate mutations for this schedule_id
    --    and capture schedules, schedule_days, and form_2_rates from ONE unified statement snapshot.
    PERFORM pg_advisory_xact_lock(hashtext('snapshot_schedule_' || v_schedule_id::TEXT));

    WITH locked_schedule AS (
        SELECT id, code, is_active
        FROM schedules
        WHERE id = v_schedule_id
        FOR SHARE
    ),
    locked_days AS (
        SELECT weekday, menu_group
        FROM schedule_days
        WHERE schedule_id = v_schedule_id
          AND weekday BETWEEN 0 AND 6
          AND menu_group IN ('GROUP_1', 'GROUP_2', 'SUNDAY')
        FOR SHARE
    ),
    day_agg AS (
        SELECT
            COUNT(*) AS weekday_count,
            COUNT(DISTINCT weekday) AS distinct_weekdays,
            COALESCE(jsonb_object_agg(weekday::TEXT, menu_group), '{}'::JSONB) AS weekday_map
        FROM locked_days
    ),
    locked_rates AS (
        SELECT category, rate_status, menu_group, mother_rate, child_rate
        FROM form_2_rates
        WHERE schedule_id = v_schedule_id
          AND rate_status IN ('CURRENT', 'PREVIOUS')
          AND menu_group IN ('GROUP_1', 'GROUP_2')
          AND category IN ('VEGETABLE', 'POTATO', 'EGG', 'CHATU')
        FOR SHARE
    ),
    rate_agg AS (
        SELECT
            COUNT(*) FILTER (WHERE rate_status = 'CURRENT') AS current_count,
            COUNT(*) FILTER (WHERE rate_status = 'PREVIOUS') AS previous_count,
            MAX(mother_rate) FILTER (WHERE rate_status = 'CURRENT'  AND menu_group = 'GROUP_1' AND category = 'CHATU')     AS c_g1_chatu_m,
            MAX(child_rate)  FILTER (WHERE rate_status = 'CURRENT'  AND menu_group = 'GROUP_1' AND category = 'CHATU')     AS c_g1_chatu_c,
            MAX(mother_rate) FILTER (WHERE rate_status = 'CURRENT'  AND menu_group = 'GROUP_1' AND category = 'EGG')       AS c_g1_egg_m,
            MAX(child_rate)  FILTER (WHERE rate_status = 'CURRENT'  AND menu_group = 'GROUP_1' AND category = 'EGG')       AS c_g1_egg_c,
            MAX(mother_rate) FILTER (WHERE rate_status = 'CURRENT'  AND menu_group = 'GROUP_1' AND category = 'POTATO')    AS c_g1_potato_m,
            MAX(child_rate)  FILTER (WHERE rate_status = 'CURRENT'  AND menu_group = 'GROUP_1' AND category = 'POTATO')    AS c_g1_potato_c,
            MAX(mother_rate) FILTER (WHERE rate_status = 'CURRENT'  AND menu_group = 'GROUP_2' AND category = 'VEGETABLE') AS c_g2_veg_m,
            MAX(child_rate)  FILTER (WHERE rate_status = 'CURRENT'  AND menu_group = 'GROUP_2' AND category = 'VEGETABLE') AS c_g2_veg_c,
            MAX(mother_rate) FILTER (WHERE rate_status = 'CURRENT'  AND menu_group = 'GROUP_2' AND category = 'EGG')       AS c_g2_egg_m,
            MAX(child_rate)  FILTER (WHERE rate_status = 'CURRENT'  AND menu_group = 'GROUP_2' AND category = 'EGG')       AS c_g2_egg_c,
            MAX(mother_rate) FILTER (WHERE rate_status = 'CURRENT'  AND menu_group = 'GROUP_2' AND category = 'POTATO')    AS c_g2_potato_m,
            MAX(child_rate)  FILTER (WHERE rate_status = 'CURRENT'  AND menu_group = 'GROUP_2' AND category = 'POTATO')    AS c_g2_potato_c,
            MAX(mother_rate) FILTER (WHERE rate_status = 'PREVIOUS' AND menu_group = 'GROUP_1' AND category = 'CHATU')     AS p_g1_chatu_m,
            MAX(child_rate)  FILTER (WHERE rate_status = 'PREVIOUS' AND menu_group = 'GROUP_1' AND category = 'CHATU')     AS p_g1_chatu_c,
            MAX(mother_rate) FILTER (WHERE rate_status = 'PREVIOUS' AND menu_group = 'GROUP_1' AND category = 'EGG')       AS p_g1_egg_m,
            MAX(child_rate)  FILTER (WHERE rate_status = 'PREVIOUS' AND menu_group = 'GROUP_1' AND category = 'EGG')       AS p_g1_egg_c,
            MAX(mother_rate) FILTER (WHERE rate_status = 'PREVIOUS' AND menu_group = 'GROUP_1' AND category = 'POTATO')    AS p_g1_potato_m,
            MAX(child_rate)  FILTER (WHERE rate_status = 'PREVIOUS' AND menu_group = 'GROUP_1' AND category = 'POTATO')    AS p_g1_potato_c,
            MAX(mother_rate) FILTER (WHERE rate_status = 'PREVIOUS' AND menu_group = 'GROUP_2' AND category = 'VEGETABLE') AS p_g2_veg_m,
            MAX(child_rate)  FILTER (WHERE rate_status = 'PREVIOUS' AND menu_group = 'GROUP_2' AND category = 'VEGETABLE') AS p_g2_veg_c,
            MAX(mother_rate) FILTER (WHERE rate_status = 'PREVIOUS' AND menu_group = 'GROUP_2' AND category = 'EGG')       AS p_g2_egg_m,
            MAX(child_rate)  FILTER (WHERE rate_status = 'PREVIOUS' AND menu_group = 'GROUP_2' AND category = 'EGG')       AS p_g2_egg_c,
            MAX(mother_rate) FILTER (WHERE rate_status = 'PREVIOUS' AND menu_group = 'GROUP_2' AND category = 'POTATO')    AS p_g2_potato_m,
            MAX(child_rate)  FILTER (WHERE rate_status = 'PREVIOUS' AND menu_group = 'GROUP_2' AND category = 'POTATO')    AS p_g2_potato_c
        FROM locked_rates
    )
    SELECT
        ls.code,
        ls.is_active,
        COALESCE(da.weekday_count, 0),
        COALESCE(da.distinct_weekdays, 0),
        COALESCE(da.weekday_map, '{}'::JSONB),
        COALESCE(ra.current_count, 0),
        COALESCE(ra.previous_count, 0),
        ra.c_g1_chatu_m, ra.c_g1_chatu_c, ra.c_g1_egg_m, ra.c_g1_egg_c, ra.c_g1_potato_m, ra.c_g1_potato_c,
        ra.c_g2_veg_m, ra.c_g2_veg_c, ra.c_g2_egg_m, ra.c_g2_egg_c, ra.c_g2_potato_m, ra.c_g2_potato_c,
        ra.p_g1_chatu_m, ra.p_g1_chatu_c, ra.p_g1_egg_m, ra.p_g1_egg_c, ra.p_g1_potato_m, ra.p_g1_potato_c,
        ra.p_g2_veg_m, ra.p_g2_veg_c, ra.p_g2_egg_m, ra.p_g2_egg_c, ra.p_g2_potato_m, ra.p_g2_potato_c
    INTO
        v_schedule_code,
        v_schedule_active,
        v_weekday_count,
        v_distinct_weekdays,
        v_weekday_map,
        v_current_count,
        v_previous_count,
        v_c_g1_chatu_m, v_c_g1_chatu_c, v_c_g1_egg_m, v_c_g1_egg_c, v_c_g1_potato_m, v_c_g1_potato_c,
        v_c_g2_veg_m, v_c_g2_veg_c, v_c_g2_egg_m, v_c_g2_egg_c, v_c_g2_potato_m, v_c_g2_potato_c,
        v_p_g1_chatu_m, v_p_g1_chatu_c, v_p_g1_egg_m, v_p_g1_egg_c, v_p_g1_potato_m, v_p_g1_potato_c,
        v_p_g2_veg_m, v_p_g2_veg_c, v_p_g2_egg_m, v_p_g2_egg_c, v_p_g2_potato_m, v_p_g2_potato_c
    FROM day_agg da
    CROSS JOIN rate_agg ra
    LEFT JOIN locked_schedule ls ON TRUE;

    IF v_schedule_code IS NULL OR v_schedule_active IS DISTINCT FROM TRUE THEN
        RAISE EXCEPTION 'MISSING_SCHEDULE_DEPENDENCY: Schedule % is not found or inactive', v_schedule_id
            USING ERRCODE = 'check_violation';
    END IF;

    -- 3. Validate all 7 schedule_days rows captured in the unified snapshot
    IF v_weekday_count <> 7 OR v_distinct_weekdays <> 7 THEN
        RAISE EXCEPTION 'INCOMPLETE_SCHEDULE_DAYS: Schedule % must define all 7 unique weekdays (found %, distinct %)',
            v_schedule_id, v_weekday_count, v_distinct_weekdays
            USING ERRCODE = 'check_violation';
    END IF;

    -- 4. Validate all 12 CURRENT and 12 PREVIOUS Form 2 rate values captured in the unified snapshot

    IF v_current_count <> 6 OR v_previous_count <> 6 OR
       v_c_g1_chatu_m IS NULL OR v_c_g1_chatu_c IS NULL OR
       v_c_g1_egg_m IS NULL OR v_c_g1_egg_c IS NULL OR
       v_c_g1_potato_m IS NULL OR v_c_g1_potato_c IS NULL OR
       v_c_g2_veg_m IS NULL OR v_c_g2_veg_c IS NULL OR
       v_c_g2_egg_m IS NULL OR v_c_g2_egg_c IS NULL OR
       v_c_g2_potato_m IS NULL OR v_c_g2_potato_c IS NULL OR
       v_p_g1_chatu_m IS NULL OR v_p_g1_chatu_c IS NULL OR
       v_p_g1_egg_m IS NULL OR v_p_g1_egg_c IS NULL OR
       v_p_g1_potato_m IS NULL OR v_p_g1_potato_c IS NULL OR
       v_p_g2_veg_m IS NULL OR v_p_g2_veg_c IS NULL OR
       v_p_g2_egg_m IS NULL OR v_p_g2_egg_c IS NULL OR
       v_p_g2_potato_m IS NULL OR v_p_g2_potato_c IS NULL THEN
        RAISE EXCEPTION 'INCOMPLETE_RATE_SNAPSHOT: Schedule % lacks required Form 2 rates for snapshot capture (current_rows=%, previous_rows=%)',
            v_schedule_id, v_current_count, v_previous_count
            USING ERRCODE = 'check_violation';
    END IF;

    v_current_rates := jsonb_build_object(
        'g1_chatu_mother', v_c_g1_chatu_m,
        'g1_chatu_child', v_c_g1_chatu_c,
        'g1_egg_mother', v_c_g1_egg_m,
        'g1_egg_child', v_c_g1_egg_c,
        'g1_potato_mother', v_c_g1_potato_m,
        'g1_potato_child', v_c_g1_potato_c,
        'g2_vegetable_mother', v_c_g2_veg_m,
        'g2_vegetable_child', v_c_g2_veg_c,
        'g2_egg_mother', v_c_g2_egg_m,
        'g2_egg_child', v_c_g2_egg_c,
        'g2_potato_mother', v_c_g2_potato_m,
        'g2_potato_child', v_c_g2_potato_c
    );

    v_previous_rates := jsonb_build_object(
        'g1_chatu_mother', v_p_g1_chatu_m,
        'g1_chatu_child', v_p_g1_chatu_c,
        'g1_egg_mother', v_p_g1_egg_m,
        'g1_egg_child', v_p_g1_egg_c,
        'g1_potato_mother', v_p_g1_potato_m,
        'g1_potato_child', v_p_g1_potato_c,
        'g2_vegetable_mother', v_p_g2_veg_m,
        'g2_vegetable_child', v_p_g2_veg_c,
        'g2_egg_mother', v_p_g2_egg_m,
        'g2_egg_child', v_p_g2_egg_c,
        'g2_potato_mother', v_p_g2_potato_m,
        'g2_potato_child', v_p_g2_potato_c
    );

    v_captured_at := to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');

    v_snapshot := v_current_rates || jsonb_build_object(
        'snapshot_version', 2,
        'captured_at', v_captured_at,
        'schedule', jsonb_build_object(
            'schedule_id', v_schedule_id,
            'schedule_code', v_schedule_code,
            'weekday_map', v_weekday_map
        ),
        'rates_by_status', jsonb_build_object(
            'CURRENT', v_current_rates,
            'PREVIOUS', v_previous_rates
        ),
        'form_1_norms', jsonb_build_object(
            'rice_mother', 0.11,
            'rice_child', 0.05,
            'dal_group2_person', 0.03,
            'oil_person_ml', 2,
            'salt_person', 0.002
        )
    );

    IF NOT fn_validate_rate_snapshot(v_snapshot) OR NOT fn_validate_rate_snapshot(v_previous_rates) THEN
        RAISE EXCEPTION 'INVALID_RATE_SNAPSHOT: Month % failed snapshot validation', p_month_id
            USING ERRCODE = 'check_violation';
    END IF;

    -- 5. Atomically store snapshot and transition DRAFT -> SUBMITTED
    UPDATE months
    SET rate_snapshot = v_snapshot,
        status = 'SUBMITTED'
    WHERE id = p_month_id;

    -- 6. Record audit log atomically
    INSERT INTO audit_logs (
        owner_user_id, actor_user_id, actor_identity_source,
        action, entity_type, entity_id, details
    ) VALUES (
        v_owner_id, p_actor_id, 'APPLICATION_ATTESTED',
        'MONTH_SUBMITTED', 'months', p_month_id,
        jsonb_build_object(
            'month_id', p_month_id,
            'submitted_at', NOW(),
            'snapshot_version', 2,
            'schedule_id', v_schedule_id
        )
    );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'billing_func_owner') THEN
        ALTER FUNCTION fn_submit_month(INTEGER, INTEGER) OWNER TO billing_func_owner;
    END IF;
    REVOKE EXECUTE ON FUNCTION fn_submit_month(INTEGER, INTEGER) FROM PUBLIC;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
        GRANT EXECUTE ON FUNCTION fn_submit_month(INTEGER, INTEGER) TO app_user;
    END IF;
END $$;
