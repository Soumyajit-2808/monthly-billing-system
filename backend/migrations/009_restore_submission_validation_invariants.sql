-- ============================================================================
-- Migration: 009_restore_submission_validation_invariants.sql
-- Description: Restores full 15-point submission validation invariants,
--              including calendar coverage (generate_series), non-working-day
--              attendance rules, commodity issue checks, and unifies them with
--              authoritative schedule dependency and 8D confirmation-fingerprint
--              freshness verification.
-- Author: Senior PostgreSQL Architect, Database Security Engineer, Backend Architect
-- Mode: Idempotent, Transactional DDL for ICDS West Bengal Centre 236
-- ============================================================================

CREATE OR REPLACE FUNCTION fn_validate_month_for_submission(
    p_month_id INTEGER
)
RETURNS VOID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    v_month RECORD;
    v_start_date DATE;
    v_end_date DATE;
    v_missing_dates DATE[];
    v_total_days INTEGER;
    v_distinct_days INTEGER;
    v_invalid_count INTEGER;
    v_rec RECORD;
    v_mothers INTEGER;
    v_children INTEGER;
    v_total_attendance INTEGER;
    v_dow INTEGER;
    v_computed_hash VARCHAR(64);
    v_day_group VARCHAR(20);
    v_rice NUMERIC(10,3);
    v_dal NUMERIC(10,3);
    v_oil NUMERIC(10,3);
    v_salt NUMERIC(10,3);
    v_rec_date DATE;
