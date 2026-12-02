-- Migration 019: Transactional Evidence Activation & Snapshot v3 Traceability
-- 1. Makes schedule_evidence_bindings.superseded_by_binding_id FK DEFERRABLE INITIALLY DEFERRED
--    so superseding an ACTIVE binding and inserting its replacement ACTIVE binding can occur
--    atomically in one transaction without violating uq_schedule_evidence_active_binding.
-- 2. Enforces at the PostgreSQL trigger layer that any documentary_evidence linked to
--    form_1_norm_sets, schedule_evidence_bindings, or VERIFIED_EVIDENCE form_2_rate_batches
--    must be in VERIFIED status and scope-compatible.
-- 3. Updates fn_submit_month() to capture active Form 1 norms and governance provenance
--    from schedule_active_governance under snapshot_schedule_<id> lock, emitting
--    snapshot_version = 3 when active governance pointers exist while preserving
--    snapshot_version = 2 when no active governance pointers are set.
--
-- Note: Executed inside migrate.js's outer transaction wrapper; do NOT use
-- top-level BEGIN/COMMIT/ROLLBACK/SAVEPOINT statements here.

-- 1. Make self-referential supersession FK deferrable for atomic binding supersession
ALTER TABLE public.schedule_evidence_bindings
    DROP CONSTRAINT IF EXISTS schedule_evidence_bindings_superseded_by_binding_id_fkey;

ALTER TABLE public.schedule_evidence_bindings
    ADD CONSTRAINT schedule_evidence_bindings_superseded_by_binding_id_fkey
    FOREIGN KEY (superseded_by_binding_id)
    REFERENCES public.schedule_evidence_bindings(id)
    DEFERRABLE INITIALLY DEFERRED;

-- 2. Trigger enforcing VERIFIED status and scope compatibility on evidence-linked tables
CREATE OR REPLACE FUNCTION public.fn_enforce_verified_evidence_linkage()
RETURNS TRIGGER AS $$
DECLARE
    v_status VARCHAR(20);
    v_scope VARCHAR(20);
    v_target_scope VARCHAR(20);
BEGIN
    IF NEW.evidence_id IS NULL THEN
        RETURN NEW;
    END IF;

    SELECT evidence_status, scope
    INTO v_status, v_scope
    FROM public.documentary_evidence
    WHERE id = NEW.evidence_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'EVIDENCE_NOT_FOUND: Documentary evidence ID % does not exist.', NEW.evidence_id;
    END IF;

    IF v_status IS DISTINCT FROM 'VERIFIED' THEN
        RAISE EXCEPTION 'UNVERIFIED_EVIDENCE: Documentary evidence ID % has status %; must be VERIFIED.',
            NEW.evidence_id, v_status;
    END IF;

    IF TG_TABLE_NAME = 'form_1_norm_sets' THEN
        v_target_scope := 'FORM_1_NORMS';
    ELSIF TG_TABLE_NAME = 'form_2_rate_batches' THEN
        v_target_scope := 'FORM_2_RATES';
    ELSIF TG_TABLE_NAME = 'schedule_evidence_bindings' THEN
        v_target_scope := NEW.scope_type;
    ELSE
        RETURN NEW;
    END IF;

    IF v_scope <> 'COMBINED' AND v_scope <> v_target_scope THEN
        RAISE EXCEPTION 'EVIDENCE_SCOPE_MISMATCH: Evidence ID % scope % cannot authorize %.',
            NEW.evidence_id, v_scope, v_target_scope;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

DROP TRIGGER IF EXISTS trg_form1_norm_sets_verified_evidence ON public.form_1_norm_sets;
CREATE TRIGGER trg_form1_norm_sets_verified_evidence
    BEFORE INSERT OR UPDATE OF evidence_id ON public.form_1_norm_sets
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_enforce_verified_evidence_linkage();

