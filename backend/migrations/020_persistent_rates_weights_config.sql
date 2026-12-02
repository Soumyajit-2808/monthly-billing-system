-- Migration 020: Persistent Rates & Weights Configuration (8G-14)
-- Adds persistent active defaults (app_rate_configurations) and append-only
-- configuration change history (app_rate_config_history) for Form 1 weights
-- and Form 2 rates, with optimistic concurrency control (version) and atomic
-- SECURITY DEFINER persistence via fn_save_app_rate_config().
--
-- Note: Executed inside migrate.js's outer transaction wrapper; do NOT use
-- top-level BEGIN/COMMIT/ROLLBACK/SAVEPOINT statements here.

-- 1. Active Rates & Weights Configuration Table
CREATE TABLE IF NOT EXISTS public.app_rate_configurations (
    schedule_id INTEGER PRIMARY KEY REFERENCES public.schedules(id),
    version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    rice_mother NUMERIC(10,3) NOT NULL CHECK (rice_mother >= 0),
    rice_child NUMERIC(10,3) NOT NULL CHECK (rice_child >= 0),
    dal_group2_person NUMERIC(10,3) NOT NULL CHECK (dal_group2_person >= 0),
    oil_person_ml NUMERIC(10,2) NOT NULL CHECK (oil_person_ml >= 0),
    salt_person NUMERIC(10,3) NOT NULL CHECK (salt_person >= 0),
    form2_rates JSONB NOT NULL,
    updated_by_user_id INTEGER REFERENCES public.users(id),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 2. Append-Only Configuration History Table
CREATE TABLE IF NOT EXISTS public.app_rate_config_history (
    id BIGSERIAL PRIMARY KEY,
    schedule_id INTEGER NOT NULL REFERENCES public.schedules(id),
    version INTEGER NOT NULL,
    actor_user_id INTEGER REFERENCES public.users(id),
    previous_config JSONB,
    new_config JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_app_rate_config_history_sched_ver
    ON public.app_rate_config_history (schedule_id, version DESC, id DESC);

-- 3. Seed Initial Defaults for ICDS_WB_CENTRE_236_STD (Fresh & Upgrade Safe)
DO $$
DECLARE
    v_sched_id INTEGER;
    v_existing_current_count INTEGER := 0;
    v_existing_previous_count INTEGER := 0;
    v_f1_rm NUMERIC(10,3) := 0.110;
    v_f1_rc NUMERIC(10,3) := 0.050;
    v_f1_dal NUMERIC(10,3) := 0.030;
    v_f1_oil NUMERIC(10,2) := 2.00;
    v_f1_salt NUMERIC(10,3) := 0.002;
    v_form2_json JSONB;
    v_active_f1_id BIGINT;
BEGIN
    SELECT id INTO v_sched_id
    FROM public.schedules
    WHERE code = 'ICDS_WB_CENTRE_236_STD'
    LIMIT 1;

    IF v_sched_id IS NOT NULL THEN
        SELECT COUNT(*) INTO v_existing_current_count
        FROM public.form_2_rates
        WHERE schedule_id = v_sched_id
          AND rate_status = 'CURRENT';

        SELECT COUNT(*) INTO v_existing_previous_count
        FROM public.form_2_rates
        WHERE schedule_id = v_sched_id
          AND rate_status = 'PREVIOUS';

        -- Fresh installation: seed the 6 official CURRENT and 6 PREVIOUS slots
        IF v_existing_current_count = 0 THEN
            INSERT INTO public.form_2_rates (category, rate_status, schedule_id, menu_group, mother_rate, child_rate)
            VALUES
                ('CHATU',     'CURRENT', v_sched_id, 'GROUP_1', 0.00, 1.67),
                ('EGG',       'CURRENT', v_sched_id, 'GROUP_1', 8.50, 8.50),
                ('POTATO',    'CURRENT', v_sched_id, 'GROUP_1', 0.84, 0.00),
                ('VEGETABLE', 'CURRENT', v_sched_id, 'GROUP_2', 0.23, 0.41),
                ('EGG',       'CURRENT', v_sched_id, 'GROUP_2', 8.50, 4.25),
                ('POTATO',    'CURRENT', v_sched_id, 'GROUP_2', 1.40, 1.68)
            ON CONFLICT (category, rate_status, schedule_id, menu_group) DO NOTHING;
        END IF;

        IF v_existing_previous_count = 0 THEN
            INSERT INTO public.form_2_rates (category, rate_status, schedule_id, menu_group, mother_rate, child_rate)
            VALUES
                ('CHATU',     'PREVIOUS', v_sched_id, 'GROUP_1', 0.00, 1.67),
                ('EGG',       'PREVIOUS', v_sched_id, 'GROUP_1', 8.50, 8.50),
                ('POTATO',    'PREVIOUS', v_sched_id, 'GROUP_1', 0.84, 0.00),
                ('VEGETABLE', 'PREVIOUS', v_sched_id, 'GROUP_2', 0.23, 0.41),
                ('EGG',       'PREVIOUS', v_sched_id, 'GROUP_2', 8.50, 4.25),
                ('POTATO',    'PREVIOUS', v_sched_id, 'GROUP_2', 1.40, 1.68)
            ON CONFLICT (category, rate_status, schedule_id, menu_group) DO NOTHING;
        END IF;

        -- Preserve existing active Form 1 norm set if already activated
        SELECT active_form1_norm_set_id INTO v_active_f1_id
        FROM public.schedule_active_governance
        WHERE schedule_id = v_sched_id;

        IF v_active_f1_id IS NOT NULL THEN
            SELECT rice_mother, rice_child, dal_group2_person, oil_person_ml, salt_person
            INTO v_f1_rm, v_f1_rc, v_f1_dal, v_f1_oil, v_f1_salt
            FROM public.form_1_norm_sets
            WHERE id = v_active_f1_id
              AND schedule_id = v_sched_id;
        END IF;

        -- Build form2_rates JSONB from live CURRENT form_2_rates rows
        SELECT COALESCE(
            jsonb_agg(
                jsonb_build_object(
                    'menu_group', menu_group,
                    'category', category,
                    'mother_rate', mother_rate,
                    'child_rate', child_rate
                )
                ORDER BY menu_group, category
            ),
            '[]'::jsonb
        )
        INTO v_form2_json
        FROM public.form_2_rates
        WHERE schedule_id = v_sched_id
          AND rate_status = 'CURRENT';

        INSERT INTO public.app_rate_configurations (
            schedule_id, version, rice_mother, rice_child, dal_group2_person,
            oil_person_ml, salt_person, form2_rates, updated_by_user_id
        ) VALUES (
            v_sched_id, 1, v_f1_rm, v_f1_rc, v_f1_dal, v_f1_oil, v_f1_salt, v_form2_json, NULL
        )
        ON CONFLICT (schedule_id) DO NOTHING;

        IF NOT EXISTS (
            SELECT 1 FROM public.app_rate_config_history WHERE schedule_id = v_sched_id
        ) THEN
            INSERT INTO public.app_rate_config_history (
                schedule_id, version, actor_user_id, previous_config, new_config
            ) VALUES (
                v_sched_id,
                1,
                NULL,
                NULL,
                jsonb_build_object(
                    'form1', jsonb_build_object(
                        'rice_mother', v_f1_rm,
                        'rice_child', v_f1_rc,
                        'dal_group2_person', v_f1_dal,
                        'oil_person_ml', v_f1_oil,
                        'salt_person', v_f1_salt
                    ),
                    'form2', v_form2_json
                )
            );
        END IF;
    END IF;
END $$;

-- 4. Atomic SECURITY DEFINER Function to Save Rates & Weights
CREATE OR REPLACE FUNCTION public.fn_save_app_rate_config(
    p_schedule_id INTEGER,
    p_expected_version INTEGER,
    p_actor_user_id INTEGER,
    p_rice_mother NUMERIC(10,3),
    p_rice_child NUMERIC(10,3),
    p_dal_group2_person NUMERIC(10,3),
    p_oil_person_ml NUMERIC(10,2),
    p_salt_person NUMERIC(10,3),
    p_form2_rates JSONB
) RETURNS TABLE(new_version INTEGER, updated_at TIMESTAMPTZ) AS $$
DECLARE
    v_existing RECORD;
    v_actor_active BOOLEAN := FALSE;
    v_prev_config JSONB;
    v_new_config JSONB;
    v_next_version INTEGER;
    v_updated_at TIMESTAMPTZ;
    v_slot JSONB;
    v_group VARCHAR(20);
    v_cat VARCHAR(50);
    v_slot_key TEXT;
    v_seen_slots TEXT[];
    v_m_raw NUMERIC;
    v_c_raw NUMERIC;
    v_m_rate NUMERIC(10,2);
    v_c_rate NUMERIC(10,2);
BEGIN
    SELECT EXISTS (
        SELECT 1
        FROM public.users
        WHERE id = p_actor_user_id
          AND is_active = TRUE
    ) INTO v_actor_active;

    IF NOT v_actor_active THEN
        RAISE EXCEPTION 'INACTIVE_OR_MISSING_ACTOR: Actor user % is missing or inactive', p_actor_user_id;
    END IF;

    IF p_rice_mother IS NULL OR p_rice_mother < 0
       OR p_rice_child IS NULL OR p_rice_child < 0
       OR p_dal_group2_person IS NULL OR p_dal_group2_person < 0
       OR p_oil_person_ml IS NULL OR p_oil_person_ml < 0
       OR p_salt_person IS NULL OR p_salt_person < 0 THEN
        RAISE EXCEPTION 'INVALID_RATE_CONFIG: Form 1 weights must be non-null non-negative numbers';
    END IF;

    IF p_form2_rates IS NULL
       OR jsonb_typeof(p_form2_rates) IS DISTINCT FROM 'array'
       OR jsonb_array_length(p_form2_rates) <> 6 THEN
        RAISE EXCEPTION 'INVALID_RATE_CONFIG: p_form2_rates must be a JSON array of exactly 6 slots';
    END IF;

    v_seen_slots := ARRAY[]::TEXT[];
    FOR v_slot IN SELECT * FROM jsonb_array_elements(p_form2_rates)
    LOOP
        IF jsonb_typeof(v_slot) IS DISTINCT FROM 'object' THEN
            RAISE EXCEPTION 'INVALID_RATE_CONFIG: Each Form 2 slot must be a JSON object';
        END IF;

        v_group := NULLIF(BTRIM(v_slot->>'menu_group'), '');
        v_cat := NULLIF(BTRIM(v_slot->>'category'), '');
        v_slot_key := COALESCE(v_group, '') || '|' || COALESCE(v_cat, '');

        IF v_slot_key NOT IN (
            'GROUP_1|CHATU',
            'GROUP_1|EGG',
            'GROUP_1|POTATO',
            'GROUP_2|VEGETABLE',
            'GROUP_2|EGG',
            'GROUP_2|POTATO'
        ) THEN
            RAISE EXCEPTION 'INVALID_RATE_CONFIG: Unsupported Form 2 slot %', v_slot_key;
        END IF;

        IF v_slot_key = ANY(v_seen_slots) THEN
            RAISE EXCEPTION 'INVALID_RATE_CONFIG: Duplicate Form 2 slot %', v_slot_key;
        END IF;
        v_seen_slots := array_append(v_seen_slots, v_slot_key);

        IF jsonb_typeof(v_slot->'mother_rate') IS DISTINCT FROM 'number'
           OR jsonb_typeof(v_slot->'child_rate') IS DISTINCT FROM 'number' THEN
            RAISE EXCEPTION 'INVALID_RATE_CONFIG: Numeric mother_rate and child_rate are required for %', v_slot_key;
        END IF;

        v_m_raw := (v_slot->>'mother_rate')::NUMERIC;
        v_c_raw := (v_slot->>'child_rate')::NUMERIC;
        IF v_m_raw < 0 OR v_m_raw > 99999999.99 OR v_m_raw <> ROUND(v_m_raw, 2)
           OR v_c_raw < 0 OR v_c_raw > 99999999.99 OR v_c_raw <> ROUND(v_c_raw, 2) THEN
            RAISE EXCEPTION 'INVALID_RATE_CONFIG: Invalid monetary rate precision or range for %', v_slot_key;
        END IF;
    END LOOP;

    IF array_length(v_seen_slots, 1) IS DISTINCT FROM 6 THEN
        RAISE EXCEPTION 'INVALID_RATE_CONFIG: All 6 required Form 2 slots must be present';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('snapshot_schedule_' || p_schedule_id::TEXT));

    SELECT * INTO v_existing
    FROM public.app_rate_configurations
    WHERE schedule_id = p_schedule_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'CONFIG_NOT_FOUND: Rate configuration for schedule % does not exist', p_schedule_id;
    END IF;

    IF v_existing.version IS DISTINCT FROM p_expected_version THEN
        RAISE EXCEPTION 'STALE_CONFIG_VERSION: Expected version %, but active configuration is version %',
            p_expected_version, v_existing.version
            USING ERRCODE = '40001';
    END IF;

    v_prev_config := jsonb_build_object(
        'version', v_existing.version,
        'form1', jsonb_build_object(
            'rice_mother', v_existing.rice_mother,
            'rice_child', v_existing.rice_child,
            'dal_group2_person', v_existing.dal_group2_person,
            'oil_person_ml', v_existing.oil_person_ml,
            'salt_person', v_existing.salt_person
        ),
        'form2', v_existing.form2_rates
    );

    v_next_version := v_existing.version + 1;

    UPDATE public.app_rate_configurations
    SET version = v_next_version,
        rice_mother = p_rice_mother,
        rice_child = p_rice_child,
        dal_group2_person = p_dal_group2_person,
        oil_person_ml = p_oil_person_ml,
        salt_person = p_salt_person,
        form2_rates = p_form2_rates,
        updated_by_user_id = p_actor_user_id,
        updated_at = CURRENT_TIMESTAMP
    WHERE schedule_id = p_schedule_id
    RETURNING app_rate_configurations.updated_at INTO v_updated_at;

    -- Sync the 6 active CURRENT rows in form_2_rates atomically
    FOR v_slot IN SELECT * FROM jsonb_array_elements(p_form2_rates)
    LOOP
        v_group := v_slot->>'menu_group';
        v_cat := v_slot->>'category';
        v_m_rate := (v_slot->>'mother_rate')::NUMERIC(10,2);
        v_c_rate := (v_slot->>'child_rate')::NUMERIC(10,2);

        INSERT INTO public.form_2_rates (category, rate_status, schedule_id, menu_group, mother_rate, child_rate)
        VALUES (v_cat, 'CURRENT', p_schedule_id, v_group, v_m_rate, v_c_rate)
        ON CONFLICT (category, rate_status, schedule_id, menu_group) DO UPDATE
        SET mother_rate = EXCLUDED.mother_rate,
            child_rate = EXCLUDED.child_rate;
    END LOOP;

    v_new_config := jsonb_build_object(
        'version', v_next_version,
        'form1', jsonb_build_object(
            'rice_mother', p_rice_mother,
            'rice_child', p_rice_child,
            'dal_group2_person', p_dal_group2_person,
            'oil_person_ml', p_oil_person_ml,
            'salt_person', p_salt_person
        ),
        'form2', p_form2_rates
    );

    INSERT INTO public.app_rate_config_history (
        schedule_id, version, actor_user_id, previous_config, new_config
    ) VALUES (
        p_schedule_id, v_next_version, p_actor_user_id, v_prev_config, v_new_config
    );

    INSERT INTO public.audit_logs (
        owner_user_id, actor_user_id, actor_identity_source,
        action, entity_type, entity_id, details
    ) VALUES (
        p_actor_user_id, p_actor_user_id, 'APPLICATION_ATTESTED',
        'RATES_WEIGHTS_UPDATED', 'app_rate_configurations', p_schedule_id,
        jsonb_build_object(
            'schedule_id', p_schedule_id,
            'previous_version', v_existing.version,
            'new_version', v_next_version
        )
    );

    RETURN QUERY SELECT v_next_version, v_updated_at;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp;

-- 5. Update fn_submit_month() so submitted snapshots also capture app_rate_configurations Form 1 norms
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

    v_active_f1_id BIGINT;
    v_active_f2_id BIGINT;
    v_f1_evidence_id BIGINT;
    v_f1_effective_date DATE;
    v_arc RECORD;
    v_f1_rice_mother NUMERIC(10,3) := 0.110;
    v_f1_rice_child NUMERIC(10,3) := 0.050;
    v_f1_dal_group2 NUMERIC(10,3) := 0.030;
    v_f1_oil_ml NUMERIC(10,2) := 2.00;
    v_f1_salt NUMERIC(10,3) := 0.002;
    v_f2_evidence_id BIGINT;
    v_f2_effective_date DATE;
    v_f2_classification VARCHAR(30);
    v_snapshot_version INTEGER := 2;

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

    IF v_weekday_count <> 7 OR v_distinct_weekdays <> 7 THEN
        RAISE EXCEPTION 'INCOMPLETE_SCHEDULE_DAYS: Schedule % must define all 7 unique weekdays (found %, distinct %)',
            v_schedule_id, v_weekday_count, v_distinct_weekdays
            USING ERRCODE = 'check_violation';
    END IF;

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

    -- Read active persistent Rates & Weights configuration if present
    SELECT rice_mother, rice_child, dal_group2_person, oil_person_ml, salt_person
    INTO v_arc
    FROM public.app_rate_configurations
    WHERE schedule_id = v_schedule_id
    FOR SHARE;

    IF FOUND THEN
        v_f1_rice_mother := v_arc.rice_mother;
        v_f1_rice_child := v_arc.rice_child;
        v_f1_dal_group2 := v_arc.dal_group2_person;
        v_f1_oil_ml := v_arc.oil_person_ml;
        v_f1_salt := v_arc.salt_person;
    END IF;

    SELECT sag.active_form1_norm_set_id, sag.active_form2_batch_id
    INTO v_active_f1_id, v_active_f2_id
    FROM public.schedule_active_governance sag
    WHERE sag.schedule_id = v_schedule_id
    FOR SHARE;

    IF v_active_f1_id IS NOT NULL THEN
        SELECT ns.evidence_id, ev.effective_date
        INTO v_f1_evidence_id, v_f1_effective_date
        FROM public.form_1_norm_sets ns
        JOIN public.documentary_evidence ev ON ev.id = ns.evidence_id
        WHERE ns.id = v_active_f1_id
          AND ns.schedule_id = v_schedule_id
        FOR SHARE OF ns, ev;
    END IF;

    IF v_active_f2_id IS NOT NULL THEN
        SELECT fb.evidence_id, COALESCE(ev.effective_date, fb.effective_date), fb.provenance_classification
        INTO v_f2_evidence_id, v_f2_effective_date, v_f2_classification
        FROM public.form_2_rate_batches fb
        LEFT JOIN public.documentary_evidence ev ON ev.id = fb.evidence_id
        WHERE fb.id = v_active_f2_id
          AND fb.schedule_id = v_schedule_id
        FOR SHARE OF fb;
    END IF;

    IF v_active_f1_id IS NOT NULL OR v_active_f2_id IS NOT NULL THEN
        v_snapshot_version := 3;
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
        'snapshot_version', v_snapshot_version,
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
            'rice_mother', v_f1_rice_mother,
            'rice_child', v_f1_rice_child,
            'dal_group2_person', v_f1_dal_group2,
            'oil_person_ml', v_f1_oil_ml,
            'salt_person', v_f1_salt
        )
    );

    IF v_snapshot_version = 3 THEN
        v_snapshot := v_snapshot || jsonb_build_object(
            'governance_provenance', jsonb_build_object(
                'active_form1_norm_set_id', v_active_f1_id,
                'form1_evidence_id', v_f1_evidence_id,
                'form1_effective_date', CASE WHEN v_f1_effective_date IS NOT NULL THEN to_char(v_f1_effective_date, 'YYYY-MM-DD') ELSE NULL END,
                'active_form2_batch_id', v_active_f2_id,
                'form2_evidence_id', v_f2_evidence_id,
                'form2_effective_date', CASE WHEN v_f2_effective_date IS NOT NULL THEN to_char(v_f2_effective_date, 'YYYY-MM-DD') ELSE NULL END,
                'form2_provenance_classification', v_f2_classification
            )
        );
    END IF;

    IF NOT fn_validate_rate_snapshot(v_snapshot) OR NOT fn_validate_rate_snapshot(v_previous_rates) THEN
        RAISE EXCEPTION 'INVALID_RATE_SNAPSHOT: Month % failed snapshot validation', p_month_id
            USING ERRCODE = 'check_violation';
    END IF;

    UPDATE months
    SET rate_snapshot = v_snapshot,
        status = 'SUBMITTED'
    WHERE id = p_month_id;

    INSERT INTO audit_logs (
        owner_user_id, actor_user_id, actor_identity_source,
        action, entity_type, entity_id, details
    ) VALUES (
        v_owner_id, p_actor_id, 'APPLICATION_ATTESTED',
        'MONTH_SUBMITTED', 'months', p_month_id,
        jsonb_build_object(
            'month_id', p_month_id,
            'submitted_at', NOW(),
            'snapshot_version', v_snapshot_version,
            'schedule_id', v_schedule_id
        )
    );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp;