BEGIN
    -- 1. Fetch and Lock Month Row
    SELECT * INTO v_month FROM months WHERE id = p_month_id FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'MONTH_NOT_FOUND: Month ID % does not exist', p_month_id
            USING ERRCODE = 'P0002';
    END IF;

    -- 2. Validate Status is DRAFT
    IF v_month.status <> 'DRAFT' THEN
        RAISE EXCEPTION 'INVALID_STATUS_FOR_SUBMISSION: Month % has status %; must be DRAFT', p_month_id, v_month.status
            USING ERRCODE = '25001';
    END IF;

    -- 3. Soft-Deletion Check
    IF v_month.deleted_at IS NOT NULL THEN
        RAISE EXCEPTION 'CANNOT_SUBMIT_DELETED_MONTH: Month % is soft-deleted', p_month_id
            USING ERRCODE = 'check_violation';
    END IF;

    -- 4. Authoritative Schedule Dependency Check
    IF v_month.schedule_id IS NULL THEN
        RAISE EXCEPTION 'MISSING_SCHEDULE_DEPENDENCY: Month % has no schedule_id assigned', p_month_id
            USING ERRCODE = 'check_violation';
    END IF;

    PERFORM 1 FROM schedules WHERE id = v_month.schedule_id AND is_active = true;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'MISSING_SCHEDULE_DEPENDENCY: Schedule % is not found or inactive', v_month.schedule_id
            USING ERRCODE = 'check_violation';
    END IF;

    -- 5. Opening Stock Completion & Non-Negativity
    IF v_month.opening_rice IS NULL OR v_month.opening_rice < 0 OR
       v_month.opening_dal IS NULL OR v_month.opening_dal < 0 OR
       v_month.opening_oil IS NULL OR v_month.opening_oil < 0 OR
       v_month.opening_salt IS NULL OR v_month.opening_salt < 0 THEN
        RAISE EXCEPTION 'INCOMPLETE_OPENING_STOCK: Month % has null or negative opening stock', p_month_id
            USING ERRCODE = 'check_violation';
    END IF;

    -- 6. Rate Snapshot Validation
    IF v_month.rate_snapshot IS NOT NULL THEN
        IF NOT fn_validate_rate_snapshot(v_month.rate_snapshot) THEN
            RAISE EXCEPTION 'INVALID_RATE_SNAPSHOT: Month % has missing, incomplete, or malformed rate snapshot (requires 12 valid non-negative 2-decimal rates)', p_month_id
                USING ERRCODE = 'check_violation';
        END IF;
    END IF;

    v_start_date := MAKE_DATE(v_month.year, v_month.month, 1);
    v_end_date := (DATE_TRUNC('month', v_start_date) + INTERVAL '1 month - 1 day')::DATE;

    -- 7. Exact Calendar-Date Coverage (generate_series EXCEPT daily_records)
    SELECT ARRAY_AGG(expected_date) INTO v_missing_dates
    FROM (
        SELECT generate_series(v_start_date, v_end_date, '1 day'::interval)::DATE AS expected_date
        EXCEPT
        SELECT COALESCE(record_date, date) FROM daily_records WHERE month_id = p_month_id
    ) t;

    IF v_missing_dates IS NOT NULL AND ARRAY_LENGTH(v_missing_dates, 1) > 0 THEN
        RAISE EXCEPTION 'CALENDAR_COVERAGE_ERROR: Month % is missing daily records for calendar dates: %', 
            p_month_id, v_missing_dates
            USING ERRCODE = 'check_violation';
    END IF;

    -- 8. Exact Calendar-Date Uniqueness (No Duplicate Dates)
    SELECT COUNT(*), COUNT(DISTINCT COALESCE(record_date, date)) INTO v_total_days, v_distinct_days
    FROM daily_records
    WHERE month_id = p_month_id;

    IF v_total_days <> v_distinct_days THEN
        RAISE EXCEPTION 'DUPLICATE_DATES_DETECTED: Month % contains duplicate daily record dates (% total rows vs % distinct dates)', 
            p_month_id, v_total_days, v_distinct_days
            USING ERRCODE = 'check_violation';
    END IF;

    -- 9. Date Range Boundaries
    SELECT COUNT(*) INTO v_invalid_count
    FROM daily_records
    WHERE month_id = p_month_id AND (COALESCE(record_date, date) < v_start_date OR COALESCE(record_date, date) > v_end_date);

    IF v_invalid_count > 0 THEN
        RAISE EXCEPTION 'DATE_OUT_OF_RANGE: Month % contains % records outside calendar boundaries', 
            p_month_id, v_invalid_count
            USING ERRCODE = 'check_violation';
    END IF;

    -- 10. Loop Through All Daily Records
    FOR v_rec IN 
        SELECT * FROM daily_records WHERE month_id = p_month_id ORDER BY COALESCE(record_date, date) ASC
    LOOP
        v_rec_date := COALESCE(v_rec.record_date, v_rec.date);
        v_dow := EXTRACT(DOW FROM v_rec_date)::INTEGER;

        v_mothers := COALESCE(v_rec.attendance_mother, COALESCE(v_rec.pregnant_mothers, 0) + COALESCE(v_rec.lactating_mothers, 0));
        v_children := COALESCE(v_rec.attendance_mue, COALESCE(v_rec.boys_6m_3y, 0) + COALESCE(v_rec.girls_6m_3y, 0) + COALESCE(v_rec.boys_3y_6y, 0) + COALESCE(v_rec.girls_3y_6y, 0));
        v_total_attendance := v_mothers + v_children;

        v_rice := COALESCE(v_rec.rice_issued_kg, v_rec.rice_issued);
        v_dal := COALESCE(v_rec.dal_issued_kg, v_rec.dal_issued);
        v_oil := COALESCE(v_rec.oil_issued_kg, v_rec.oil_issued);
        v_salt := COALESCE(v_rec.salt_issued_kg, v_rec.salt_issued);

        -- Non-Working-Day Checks (Zero Beneficiary Attendance & Zero Commodity Issues)
        IF v_rec.status <> 'WORKING' THEN
            IF v_total_attendance > 0 THEN
                RAISE EXCEPTION 'NON_WORKING_DAY_ATTENDANCE: Date % has non-working status % but recorded positive attendance (% mothers, % children)',
                    v_rec_date, v_rec.status, v_mothers, v_children
                    USING ERRCODE = 'check_violation';
            END IF;

            IF COALESCE(v_rice, 0) > 0 OR COALESCE(v_dal, 0) > 0 OR
               COALESCE(v_oil, 0) > 0 OR COALESCE(v_salt, 0) > 0 THEN
                RAISE EXCEPTION 'NON_WORKING_DAY_ISSUES: Date % is status % but has positive commodity issues',
                    v_rec_date, v_rec.status
                    USING ERRCODE = 'check_violation';
            END IF;

            -- Non-working days do not serve standard meals
            CONTINUE;
        END IF;

        -- Working Day with Zero Beneficiaries: Zero issue is valid and expected
        IF v_total_attendance = 0 THEN
            IF COALESCE(v_rice, 0) > 0 OR COALESCE(v_dal, 0) > 0 OR
               COALESCE(v_oil, 0) > 0 OR COALESCE(v_salt, 0) > 0 THEN
                RAISE EXCEPTION 'ZERO_ATTENDANCE_POSITIVE_ISSUE: Date % has zero beneficiaries but recorded positive commodity issues',
                    v_rec_date
                    USING ERRCODE = 'check_violation';
            END IF;
            CONTINUE;
        END IF;

        -- Working Day with Attendance > 0:
        -- Check Rice, Oil, Salt Presence
        IF v_rice IS NULL OR v_oil IS NULL OR v_salt IS NULL THEN
            RAISE EXCEPTION 'MISSING_BASIC_COMMODITY_ISSUES: Date % has unconfirmed or null issue values for rice, oil, or salt',
                v_rec_date
                USING ERRCODE = 'check_violation';
        END IF;

        -- Zero Issue Handling (Meal Omission)
        IF (v_rice = 0 OR v_oil = 0 OR v_salt = 0) THEN
            IF NOT COALESCE(v_rec.is_meal_omitted, false) THEN
                RAISE EXCEPTION 'ZERO_ISSUE_WITHOUT_OMISSION: Date % has zero issue for rice, oil, or salt without is_meal_omitted set to TRUE',
                    v_rec_date
                    USING ERRCODE = 'check_violation';
            END IF;

            -- Check mandatory linked operational incident
            PERFORM 1 FROM operational_incidents 
            WHERE month_id = p_month_id AND incident_date = v_rec_date AND incident_type = 'MEAL_OMISSION';
            IF NOT FOUND THEN
                RAISE EXCEPTION 'MEAL_OMISSION_MISSING_INCIDENT: Date % is flagged is_meal_omitted but lacks a recorded MEAL_OMISSION operational incident',
                    v_rec_date
                    USING ERRCODE = 'check_violation';
            END IF;
        END IF;

        -- Resolve Menu Group via schedule_days for dynamic schedule compatibility
        IF v_dow = 0 THEN
            v_day_group := 'GROUP_2'; -- Sunday working override
        ELSE
            SELECT menu_group INTO v_day_group
            FROM schedule_days
            WHERE schedule_id = v_month.schedule_id AND weekday = v_dow;

            IF v_day_group IS NULL THEN
                v_day_group := CASE WHEN v_dow IN (2, 4, 6) THEN 'GROUP_2' ELSE 'GROUP_1' END;
            END IF;
        END IF;

        -- Dal Applicability:
        IF v_day_group = 'GROUP_2' THEN
            IF v_dal IS NULL THEN
                RAISE EXCEPTION 'MISSING_GROUP_2_DAL: Date % (Group 2 working day) has null dal_issued',
                    v_rec_date
                    USING ERRCODE = 'check_violation';
            END IF;

            IF v_dal = 0 AND NOT COALESCE(v_rec.is_meal_omitted, false) THEN
                RAISE EXCEPTION 'ZERO_DAL_WITHOUT_OMISSION: Date % (Group 2 working day) has zero dal_issued without is_meal_omitted',
                    v_rec_date
                    USING ERRCODE = 'check_violation';
            END IF;
        ELSE
            -- Group 1: Dal must be NULL or 0
            IF COALESCE(v_dal, 0) > 0 THEN
                RAISE EXCEPTION 'INVALID_GROUP_1_DAL: Date % is a Group 1 day where dal is not served, but dal_issued is %',
                    v_rec_date, v_dal
                    USING ERRCODE = 'check_violation';
            END IF;
        END IF;

        -- Confirmation Freshness & Custom Variance Review
        IF COALESCE(v_rec.is_custom_issue, false) THEN
            IF COALESCE(v_rec.variance_needs_review, false) THEN
                RAISE EXCEPTION 'UNREVIEWED_CUSTOM_VARIANCE: Date % has custom issue variance that requires explicit review before submission',
                    v_rec_date
                    USING ERRCODE = 'check_violation';
            END IF;
        ELSIF NOT COALESCE(v_rec.is_meal_omitted, false) THEN
            -- Strict NULL and FALSE safety using IS NOT TRUE
            IF v_rec.is_standard_issue_confirmed IS NOT TRUE THEN
                RAISE EXCEPTION 'UNCONFIRMED_STANDARD_ISSUE: Date % has unconfirmed standard commodity issues',
                    v_rec_date
                    USING ERRCODE = 'check_violation';
            END IF;

            IF v_rec.issue_confirmation_hash IS NULL THEN
                RAISE EXCEPTION 'NULL_CONFIRMATION_HASH: Date % has NULL confirmation hash',
                    v_rec_date
                    USING ERRCODE = 'check_violation';
            END IF;

            -- Recompute fingerprint using authoritative dependencies
            v_computed_hash := fn_compute_issue_fingerprint(v_rec.id);
            IF v_computed_hash IS DISTINCT FROM v_rec.issue_confirmation_hash THEN
                RAISE EXCEPTION 'STALE_ISSUE_FINGERPRINT: Date % confirmation fingerprint mismatch (inputs changed after confirmation)',
                    v_rec_date
                    USING ERRCODE = 'check_violation';
            END IF;
        END IF;

    END LOOP;
END;
$$;

ALTER FUNCTION fn_validate_month_for_submission(INTEGER) OWNER TO billing_func_owner;
REVOKE ALL ON FUNCTION fn_validate_month_for_submission(INTEGER) FROM PUBLIC;

DO $$
DECLARE
    r text;
BEGIN
    FOR r IN SELECT unnest(ARRAY['billing_app', 'app_user'])
    LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
            EXECUTE format('GRANT EXECUTE ON FUNCTION fn_validate_month_for_submission(INTEGER) TO %I', r);
        END IF;
    END LOOP;
END $$;