DROP TRIGGER IF EXISTS trg_schedule_bindings_verified_evidence ON public.schedule_evidence_bindings;
CREATE TRIGGER trg_schedule_bindings_verified_evidence
    BEFORE INSERT OR UPDATE OF evidence_id, scope_type ON public.schedule_evidence_bindings
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_enforce_verified_evidence_linkage();

DROP TRIGGER IF EXISTS trg_form2_batches_verified_evidence ON public.form_2_rate_batches;
CREATE TRIGGER trg_form2_batches_verified_evidence
    BEFORE INSERT OR UPDATE OF evidence_id, provenance_classification ON public.form_2_rate_batches
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_enforce_verified_evidence_linkage();

-- 3. Update fn_submit_month() to capture active Form 1 norms and snapshot v3 provenance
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

    -- Active governance & Form 1 norm set variables
    v_active_f1_id BIGINT;
    v_active_f2_id BIGINT;
    v_f1_evidence_id BIGINT;
    v_f1_effective_date DATE;
    v_f1_rice_mother NUMERIC(10,3) := 0.110;
    v_f1_rice_child NUMERIC(10,3) := 0.050;
    v_f1_dal_group2 NUMERIC(10,3) := 0.030;
    v_f1_oil_ml NUMERIC(10,2) := 2.00;
    v_f1_salt NUMERIC(10,3) := 0.002;
    v_f2_evidence_id BIGINT;
    v_f2_effective_date DATE;
    v_f2_classification VARCHAR(30);
    v_snapshot_version INTEGER := 2;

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

    -- 2. Serialize against concurrent cooperating schedule/rate/governance mutations for this schedule_id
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

    -- 5. Lock and read active governance pointers (if configured for this schedule)
    SELECT sag.active_form1_norm_set_id, sag.active_form2_batch_id
    INTO v_active_f1_id, v_active_f2_id
    FROM public.schedule_active_governance sag
    WHERE sag.schedule_id = v_schedule_id
    FOR SHARE;

    IF v_active_f1_id IS NOT NULL THEN
        SELECT
            ns.evidence_id,
            ns.rice_mother,
            ns.rice_child,
            ns.dal_group2_person,
            ns.oil_person_ml,
            ns.salt_person,
            ev.effective_date
        INTO
            v_f1_evidence_id,
            v_f1_rice_mother,
            v_f1_rice_child,
            v_f1_dal_group2,
            v_f1_oil_ml,
            v_f1_salt,
            v_f1_effective_date
        FROM public.form_1_norm_sets ns
        JOIN public.documentary_evidence ev ON ev.id = ns.evidence_id
        WHERE ns.id = v_active_f1_id
          AND ns.schedule_id = v_schedule_id
        FOR SHARE OF ns, ev;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'ACTIVE_FORM1_NORM_SET_MISSING: Active Form 1 norm set % not found for schedule %',
                v_active_f1_id, v_schedule_id
                USING ERRCODE = 'check_violation';
        END IF;
    END IF;

    IF v_active_f2_id IS NOT NULL THEN
        SELECT
            fb.evidence_id,
            COALESCE(ev.effective_date, fb.effective_date),
            fb.provenance_classification
        INTO
            v_f2_evidence_id,
            v_f2_effective_date,
            v_f2_classification
        FROM public.form_2_rate_batches fb
        LEFT JOIN public.documentary_evidence ev ON ev.id = fb.evidence_id
        WHERE fb.id = v_active_f2_id
          AND fb.schedule_id = v_schedule_id
        FOR SHARE OF fb;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'ACTIVE_FORM2_BATCH_MISSING: Active Form 2 batch % not found for schedule %',
                v_active_f2_id, v_schedule_id
                USING ERRCODE = 'check_violation';
        END IF;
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

    -- 6. Atomically store snapshot and transition DRAFT -> SUBMITTED
    UPDATE months
    SET rate_snapshot = v_snapshot,
        status = 'SUBMITTED'
    WHERE id = p_month_id;

    -- 7. Record audit log atomically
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