-- 6. Option A Least-Privilege Grants
REVOKE ALL ON public.app_rate_configurations FROM PUBLIC;
REVOKE ALL ON public.app_rate_config_history FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.fn_save_app_rate_config(INTEGER, INTEGER, INTEGER, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, JSONB) FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT ON public.app_rate_configurations TO app_user;
        REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.app_rate_configurations FROM app_user;
        GRANT SELECT ON public.app_rate_config_history TO app_user;
        REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.app_rate_config_history FROM app_user;
        REVOKE ALL ON SEQUENCE public.app_rate_config_history_id_seq FROM app_user;

        GRANT EXECUTE ON FUNCTION public.fn_save_app_rate_config(INTEGER, INTEGER, INTEGER, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, JSONB) TO app_user;
    END IF;

    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'billing_func_owner') THEN
        ALTER FUNCTION public.fn_save_app_rate_config(INTEGER, INTEGER, INTEGER, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, JSONB) OWNER TO billing_func_owner;
        ALTER FUNCTION fn_submit_month(INTEGER, INTEGER) OWNER TO billing_func_owner;
        GRANT SELECT, INSERT, UPDATE ON public.app_rate_configurations TO billing_func_owner;
        GRANT SELECT, INSERT ON public.app_rate_config_history TO billing_func_owner;
        GRANT USAGE ON SEQUENCE public.app_rate_config_history_id_seq TO billing_func_owner;
        GRANT SELECT, INSERT, UPDATE ON public.form_2_rates TO billing_func_owner;
        GRANT SELECT, INSERT ON public.audit_logs TO billing_func_owner;
    END IF;
END $$;
