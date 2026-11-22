-- ============================================================================
-- Migration: milestone7a_lifecycle_and_inventory.sql
-- Description: Core schema additions, lifecycle state machine, submission gate,
--              inventory movement events, borrowed stock liabilities, physical
--              fingerprint freshness, and hardened audit logging for ICDS WB.
-- Author: Senior PostgreSQL Architect, Database Security Engineer, Backend Architect
-- Mode: Idempotent, Transactional DDL
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. EXTENSIONS & PREREQUISITES
-- ----------------------------------------------------------------------------
-- Built-in sha256(bytea) and encode(bytea, 'hex') are standard in PostgreSQL 14+.
-- PL/pgSQL is already installed.

-- ----------------------------------------------------------------------------
-- 2. ALTER TABLE: months (Lifecycle State & Rate Snapshot)
-- ----------------------------------------------------------------------------
ALTER TABLE months 
    ADD COLUMN IF NOT EXISTS status VARCHAR(20) DEFAULT 'DRAFT' NOT NULL,
    ADD COLUMN IF NOT EXISTS rate_snapshot JSONB,
    ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMP WITHOUT TIME ZONE,
    ADD COLUMN IF NOT EXISTS retracted_at TIMESTAMP WITHOUT TIME ZONE,
    ADD COLUMN IF NOT EXISTS locked_at TIMESTAMP WITHOUT TIME ZONE,
    ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP WITHOUT TIME ZONE;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_months_status'
    ) THEN
        ALTER TABLE months ADD CONSTRAINT chk_months_status 
            CHECK (status IN ('DRAFT', 'SUBMITTED', 'LOCKED'));
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_months_status ON months(status);
CREATE INDEX IF NOT EXISTS idx_months_deleted_at ON months(deleted_at);

-- ----------------------------------------------------------------------------
-- 3. ALTER TABLE: daily_records (Actual Issues, Flags & Integrity)
-- ----------------------------------------------------------------------------
ALTER TABLE daily_records
    ADD COLUMN IF NOT EXISTS rice_issued NUMERIC(10,3),
    ADD COLUMN IF NOT EXISTS dal_issued NUMERIC(10,3),
    ADD COLUMN IF NOT EXISTS oil_issued INTEGER,
    ADD COLUMN IF NOT EXISTS salt_issued NUMERIC(10,3),
    ADD COLUMN IF NOT EXISTS is_standard_issue_confirmed BOOLEAN DEFAULT FALSE NOT NULL,
    ADD COLUMN IF NOT EXISTS issue_confirmation_hash VARCHAR(64),
    ADD COLUMN IF NOT EXISTS is_custom_issue BOOLEAN DEFAULT FALSE NOT NULL,
    ADD COLUMN IF NOT EXISTS is_meal_omitted BOOLEAN DEFAULT FALSE NOT NULL,
    ADD COLUMN IF NOT EXISTS variance_needs_review BOOLEAN DEFAULT FALSE NOT NULL;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_daily_records_issues_non_negative') THEN
        ALTER TABLE daily_records ADD CONSTRAINT chk_daily_records_issues_non_negative
            CHECK (
                (rice_issued IS NULL OR rice_issued >= 0) AND
                (dal_issued IS NULL OR dal_issued >= 0) AND
                (oil_issued IS NULL OR oil_issued >= 0) AND
                (salt_issued IS NULL OR salt_issued >= 0)
            );
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_daily_records_attendance_non_negative') THEN
        ALTER TABLE daily_records ADD CONSTRAINT chk_daily_records_attendance_non_negative
            CHECK (
                pregnant_mothers >= 0 AND
                lactating_mothers >= 0 AND
                boys_6m_3y >= 0 AND
                girls_6m_3y >= 0 AND
                boys_3y_6y >= 0 AND
                girls_3y_6y >= 0
            );
    END IF;

    -- Calendar Uniqueness: One record per month per calendar date
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_daily_records_month_date') THEN
        IF EXISTS (
            SELECT month_id, date FROM daily_records GROUP BY month_id, date HAVING COUNT(*) > 1
        ) THEN
            RAISE EXCEPTION 'CANNOT_APPLY_CONSTRAINT: daily_records contains duplicate (month_id, date) rows'
                USING ERRCODE = 'check_violation';
        END IF;
        ALTER TABLE daily_records ADD CONSTRAINT uq_daily_records_month_date UNIQUE (month_id, date);
    END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 4. CREATE TABLE: operational_incidents
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS operational_incidents (
    id SERIAL PRIMARY KEY,
    month_id INTEGER NOT NULL REFERENCES months(id) ON DELETE CASCADE,
    incident_date DATE NOT NULL,
    incident_type VARCHAR(50) NOT NULL CHECK (
        incident_type IN ('MEAL_OMISSION', 'STOCK_DEFICIT', 'PHYSICAL_ADJUSTMENT', 'EMERGENCY_CLOSURE', 'OTHER')
    ),
    commodity VARCHAR(20) CHECK (commodity IN ('rice', 'dal', 'oil', 'salt', 'all')),
    reason TEXT NOT NULL,
    recorded_by INTEGER NOT NULL REFERENCES users(id),
    created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_operational_incidents_month ON operational_incidents(month_id);
CREATE INDEX IF NOT EXISTS idx_operational_incidents_date ON operational_incidents(incident_date);

-- ----------------------------------------------------------------------------
-- 5. CREATE TABLE: inventory_events
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS inventory_events (
    id SERIAL PRIMARY KEY,
    month_id INTEGER NOT NULL REFERENCES months(id),
    event_date DATE NOT NULL,
    event_type VARCHAR(30) NOT NULL CHECK (
        event_type IN ('BORROWED_INFLOW', 'BORROWED_REPAYMENT', 'REPAYMENT_REVERSAL', 'PHYSICAL_ADJUSTMENT')
    ),
    commodity VARCHAR(20) NOT NULL CHECK (
        commodity IN ('rice', 'dal', 'oil', 'salt')
    ),
    quantity NUMERIC(10,3) NOT NULL CHECK (quantity <> 0),
    unit VARCHAR(10) NOT NULL CHECK (unit IN ('kg', 'ml')),
    borrowing_event_id INTEGER REFERENCES inventory_events(id),
    reversal_of_event_id INTEGER REFERENCES inventory_events(id),
    incident_id INTEGER REFERENCES operational_incidents(id),
    lender_or_recipient VARCHAR(255),
    notes TEXT,
    created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP NOT NULL,
    
    -- Commodity unit requirements
    CONSTRAINT chk_inv_units CHECK (
        (commodity = 'oil' AND unit = 'ml') OR
        (commodity IN ('rice', 'dal', 'salt') AND unit = 'kg')
    ),
    -- Integer whole numbers for ml (oil)
    CONSTRAINT chk_inv_integer_units CHECK (
        (commodity = 'oil' AND quantity = ROUND(quantity)) OR
        (commodity IN ('rice', 'dal', 'salt'))
    ),
    -- Sign convention: inflows, repayments and reversals are positive; adjustments are signed
    CONSTRAINT chk_inv_quantities CHECK (
        event_type = 'PHYSICAL_ADJUSTMENT' OR quantity > 0
    ),
    -- Relationship constraints
    CONSTRAINT chk_repayment_borrowing_ref CHECK (
        (event_type = 'BORROWED_REPAYMENT' AND borrowing_event_id IS NOT NULL) OR
        (event_type <> 'BORROWED_REPAYMENT')
    ),
    CONSTRAINT chk_reversal_refs CHECK (
        (event_type = 'REPAYMENT_REVERSAL' AND reversal_of_event_id IS NOT NULL AND borrowing_event_id IS NOT NULL) OR
        (event_type <> 'REPAYMENT_REVERSAL')
    )
);

CREATE INDEX IF NOT EXISTS idx_inventory_events_month ON inventory_events(month_id);
CREATE INDEX IF NOT EXISTS idx_inventory_events_borrowing ON inventory_events(borrowing_event_id);
CREATE INDEX IF NOT EXISTS idx_inventory_events_reversal ON inventory_events(reversal_of_event_id);

-- ----------------------------------------------------------------------------
-- 6. CREATE TABLE: borrowed_stock_liabilities
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS borrowed_stock_liabilities (
    id SERIAL PRIMARY KEY,
    borrowing_event_id INTEGER UNIQUE NOT NULL REFERENCES inventory_events(id),
    originating_month_id INTEGER NOT NULL REFERENCES months(id),
    commodity VARCHAR(20) NOT NULL CHECK (commodity IN ('rice', 'dal', 'oil', 'salt')),
    unit VARCHAR(10) NOT NULL CHECK (unit IN ('kg', 'ml')),
    borrowed_quantity NUMERIC(10,3) NOT NULL CHECK (borrowed_quantity > 0),
    repaid_quantity NUMERIC(10,3) DEFAULT 0 NOT NULL CHECK (repaid_quantity >= 0),
    status VARCHAR(20) DEFAULT 'OUTSTANDING' NOT NULL CHECK (status IN ('OUTSTANDING', 'PARTIAL', 'SETTLED')),
    created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP NOT NULL,
    
    CONSTRAINT chk_bl_repaid_within_borrowed CHECK (repaid_quantity <= borrowed_quantity)
);

CREATE INDEX IF NOT EXISTS idx_borrowed_liabilities_origin ON borrowed_stock_liabilities(originating_month_id);
CREATE INDEX IF NOT EXISTS idx_borrowed_liabilities_status ON borrowed_stock_liabilities(status);

-- ----------------------------------------------------------------------------
-- 7. CREATE TABLE: audit_logs
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS audit_logs (
    id SERIAL PRIMARY KEY,
    owner_user_id INTEGER NOT NULL REFERENCES users(id),
    actor_user_id INTEGER NOT NULL REFERENCES users(id),
    actor_identity_source VARCHAR(30) NOT NULL CHECK (
        actor_identity_source IN ('APPLICATION_ATTESTED', 'SYSTEM_TRIGGER', 'DATABASE_VERIFIED')
    ),
    action VARCHAR(50) NOT NULL,
    entity_type VARCHAR(50) NOT NULL,
    entity_id INTEGER NOT NULL,
    details JSONB,
    created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_owner ON audit_logs(owner_user_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor ON audit_logs(actor_user_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_entity ON audit_logs(entity_type, entity_id);

-- ----------------------------------------------------------------------------
-- 8. RECONCILIATION VIEW: v_borrowed_liability_reconciliation
-- ----------------------------------------------------------------------------
-- Comprehensive multi-month audit view that joins borrowing inventory events and
-- liability cache rows with FULL OUTER JOIN to expose orphaned events, missing
-- liabilities, quantity mismatches, commodity/unit inconsistencies, and repayment status.
CREATE OR REPLACE VIEW v_borrowed_liability_reconciliation AS
WITH borrowing_events AS (
    SELECT
        id AS borrowing_event_id,
        month_id AS event_month_id,
        commodity AS event_commodity,
        unit AS event_unit,
        quantity AS event_quantity,
        event_date
    FROM inventory_events
    WHERE event_type = 'BORROWED_INFLOW'
),
repay_summary AS (
    SELECT
        borrowing_event_id,
        SUM(
            CASE 
                WHEN event_type = 'BORROWED_REPAYMENT' THEN quantity
                WHEN event_type = 'REPAYMENT_REVERSAL' THEN -quantity
                ELSE 0 
            END
        ) AS net_repaid
    FROM inventory_events
    WHERE borrowing_event_id IS NOT NULL
      AND event_type IN ('BORROWED_REPAYMENT', 'REPAYMENT_REVERSAL')
    GROUP BY borrowing_event_id
)
SELECT
    bl.id AS liability_id,
    COALESCE(be.borrowing_event_id, bl.borrowing_event_id) AS borrowing_event_id,
    bl.originating_month_id AS liability_month_id,
    be.event_month_id AS event_month_id,
    COALESCE(be.event_commodity, bl.commodity) AS commodity,
    COALESCE(be.event_unit, bl.unit) AS unit,
    bl.borrowed_quantity AS cached_borrowed,
    be.event_quantity AS ledger_borrowed,
    bl.repaid_quantity AS cached_repaid,
    CASE 
        WHEN be.borrowing_event_id IS NOT NULL THEN COALESCE(rs.net_repaid, 0)
        ELSE NULL 
    END AS ledger_net_repaid,
    CASE 
        WHEN be.borrowing_event_id IS NOT NULL THEN (be.event_quantity - COALESCE(rs.net_repaid, 0))
        ELSE NULL 
    END AS outstanding_balance,
    CASE 
        WHEN bl.id IS NOT NULL AND be.borrowing_event_id IS NOT NULL 
            THEN (bl.borrowed_quantity - be.event_quantity)
        ELSE NULL 
    END AS borrowed_discrepancy,
    CASE 
        WHEN bl.id IS NOT NULL AND be.borrowing_event_id IS NOT NULL 
            THEN (bl.repaid_quantity - COALESCE(rs.net_repaid, 0))
        ELSE NULL 
    END AS repaid_discrepancy,
    CASE 
        -- A. Relational Orphans (Evaluated first)
        WHEN bl.id IS NULL THEN 'ORPHANED_INFLOW_NO_LIABILITY'
        WHEN be.borrowing_event_id IS NULL THEN 'ORPHANED_LIABILITY_NO_INFLOW'

        -- B. Physical & Structural Specification Mismatches
        WHEN bl.commodity <> be.event_commodity THEN 'COMMODITY_MISMATCH'
        WHEN bl.unit <> be.event_unit THEN 'UNIT_MISMATCH'
        WHEN bl.originating_month_id <> be.event_month_id THEN 'MONTH_MISMATCH'

        -- C. Accounting Ledger Anomalies
        WHEN COALESCE(rs.net_repaid, 0) < 0 THEN 'NEGATIVE_NET_REPAID'
        WHEN COALESCE(rs.net_repaid, 0) > be.event_quantity THEN 'OVER_REPAID'

        -- D. Complete Six-Combination Cache Status Mismatches
        WHEN bl.status = 'OUTSTANDING' 
             AND COALESCE(rs.net_repaid, 0) > 0 
             AND (be.event_quantity - COALESCE(rs.net_repaid, 0)) > 0 
             THEN 'STATUS_MISMATCH_OUTSTANDING_CACHE_PARTIAL_LEDGER'

        WHEN bl.status = 'PARTIAL' 
             AND COALESCE(rs.net_repaid, 0) = 0 
             THEN 'STATUS_MISMATCH_PARTIAL_CACHE_OUTSTANDING_LEDGER'

        WHEN bl.status = 'SETTLED' 
             AND COALESCE(rs.net_repaid, 0) = 0 
             THEN 'STATUS_MISMATCH_SETTLED_CACHE_OUTSTANDING_LEDGER'

        WHEN bl.status = 'SETTLED' 
             AND (be.event_quantity - COALESCE(rs.net_repaid, 0)) > 0 
             THEN 'STATUS_MISMATCH_SETTLED_CACHE_PARTIAL_LEDGER'

        WHEN bl.status = 'OUTSTANDING' 
             AND (be.event_quantity - COALESCE(rs.net_repaid, 0)) = 0 
             THEN 'STATUS_MISMATCH_OUTSTANDING_CACHE_SETTLED_LEDGER'

        WHEN bl.status = 'PARTIAL' 
             AND (be.event_quantity - COALESCE(rs.net_repaid, 0)) = 0 
             THEN 'STATUS_MISMATCH_PARTIAL_CACHE_SETTLED_LEDGER'

        -- E. Quantity Numeric Drift
        WHEN bl.borrowed_quantity <> be.event_quantity THEN 'QUANTITY_MISMATCH'
        WHEN bl.repaid_quantity <> COALESCE(rs.net_repaid, 0) THEN 'REPAYMENT_MISMATCH'

        ELSE 'RECONCILED'
    END AS reconciliation_status,
    CASE
        WHEN be.borrowing_event_id IS NULL THEN 'ORPHANED_NO_LEDGER'
        WHEN COALESCE(rs.net_repaid, 0) < 0 THEN 'EXCESSIVE_REVERSALS'
        WHEN (be.event_quantity - COALESCE(rs.net_repaid, 0)) < 0 THEN 'OVER_REPAID'
        WHEN (be.event_quantity - COALESCE(rs.net_repaid, 0)) = 0 THEN 'SETTLED'
        WHEN COALESCE(rs.net_repaid, 0) > 0 AND (be.event_quantity - COALESCE(rs.net_repaid, 0)) > 0 THEN 'PARTIAL'
        WHEN (be.event_quantity - COALESCE(rs.net_repaid, 0)) = be.event_quantity THEN 'OUTSTANDING'
        ELSE 'OUTSTANDING'
    END AS derived_status,
    bl.status AS cached_status
FROM borrowing_events be
FULL OUTER JOIN borrowed_stock_liabilities bl 
    ON be.borrowing_event_id = bl.borrowing_event_id
LEFT JOIN repay_summary rs 
    ON COALESCE(bl.borrowing_event_id, be.borrowing_event_id) = rs.borrowing_event_id;

-- ----------------------------------------------------------------------------
-- 9. FUNCTIONS: Physical Fingerprint & Rate Snapshot Validation
-- ----------------------------------------------------------------------------

-- Canonical Physical Fingerprint Computation (Pure physical factors, zero monetary rates)
CREATE OR REPLACE FUNCTION fn_compute_issue_fingerprint(
    p_date DATE,
    p_status VARCHAR,
    p_pregnant INTEGER,
    p_lactating INTEGER,
    p_b1 INTEGER,
    p_g1 INTEGER,
    p_b2 INTEGER,
    p_g2 INTEGER
) RETURNS VARCHAR(64) AS $$
DECLARE
    v_dow INTEGER;
    v_sched VARCHAR(10);
    v_mothers INTEGER;
    v_children INTEGER;
    v_canonical_str TEXT;
BEGIN
    v_dow := EXTRACT(DOW FROM p_date);
    
    -- Schedule group determination
    IF p_status <> 'WORKING' THEN
        v_sched := 'NONE';
    ELSIF v_dow IN (1, 3, 5) THEN
        v_sched := 'GROUP_1';
    ELSIF v_dow IN (0, 2, 4, 6) THEN
        v_sched := 'GROUP_2';
    ELSE
        v_sched := 'NONE';
    END IF;

    v_mothers := COALESCE(p_pregnant, 0) + COALESCE(p_lactating, 0);
    v_children := COALESCE(p_b1, 0) + COALESCE(p_g1, 0) + COALESCE(p_b2, 0) + COALESCE(p_g2, 0);

    -- Canonical serialization string: UTF-8, strict field order, decimal precision
    v_canonical_str := 
        'date:' || TO_CHAR(p_date, 'YYYY-MM-DD') ||
        '|status:' || COALESCE(p_status, 'UNKNOWN') ||
        '|sched:' || v_sched ||
        '|m:' || v_mothers::TEXT ||
        '|c:' || v_children::TEXT ||
        '|c_ver:2026_V1' ||
        '|r_m:0.110' ||
        '|r_c:0.050' ||
        '|d_p:0.030' ||
        '|o_p:2' ||
        '|s_p:0.002';

    RETURN encode(sha256(v_canonical_str::bytea), 'hex');
END;
$$ LANGUAGE plpgsql IMMUTABLE STRICT SET search_path = pg_catalog, public, pg_temp;

-- Validate Complete 12-Value Form 2 Rate Snapshot
CREATE OR REPLACE FUNCTION fn_validate_rate_snapshot(p_snapshot JSONB)
RETURNS BOOLEAN AS $$
DECLARE
    v_keys TEXT[] := ARRAY[
        'g1_chatu_mother', 'g1_chatu_child',
        'g1_egg_mother', 'g1_egg_child',
        'g1_potato_mother', 'g1_potato_child',
        'g2_vegetable_mother', 'g2_vegetable_child',
        'g2_egg_mother', 'g2_egg_child',
        'g2_potato_mother', 'g2_potato_child'
    ];
    v_key TEXT;
    v_val NUMERIC;
BEGIN
    IF p_snapshot IS NULL OR jsonb_typeof(p_snapshot) <> 'object' THEN
        RETURN FALSE;
    END IF;

    FOREACH v_key IN ARRAY v_keys LOOP
        IF NOT (p_snapshot ? v_key) THEN
            RETURN FALSE;
        END IF;

        BEGIN
            v_val := (p_snapshot->>v_key)::NUMERIC;
        EXCEPTION WHEN OTHERS THEN
            RETURN FALSE;
        END;

        IF v_val < 0 OR ROUND(v_val, 2) <> v_val THEN
            RETURN FALSE;
        END IF;
    END LOOP;

    RETURN TRUE;
END;
$$ LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, public, pg_temp;

-- ----------------------------------------------------------------------------
-- 10. FUNCTION: Complete 15-Point Submission Validation Gate
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_validate_month_for_submission(p_month_id INTEGER)
RETURNS VOID AS $$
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
    v_expected_hash VARCHAR(64);
BEGIN
    -- 1. Fetch Month Row
    SELECT * INTO v_month FROM months WHERE id = p_month_id FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'MONTH_NOT_FOUND: Month ID % does not exist', p_month_id
            USING ERRCODE = 'foreign_key_violation';
    END IF;

    -- 2. Soft-Deletion Check
    IF v_month.deleted_at IS NOT NULL THEN
        RAISE EXCEPTION 'CANNOT_SUBMIT_DELETED_MONTH: Month % is soft-deleted', p_month_id
            USING ERRCODE = 'check_violation';
    END IF;

    -- 3. Opening Stock & Rate Snapshot Metadata
    IF v_month.opening_rice IS NULL OR v_month.opening_rice < 0 OR
       v_month.opening_dal IS NULL OR v_month.opening_dal < 0 OR
       v_month.opening_oil IS NULL OR v_month.opening_oil < 0 OR
       v_month.opening_salt IS NULL OR v_month.opening_salt < 0 THEN
        RAISE EXCEPTION 'INCOMPLETE_OPENING_STOCK: Month % has null or negative opening stock', p_month_id
            USING ERRCODE = 'check_violation';
    END IF;

    IF v_month.rate_snapshot IS NULL OR NOT fn_validate_rate_snapshot(v_month.rate_snapshot) THEN
        RAISE EXCEPTION 'INVALID_RATE_SNAPSHOT: Month % has missing, incomplete, or malformed rate snapshot (requires 12 valid non-negative 2-decimal rates)', p_month_id
            USING ERRCODE = 'check_violation';
    END IF;

    v_start_date := MAKE_DATE(v_month.year, v_month.month, 1);
    v_end_date := (DATE_TRUNC('month', v_start_date) + INTERVAL '1 month - 1 day')::DATE;

    -- 4. Exact Calendar-Date Coverage (generate_series EXCEPT daily_records)
    SELECT ARRAY_AGG(expected_date) INTO v_missing_dates
    FROM (
        SELECT generate_series(v_start_date, v_end_date, '1 day'::interval)::DATE AS expected_date
        EXCEPT
        SELECT date FROM daily_records WHERE month_id = p_month_id
    ) t;

    IF v_missing_dates IS NOT NULL AND ARRAY_LENGTH(v_missing_dates, 1) > 0 THEN
        RAISE EXCEPTION 'CALENDAR_COVERAGE_ERROR: Month % is missing daily records for calendar dates: %', 
            p_month_id, v_missing_dates
            USING ERRCODE = 'check_violation';
    END IF;

    -- 4B. Exact Calendar-Date Uniqueness (No Duplicate Dates)
    SELECT COUNT(*), COUNT(DISTINCT date) INTO v_total_days, v_distinct_days
    FROM daily_records
    WHERE month_id = p_month_id;

    IF v_total_days <> v_distinct_days THEN
        RAISE EXCEPTION 'DUPLICATE_DATES_DETECTED: Month % contains duplicate daily record dates (% total rows vs % distinct dates)', 
            p_month_id, v_total_days, v_distinct_days
            USING ERRCODE = 'check_violation';
    END IF;

    -- 5. Date Boundaries & Month Ownership
    SELECT COUNT(*) INTO v_invalid_count
    FROM daily_records
    WHERE month_id = p_month_id AND (date < v_start_date OR date > v_end_date);

    IF v_invalid_count > 0 THEN
        RAISE EXCEPTION 'DATE_OUT_OF_RANGE: Month % contains % records outside calendar boundaries', 
            p_month_id, v_invalid_count
            USING ERRCODE = 'check_violation';
    END IF;

    -- 6. Validate Daily Records Individually
    FOR v_rec IN 
        SELECT * FROM daily_records WHERE month_id = p_month_id ORDER BY date ASC
    LOOP
        v_dow := EXTRACT(DOW FROM v_rec.date);
        v_mothers := v_rec.pregnant_mothers + v_rec.lactating_mothers;
        v_children := v_rec.boys_6m_3y + v_rec.girls_6m_3y + v_rec.boys_3y_6y + v_rec.girls_3y_6y;
        v_total_attendance := v_mothers + v_children;

        -- Non-Working-Day Checks (Zero Beneficiary Attendance & Zero Commodity Issues)
        IF v_rec.status <> 'WORKING' THEN
            IF v_total_attendance > 0 THEN
                RAISE EXCEPTION 'NON_WORKING_DAY_ATTENDANCE: Date % has non-working status % but recorded positive attendance (% mothers, % children)',
                    v_rec.date, v_rec.status, v_mothers, v_children
                    USING ERRCODE = 'check_violation';
            END IF;

            IF COALESCE(v_rec.rice_issued, 0) > 0 OR COALESCE(v_rec.dal_issued, 0) > 0 OR
               COALESCE(v_rec.oil_issued, 0) > 0 OR COALESCE(v_rec.salt_issued, 0) > 0 THEN
                RAISE EXCEPTION 'NON_WORKING_DAY_ISSUES: Date % is status % but has positive commodity issues',
                    v_rec.date, v_rec.status
                    USING ERRCODE = 'check_violation';
            END IF;
            CONTINUE;
        END IF;

        -- Working Day with Zero Beneficiaries: Zero issue is valid and expected
        IF v_total_attendance = 0 THEN
            IF COALESCE(v_rec.rice_issued, 0) > 0 OR COALESCE(v_rec.dal_issued, 0) > 0 OR
               COALESCE(v_rec.oil_issued, 0) > 0 OR COALESCE(v_rec.salt_issued, 0) > 0 THEN
                RAISE EXCEPTION 'ZERO_ATTENDANCE_POSITIVE_ISSUE: Date % has zero beneficiaries but recorded positive commodity issues',
                    v_rec.date
                    USING ERRCODE = 'check_violation';
            END IF;
            CONTINUE;
        END IF;

        -- Working Day with Attendance > 0:
        -- Check Rice, Oil, Salt Presence
        IF v_rec.rice_issued IS NULL OR v_rec.oil_issued IS NULL OR v_rec.salt_issued IS NULL THEN
            RAISE EXCEPTION 'MISSING_BASIC_COMMODITY_ISSUES: Date % has unconfirmed or null issue values for rice, oil, or salt',
                v_rec.date
                USING ERRCODE = 'check_violation';
        END IF;

        -- Zero Issue Handling (Meal Omission)
        IF (v_rec.rice_issued = 0 OR v_rec.oil_issued = 0 OR v_rec.salt_issued = 0) THEN
            IF NOT v_rec.is_meal_omitted THEN
                RAISE EXCEPTION 'ZERO_ISSUE_WITHOUT_OMISSION: Date % has zero issue for rice, oil, or salt without is_meal_omitted set to TRUE',
                    v_rec.date
                    USING ERRCODE = 'check_violation';
            END IF;

            -- Check mandatory linked operational incident
            PERFORM 1 FROM operational_incidents 
            WHERE month_id = p_month_id AND incident_date = v_rec.date AND incident_type = 'MEAL_OMISSION';
            IF NOT FOUND THEN
                RAISE EXCEPTION 'MEAL_OMISSION_MISSING_INCIDENT: Date % is flagged is_meal_omitted but lacks a recorded MEAL_OMISSION operational incident',
                    v_rec.date
                    USING ERRCODE = 'check_violation';
            END IF;
        END IF;

        -- Dal Applicability:
        -- Group 2 days: Tue(2), Thu(4), Sat(6), working Sun(0)
        IF v_dow IN (0, 2, 4, 6) THEN
            IF v_rec.dal_issued IS NULL THEN
                RAISE EXCEPTION 'MISSING_GROUP_2_DAL: Date % (Group 2 working day) has null dal_issued',
                    v_rec.date
                    USING ERRCODE = 'check_violation';
            END IF;

            IF v_rec.dal_issued = 0 AND NOT v_rec.is_meal_omitted THEN
                RAISE EXCEPTION 'ZERO_DAL_WITHOUT_OMISSION: Date % (Group 2 working day) has zero dal_issued without is_meal_omitted',
                    v_rec.date
                    USING ERRCODE = 'check_violation';
            END IF;
        ELSE
            -- Group 1 days: Mon(1), Wed(3), Fri(5) -> Dal must be NULL or 0
            IF COALESCE(v_rec.dal_issued, 0) > 0 THEN
                RAISE EXCEPTION 'INVALID_GROUP_1_DAL: Date % is a Group 1 day where dal is not served, but dal_issued is %',
                    v_rec.date, v_rec.dal_issued
                    USING ERRCODE = 'check_violation';
            END IF;
        END IF;

        -- Confirmation Freshness & Custom Variance Review
        IF v_rec.is_custom_issue THEN
            IF v_rec.variance_needs_review THEN
                RAISE EXCEPTION 'UNREVIEWED_CUSTOM_VARIANCE: Date % has custom issue variance that requires explicit review before submission',
                    v_rec.date
                    USING ERRCODE = 'check_violation';
            END IF;
        ELSIF NOT v_rec.is_meal_omitted THEN
            IF NOT v_rec.is_standard_issue_confirmed THEN
                RAISE EXCEPTION 'UNCONFIRMED_STANDARD_ISSUE: Date % has unconfirmed standard commodity issues',
                    v_rec.date
                    USING ERRCODE = 'check_violation';
            END IF;

            v_expected_hash := fn_compute_issue_fingerprint(
                v_rec.date, v_rec.status,
                v_rec.pregnant_mothers, v_rec.lactating_mothers,
                v_rec.boys_6m_3y, v_rec.girls_6m_3y,
                v_rec.boys_3y_6y, v_rec.girls_3y_6y
            );

            IF v_rec.issue_confirmation_hash IS DISTINCT FROM v_expected_hash THEN
                RAISE EXCEPTION 'STALE_ISSUE_FINGERPRINT: Date % confirmation fingerprint mismatch (inputs changed after confirmation)',
                    v_rec.date
                    USING ERRCODE = 'check_violation';
            END IF;
        END IF;

    END LOOP;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp;

-- ----------------------------------------------------------------------------
-- 11. TRIGGERS: Child Record Lifecycle & Parent Reassignment Defense
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION enforce_child_record_lifecycle()
RETURNS TRIGGER AS $$
DECLARE
    v_parent_status VARCHAR(25);
    v_parent_deleted_at TIMESTAMP;
    v_target_month_id INTEGER;
BEGIN
    -- 1. Prohibit parent month reassignment on UPDATE
    IF (TG_OP = 'UPDATE') THEN
        IF NEW.month_id IS DISTINCT FROM OLD.month_id THEN
            RAISE EXCEPTION 'REASSIGNMENT_PROHIBITED: Cannot change month_id of an existing record from % to %', 
                OLD.month_id, NEW.month_id
                USING ERRCODE = 'integrity_constraint_violation';
        END IF;
    END IF;

    v_target_month_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.month_id ELSE NEW.month_id END;

    -- 2. Acquire FOR SHARE lock on parent month (serializes against parent status transitions)
    SELECT status, deleted_at INTO v_parent_status, v_parent_deleted_at
    FROM months
    WHERE id = v_target_month_id
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'FOREIGN_KEY_VIOLATION: Parent month ID % does not exist', v_target_month_id
            USING ERRCODE = 'foreign_key_violation';
    END IF;

    -- 3. Reject modifications if parent month is soft-deleted
    IF v_parent_deleted_at IS NOT NULL THEN
        RAISE EXCEPTION 'PARENT_MONTH_SOFT_DELETED: Parent month % is soft-deleted; child modifications rejected', 
            v_target_month_id
            USING ERRCODE = 'check_violation';
    END IF;

    -- 4. Only DRAFT months permit child record writes
    IF v_parent_status <> 'DRAFT' THEN
        RAISE EXCEPTION 'MONTH_LOCKED_OR_SUBMITTED: Cannot modify child record because parent month % is in status %', 
            v_target_month_id, v_parent_status
            USING ERRCODE = 'check_violation';
    END IF;

    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

DROP TRIGGER IF EXISTS trg_daily_records_lifecycle ON daily_records;
CREATE TRIGGER trg_daily_records_lifecycle
    BEFORE INSERT OR UPDATE OR DELETE ON daily_records
    FOR EACH ROW EXECUTE FUNCTION enforce_child_record_lifecycle();

DROP TRIGGER IF EXISTS trg_inventory_events_lifecycle ON inventory_events;
CREATE TRIGGER trg_inventory_events_lifecycle
    BEFORE INSERT OR UPDATE OR DELETE ON inventory_events
    FOR EACH ROW EXECUTE FUNCTION enforce_child_record_lifecycle();

DROP TRIGGER IF EXISTS trg_operational_incidents_lifecycle ON operational_incidents;
CREATE TRIGGER trg_operational_incidents_lifecycle
    BEFORE INSERT OR UPDATE OR DELETE ON operational_incidents
    FOR EACH ROW EXECUTE FUNCTION enforce_child_record_lifecycle();

-- ----------------------------------------------------------------------------
-- 12. TRIGGERS: Parent Month Lifecycle & Submission Gate
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION enforce_parent_month_lifecycle()
RETURNS TRIGGER AS $$
BEGIN
    -- 1. Permanently locked months reject any UPDATE or DELETE
    IF (TG_OP = 'UPDATE' OR TG_OP = 'DELETE') THEN
        IF OLD.status = 'LOCKED' THEN
            RAISE EXCEPTION 'MONTH_PERMANENTLY_LOCKED: Month ID % is locked and permanently immutable', OLD.id
                USING ERRCODE = 'check_violation';
        END IF;
    END IF;

    -- 2. State transition rules for UPDATE
    IF (TG_OP = 'UPDATE') THEN
        -- SUBMITTED month immutability: financial metadata cannot be altered while SUBMITTED
        IF OLD.status = 'SUBMITTED' THEN
            IF NEW.opening_rice IS DISTINCT FROM OLD.opening_rice OR
               NEW.opening_dal IS DISTINCT FROM OLD.opening_dal OR
               NEW.opening_oil IS DISTINCT FROM OLD.opening_oil OR
               NEW.opening_salt IS DISTINCT FROM OLD.opening_salt OR
               NEW.year IS DISTINCT FROM OLD.year OR
               NEW.month IS DISTINCT FROM OLD.month OR
               NEW.user_id IS DISTINCT FROM OLD.user_id OR
               NEW.rate_snapshot IS DISTINCT FROM OLD.rate_snapshot OR
               NEW.deleted_at IS DISTINCT FROM OLD.deleted_at THEN
                RAISE EXCEPTION 'SUBMITTED_MONTH_METADATA_IMMUTABLE: Financial fields cannot be modified while month is SUBMITTED'
                    USING ERRCODE = 'check_violation';
            END IF;
        END IF;

        -- State Transitions
        IF NEW.status IS DISTINCT FROM OLD.status THEN
            -- Allowed: DRAFT -> SUBMITTED (invokes validation gate)
            IF OLD.status = 'DRAFT' AND NEW.status = 'SUBMITTED' THEN
                PERFORM fn_validate_month_for_submission(NEW.id);
                NEW.submitted_at := NOW();
            -- Allowed: SUBMITTED -> DRAFT (retraction)
            ELSIF OLD.status = 'SUBMITTED' AND NEW.status = 'DRAFT' THEN
                NEW.retracted_at := NOW();
            -- Allowed: SUBMITTED -> LOCKED (finalization)
            ELSIF OLD.status = 'SUBMITTED' AND NEW.status = 'LOCKED' THEN
                NEW.locked_at := NOW();
            ELSE
                RAISE EXCEPTION 'INVALID_STATUS_TRANSITION: Cannot transition month status from % to %', 
                    OLD.status, NEW.status
                    USING ERRCODE = 'check_violation';
            END IF;
        END IF;

        -- Soft deletion rules: only DRAFT months can be soft-deleted
        IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN
            IF OLD.status <> 'DRAFT' THEN
                RAISE EXCEPTION 'CANNOT_DELETE_NON_DRAFT: Only DRAFT months can be soft-deleted; current status is %', OLD.status
                    USING ERRCODE = 'check_violation';
            END IF;
        END IF;
    END IF;

    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

DROP TRIGGER IF EXISTS trg_months_lifecycle ON months;
CREATE TRIGGER trg_months_lifecycle
    BEFORE UPDATE OR DELETE ON months
    FOR EACH ROW EXECUTE FUNCTION enforce_parent_month_lifecycle();

-- ----------------------------------------------------------------------------
-- 13. TRIGGERS: Daily Record Issue Confirmation Freshness
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION enforce_daily_record_issue_freshness()
RETURNS TRIGGER AS $$
DECLARE
    v_attendance_changed BOOLEAN := FALSE;
BEGIN
    -- Detect attendance or status changes
    IF NEW.status IS DISTINCT FROM OLD.status OR
       NEW.pregnant_mothers IS DISTINCT FROM OLD.pregnant_mothers OR
       NEW.lactating_mothers IS DISTINCT FROM OLD.lactating_mothers OR
       NEW.boys_6m_3y IS DISTINCT FROM OLD.boys_6m_3y OR
       NEW.girls_6m_3y IS DISTINCT FROM OLD.girls_6m_3y OR
       NEW.boys_3y_6y IS DISTINCT FROM OLD.boys_3y_6y OR
       NEW.girls_3y_6y IS DISTINCT FROM OLD.girls_3y_6y THEN
        v_attendance_changed := TRUE;
    END IF;

    IF v_attendance_changed THEN
        IF OLD.is_custom_issue THEN
            -- Custom issues: PRESERVE physical quantities; mark variance for review
            NEW.variance_needs_review := TRUE;
            NEW.is_standard_issue_confirmed := FALSE;
        ELSE
            -- Standard issues: Invalidate confirmation, reset issues to UNKNOWN (NULL)
            NEW.is_standard_issue_confirmed := FALSE;
            NEW.issue_confirmation_hash := NULL;
            NEW.rice_issued := NULL;
            NEW.dal_issued := NULL;
            NEW.oil_issued := NULL;
            NEW.salt_issued := NULL;
        END IF;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

DROP TRIGGER IF EXISTS trg_daily_records_freshness ON daily_records;
CREATE TRIGGER trg_daily_records_freshness
    BEFORE UPDATE ON daily_records
    FOR EACH ROW EXECUTE FUNCTION enforce_daily_record_issue_freshness();

-- ----------------------------------------------------------------------------
-- 14. TRIGGERS: Append-Only & Immutability Enforcement
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION enforce_inventory_events_append_only()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'INVENTORY_EVENTS_APPEND_ONLY: Updates and deletions on inventory_events are prohibited'
        USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

DROP TRIGGER IF EXISTS trg_inventory_events_append_only ON inventory_events;
CREATE TRIGGER trg_inventory_events_append_only
    BEFORE UPDATE OR DELETE ON inventory_events
    FOR EACH ROW EXECUTE FUNCTION enforce_inventory_events_append_only();

CREATE OR REPLACE FUNCTION enforce_audit_logs_immutability()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'AUDIT_LOG_IMMUTABLE: Audit log rows cannot be updated, deleted, or truncated'
        USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

DROP TRIGGER IF EXISTS trg_audit_logs_no_update_delete ON audit_logs;
CREATE TRIGGER trg_audit_logs_no_update_delete
    BEFORE UPDATE OR DELETE ON audit_logs
    FOR EACH ROW EXECUTE FUNCTION enforce_audit_logs_immutability();

DROP TRIGGER IF EXISTS trg_audit_logs_no_truncate ON audit_logs;
CREATE TRIGGER trg_audit_logs_no_truncate
    BEFORE TRUNCATE ON audit_logs
    EXECUTE FUNCTION enforce_audit_logs_immutability();

-- ----------------------------------------------------------------------------
-- 15. TRUSTED STORED PROCEDURES: Audited Lifecycle Transitions
-- ----------------------------------------------------------------------------

-- Submit Month Procedure
CREATE OR REPLACE FUNCTION fn_submit_month(
    p_month_id INTEGER,
    p_actor_id INTEGER
) RETURNS VOID AS $$
DECLARE
    v_owner_id INTEGER;
BEGIN
    SELECT user_id INTO v_owner_id FROM months WHERE id = p_month_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'MONTH_NOT_FOUND: Month ID % does not exist', p_month_id;
    END IF;

    -- Update status (triggers validation gate)
    UPDATE months SET status = 'SUBMITTED' WHERE id = p_month_id;

    -- Record audit log atomically
    INSERT INTO audit_logs (
        owner_user_id, actor_user_id, actor_identity_source,
        action, entity_type, entity_id, details
    ) VALUES (
        v_owner_id, p_actor_id, 'APPLICATION_ATTESTED',
        'MONTH_SUBMITTED', 'months', p_month_id,
        jsonb_build_object('month_id', p_month_id, 'submitted_at', NOW())
    );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp;

-- Retract Month Procedure
CREATE OR REPLACE FUNCTION fn_retract_month(
    p_month_id INTEGER,
    p_actor_id INTEGER,
    p_reason TEXT
) RETURNS VOID AS $$
DECLARE
    v_owner_id INTEGER;
BEGIN
    SELECT user_id INTO v_owner_id FROM months WHERE id = p_month_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'MONTH_NOT_FOUND: Month ID % does not exist', p_month_id;
    END IF;

    UPDATE months SET status = 'DRAFT' WHERE id = p_month_id;

    INSERT INTO audit_logs (
        owner_user_id, actor_user_id, actor_identity_source,
        action, entity_type, entity_id, details
    ) VALUES (
        v_owner_id, p_actor_id, 'APPLICATION_ATTESTED',
        'MONTH_RETRACTED', 'months', p_month_id,
        jsonb_build_object('month_id', p_month_id, 'retracted_at', NOW(), 'reason', p_reason)
    );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp;

-- Finalize (Lock) Month Procedure
CREATE OR REPLACE FUNCTION fn_finalize_month(
    p_month_id INTEGER,
    p_actor_id INTEGER
) RETURNS VOID AS $$
DECLARE
    v_owner_id INTEGER;
BEGIN
    SELECT user_id INTO v_owner_id FROM months WHERE id = p_month_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'MONTH_NOT_FOUND: Month ID % does not exist', p_month_id;
    END IF;

    UPDATE months SET status = 'LOCKED' WHERE id = p_month_id;

    INSERT INTO audit_logs (
        owner_user_id, actor_user_id, actor_identity_source,
        action, entity_type, entity_id, details
    ) VALUES (
        v_owner_id, p_actor_id, 'APPLICATION_ATTESTED',
        'MONTH_FINALIZED', 'months', p_month_id,
        jsonb_build_object('month_id', p_month_id, 'locked_at', NOW())
    );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp;

-- ----------------------------------------------------------------------------
-- 16. TRUSTED STORED PROCEDURES: Multi-Month Concurrency & Inventory Movements
-- ----------------------------------------------------------------------------

-- Record Borrowed Inflow
CREATE OR REPLACE FUNCTION fn_record_borrowed_inflow(
    p_month_id INTEGER,
    p_event_date DATE,
    p_commodity VARCHAR,
    p_quantity NUMERIC,
    p_unit VARCHAR,
    p_lender VARCHAR,
    p_notes TEXT,
    p_actor_id INTEGER
) RETURNS INTEGER AS $$
DECLARE
    v_owner_id INTEGER;
    v_event_id INTEGER;
BEGIN
    SELECT user_id INTO v_owner_id FROM months WHERE id = p_month_id FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'MONTH_NOT_FOUND: Month ID % does not exist', p_month_id;
    END IF;

    -- Insert movement event
    INSERT INTO inventory_events (
        month_id, event_date, event_type, commodity, quantity, unit,
        lender_or_recipient, notes
    ) VALUES (
        p_month_id, p_event_date, 'BORROWED_INFLOW', p_commodity, p_quantity, p_unit,
        p_lender, p_notes
    ) RETURNING id INTO v_event_id;

    -- Create liability cache entry atomically
    INSERT INTO borrowed_stock_liabilities (
        borrowing_event_id, originating_month_id, commodity, unit,
        borrowed_quantity, repaid_quantity, status
    ) VALUES (
        v_event_id, p_month_id, p_commodity, p_unit,
        p_quantity, 0, 'OUTSTANDING'
    );

    -- Record audit log
    INSERT INTO audit_logs (
        owner_user_id, actor_user_id, actor_identity_source,
        action, entity_type, entity_id, details
    ) VALUES (
        v_owner_id, p_actor_id, 'APPLICATION_ATTESTED',
        'BORROWED_INFLOW_RECORDED', 'inventory_events', v_event_id,
        jsonb_build_object(
            'commodity', p_commodity, 'quantity', p_quantity, 'unit', p_unit,
            'lender', p_lender, 'originating_month_id', p_month_id
        )
    );

    RETURN v_event_id;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp;

-- Record Borrowed Repayment (Multi-Month Concurrency-Safe)
CREATE OR REPLACE FUNCTION fn_record_borrowed_repayment(
    p_repayment_month_id INTEGER,
    p_event_date DATE,
    p_borrowing_event_id INTEGER,
    p_quantity NUMERIC,
    p_recipient VARCHAR,
    p_notes TEXT,
    p_actor_id INTEGER
) RETURNS INTEGER AS $$
DECLARE
    v_origin_month_id INTEGER;
    v_owner_id INTEGER;
    v_liability RECORD;
    v_new_repaid NUMERIC;
    v_new_status VARCHAR(20);
    v_repay_event_id INTEGER;
    v_first_id INTEGER;
    v_second_id INTEGER;
BEGIN
    -- 1. Look up originating month
    SELECT originating_month_id INTO v_origin_month_id
    FROM borrowed_stock_liabilities
    WHERE borrowing_event_id = p_borrowing_event_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'LIABILITY_NOT_FOUND: No liability record for borrowing event ID %', p_borrowing_event_id;
    END IF;

    -- 2. Deterministic Ascending Lock Ordering on Months (Deadlock Prevention)
    v_first_id := LEAST(v_origin_month_id, p_repayment_month_id);
    v_second_id := GREATEST(v_origin_month_id, p_repayment_month_id);

    PERFORM id FROM months WHERE id = v_first_id FOR SHARE;
    IF v_second_id <> v_first_id THEN
        PERFORM id FROM months WHERE id = v_second_id FOR SHARE;
    END IF;

    -- 3. Verify Repayment Month is DRAFT
    SELECT user_id INTO v_owner_id FROM months WHERE id = p_repayment_month_id AND status = 'DRAFT';
    IF NOT FOUND THEN
        RAISE EXCEPTION 'INVALID_REPAYMENT_MONTH: Repayment month ID % is not in DRAFT status', p_repayment_month_id;
    END IF;

    -- 4. Lock Liability Row Exclusively
    SELECT * INTO v_liability 
    FROM borrowed_stock_liabilities 
    WHERE borrowing_event_id = p_borrowing_event_id 
    FOR UPDATE;

    -- 5. Over-Repayment Validation
    IF (v_liability.repaid_quantity + p_quantity) > v_liability.borrowed_quantity THEN
        RAISE EXCEPTION 'OVER_REPAYMENT_ERROR: Repayment of % exceeds outstanding balance of %',
            p_quantity, (v_liability.borrowed_quantity - v_liability.repaid_quantity);
    END IF;

    v_new_repaid := v_liability.repaid_quantity + p_quantity;
    v_new_status := CASE WHEN v_new_repaid = v_liability.borrowed_quantity THEN 'SETTLED' ELSE 'PARTIAL' END;

    -- 6. Insert Repayment Movement Event
    INSERT INTO inventory_events (
        month_id, event_date, event_type, commodity, quantity, unit,
        borrowing_event_id, lender_or_recipient, notes
    ) VALUES (
        p_repayment_month_id, p_event_date, 'BORROWED_REPAYMENT', v_liability.commodity, p_quantity, v_liability.unit,
        p_borrowing_event_id, p_recipient, p_notes
    ) RETURNING id INTO v_repay_event_id;

    -- 7. Update Liability Cache
    UPDATE borrowed_stock_liabilities SET
        repaid_quantity = v_new_repaid,
        status = v_new_status,
        updated_at = CURRENT_TIMESTAMP
    WHERE id = v_liability.id;

    -- 8. Audit Log
    INSERT INTO audit_logs (
        owner_user_id, actor_user_id, actor_identity_source,
        action, entity_type, entity_id, details
    ) VALUES (
        v_owner_id, p_actor_id, 'APPLICATION_ATTESTED',
        'BORROWED_REPAYMENT_RECORDED', 'inventory_events', v_repay_event_id,
        jsonb_build_object(
            'borrowing_event_id', p_borrowing_event_id,
            'repaid_quantity', p_quantity,
            'new_balance', (v_liability.borrowed_quantity - v_new_repaid),
            'repayment_month_id', p_repayment_month_id,
            'originating_month_id', v_origin_month_id
        )
    );

    RETURN v_repay_event_id;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp;

-- Record Repayment Reversal (Multi-Month Concurrency-Safe with Ascending Lock Ordering)
CREATE OR REPLACE FUNCTION fn_record_repayment_reversal(
    p_reversal_month_id INTEGER,
    p_event_date DATE,
    p_target_repayment_id INTEGER,
    p_quantity NUMERIC,
    p_notes TEXT,
    p_actor_id INTEGER
) RETURNS INTEGER AS $$
DECLARE
    v_repay_event RECORD;
    v_liability RECORD;
    v_origin_month_id INTEGER;
    v_month_to_lock INTEGER;
    v_already_reversed NUMERIC;
    v_reversal_event_id INTEGER;
    v_new_repaid NUMERIC;
    v_new_status VARCHAR(20);
    v_owner_id INTEGER;
BEGIN
    -- 1. Fetch Repayment Event and validate type
    SELECT * INTO v_repay_event FROM inventory_events WHERE id = p_target_repayment_id;
    IF NOT FOUND OR v_repay_event.event_type <> 'BORROWED_REPAYMENT' THEN
        RAISE EXCEPTION 'INVALID_TARGET_REPAYMENT: Event ID % is not a valid BORROWED_REPAYMENT event', p_target_repayment_id
            USING ERRCODE = 'check_violation';
    END IF;

    -- Look up originating month from liability cache
    SELECT originating_month_id INTO v_origin_month_id
    FROM borrowed_stock_liabilities
    WHERE borrowing_event_id = v_repay_event.borrowing_event_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'LIABILITY_NOT_FOUND: No liability record for borrowing event ID %', v_repay_event.borrowing_event_id
            USING ERRCODE = 'foreign_key_violation';
    END IF;

    -- 2. Deterministic Ascending Lock Ordering across all involved months (Deadlock Elimination)
    FOR v_month_to_lock IN
        SELECT DISTINCT m_id 
        FROM UNNEST(ARRAY[v_origin_month_id, v_repay_event.month_id, p_reversal_month_id]) AS m_id 
        WHERE m_id IS NOT NULL 
        ORDER BY m_id ASC
    LOOP
        PERFORM id FROM months WHERE id = v_month_to_lock FOR SHARE;
    END LOOP;

    -- 3. Verify Reversal Month is in DRAFT status
    SELECT user_id INTO v_owner_id FROM months WHERE id = p_reversal_month_id AND status = 'DRAFT';
    IF NOT FOUND THEN
        RAISE EXCEPTION 'INVALID_REVERSAL_MONTH: Reversal month ID % is not in DRAFT status', p_reversal_month_id
            USING ERRCODE = 'check_violation';
    END IF;

    -- 4. Lock Liability Row Exclusively
    SELECT * INTO v_liability FROM borrowed_stock_liabilities 
    WHERE borrowing_event_id = v_repay_event.borrowing_event_id 
    FOR UPDATE;

    -- 5. Over-Reversal Checks under Concurrent Transactions
    SELECT COALESCE(SUM(quantity), 0) INTO v_already_reversed
    FROM inventory_events
    WHERE reversal_of_event_id = p_target_repayment_id;

    IF (v_already_reversed + p_quantity) > v_repay_event.quantity THEN
        RAISE EXCEPTION 'OVER_REVERSAL_ERROR: Reversal quantity % exceeds unreversed repayment quantity %',
            p_quantity, (v_repay_event.quantity - v_already_reversed)
            USING ERRCODE = 'check_violation';
    END IF;

    IF p_quantity > v_liability.repaid_quantity THEN
        RAISE EXCEPTION 'OVER_REVERSAL_ERROR: Reversal quantity % exceeds total recorded repayments on liability %',
            p_quantity, v_liability.repaid_quantity
            USING ERRCODE = 'check_violation';
    END IF;

    v_new_repaid := v_liability.repaid_quantity - p_quantity;
    v_new_status := CASE WHEN v_new_repaid = 0 THEN 'OUTSTANDING' ELSE 'PARTIAL' END;

    -- 6. Insert Reversal Movement Event
    INSERT INTO inventory_events (
        month_id, event_date, event_type, commodity, quantity, unit,
        borrowing_event_id, reversal_of_event_id, notes
    ) VALUES (
        p_reversal_month_id, p_event_date, 'REPAYMENT_REVERSAL', v_repay_event.commodity, p_quantity, v_repay_event.unit,
        v_repay_event.borrowing_event_id, p_target_repayment_id, p_notes
    ) RETURNING id INTO v_reversal_event_id;

    -- 7. Update Liability Cache
    UPDATE borrowed_stock_liabilities SET
        repaid_quantity = v_new_repaid,
        status = v_new_status,
        updated_at = CURRENT_TIMESTAMP
    WHERE id = v_liability.id;

    -- 8. Audit Log
    INSERT INTO audit_logs (
        owner_user_id, actor_user_id, actor_identity_source,
        action, entity_type, entity_id, details
    ) VALUES (
        v_owner_id, p_actor_id, 'APPLICATION_ATTESTED',
        'REPAYMENT_REVERSAL_RECORDED', 'inventory_events', v_reversal_event_id,
        jsonb_build_object(
            'target_repayment_id', p_target_repayment_id,
            'reversed_quantity', p_quantity,
            'new_repaid_balance', v_new_repaid,
            'reversal_month_id', p_reversal_month_id,
            'originating_month_id', v_origin_month_id
        )
    );

    RETURN v_reversal_event_id;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp;

-- Record Physical Adjustment (Stock Surplus/Deficit, Spoilage, Damage, Write-Off)
-- Preserves physical stock conservation and does NOT modify third-party borrowed liabilities.
CREATE OR REPLACE FUNCTION fn_record_physical_adjustment(
    p_month_id INTEGER,
    p_event_date DATE,
    p_commodity VARCHAR,
    p_quantity NUMERIC,
    p_unit VARCHAR,
    p_incident_type VARCHAR,
    p_reason TEXT,
    p_actor_id INTEGER
) RETURNS INTEGER AS $$
DECLARE
    v_month RECORD;
    v_incident_id INTEGER;
    v_event_id INTEGER;
    v_start_date DATE;
    v_end_date DATE;
BEGIN
    -- 1. Validate Month exists and is in DRAFT status
    SELECT * INTO v_month FROM months WHERE id = p_month_id FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'MONTH_NOT_FOUND: Month ID % does not exist', p_month_id
            USING ERRCODE = 'foreign_key_violation';
    END IF;

    IF v_month.deleted_at IS NOT NULL THEN
        RAISE EXCEPTION 'CANNOT_ADJUST_DELETED_MONTH: Month ID % is soft-deleted', p_month_id
            USING ERRCODE = 'check_violation';
    END IF;

    IF v_month.status <> 'DRAFT' THEN
        RAISE EXCEPTION 'MONTH_NOT_DRAFT: Physical adjustments can only be recorded for DRAFT months; month % is %',
            p_month_id, v_month.status
            USING ERRCODE = 'check_violation';
    END IF;

    -- 2. Validate Event Date is within Month calendar boundaries
    v_start_date := MAKE_DATE(v_month.year, v_month.month, 1);
    v_end_date := (DATE_TRUNC('month', v_start_date) + INTERVAL '1 month - 1 day')::DATE;
    IF p_event_date < v_start_date OR p_event_date > v_end_date THEN
        RAISE EXCEPTION 'DATE_OUT_OF_RANGE: Event date % is outside month boundaries (% to %)',
            p_event_date, v_start_date, v_end_date
            USING ERRCODE = 'check_violation';
    END IF;

    -- 3. Validate Commodity, Unit, Non-Zero Quantity, and Integer constraints
    IF p_commodity NOT IN ('rice', 'dal', 'oil', 'salt') THEN
        RAISE EXCEPTION 'INVALID_COMMODITY: Commodity % is not an approved stock commodity', p_commodity
            USING ERRCODE = 'check_violation';
    END IF;

    IF p_quantity IS NULL OR p_quantity = 0 THEN
        RAISE EXCEPTION 'INVALID_QUANTITY: Adjustment quantity cannot be null or zero'
            USING ERRCODE = 'check_violation';
    END IF;

    IF p_commodity = 'oil' AND p_unit <> 'ml' THEN
        RAISE EXCEPTION 'INVALID_UNIT: Commodity oil must use unit ml'
            USING ERRCODE = 'check_violation';
    ELSIF p_commodity IN ('rice', 'dal', 'salt') AND p_unit <> 'kg' THEN
        RAISE EXCEPTION 'INVALID_UNIT: Dry ration commodity % must use unit kg', p_commodity
            USING ERRCODE = 'check_violation';
    END IF;

    IF p_commodity = 'oil' AND p_quantity <> ROUND(p_quantity) THEN
        RAISE EXCEPTION 'FRACTIONAL_UNIT_PROHIBITED: Commodity oil requires integer whole units'
            USING ERRCODE = 'check_violation';
    END IF;

    -- 4. Validate Reason and Incident Type
    IF p_reason IS NULL OR TRIM(p_reason) = '' THEN
        RAISE EXCEPTION 'REASON_REQUIRED: A detailed operational reason is required for physical adjustments'
            USING ERRCODE = 'check_violation';
    END IF;

    IF p_incident_type NOT IN ('PHYSICAL_ADJUSTMENT', 'STOCK_DEFICIT', 'MEAL_OMISSION', 'EMERGENCY_CLOSURE', 'OTHER') THEN
        RAISE EXCEPTION 'INVALID_INCIDENT_TYPE: Incident type % is not allowed for physical adjustments', p_incident_type
            USING ERRCODE = 'check_violation';
    END IF;

    -- 5. Record Operational Incident
    INSERT INTO operational_incidents (
        month_id, incident_date, incident_type, commodity, reason, recorded_by
    ) VALUES (
        p_month_id, p_event_date, p_incident_type, p_commodity, p_reason, p_actor_id
    ) RETURNING id INTO v_incident_id;

    -- 6. Record Inventory Event (signed quantity, preserves stock conservation)
    INSERT INTO inventory_events (
        month_id, event_date, event_type, commodity, quantity, unit,
        incident_id, notes
    ) VALUES (
        p_month_id, p_event_date, 'PHYSICAL_ADJUSTMENT', p_commodity, p_quantity, p_unit,
        v_incident_id, p_reason
    ) RETURNING id INTO v_event_id;

    -- 7. Audit Log atomically (third-party borrowed_stock_liabilities remain unchanged)
    INSERT INTO audit_logs (
        owner_user_id, actor_user_id, actor_identity_source,
        action, entity_type, entity_id, details
    ) VALUES (
        v_month.user_id, p_actor_id, 'APPLICATION_ATTESTED',
        'PHYSICAL_ADJUSTMENT_RECORDED', 'inventory_events', v_event_id,
        jsonb_build_object(
            'commodity', p_commodity,
            'quantity', p_quantity,
            'unit', p_unit,
            'direction', CASE WHEN p_quantity > 0 THEN 'SURPLUS_GAIN' ELSE 'DEFICIT_LOSS' END,
            'incident_id', v_incident_id,
            'reason', p_reason,
            'month_id', p_month_id
        )
    );

    RETURN v_event_id;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp;

-- ----------------------------------------------------------------------------
-- 17. PRIVILEGE HARDENING & SCHEMA SECURITY
-- ----------------------------------------------------------------------------
-- NOTE ON DATABASE OWNER / SUPERUSER TRUST BOUNDARY:
-- In PostgreSQL, database superusers and object owners bypass table-level REVOKE 
-- grants and Row Level Security (RLS) by design. If an application connects using 
-- a superuser role (e.g., 'postgres'), discretionary access control (GRANT/REVOKE) 
-- cannot prevent direct table mutations. To prevent privilege escalation and ensure
-- strict separation of concerns, all privileged procedures, helper functions, and
-- trigger functions are owned by a dedicated, non-login, non-superuser role
-- ('billing_func_owner') rather than the cluster superuser ('postgres').
-- 17A. DEDICATED LEAST-PRIVILEGE FUNCTION OWNER
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'billing_func_owner') THEN
        CREATE ROLE billing_func_owner WITH NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
    END IF;
END $$;

-- Handle PostgreSQL schema CREATE requirement for ownership transfer:
-- 1. Grant USAGE and temporary CREATE on containing schema public
GRANT USAGE ON SCHEMA public TO billing_func_owner;
GRANT CREATE ON SCHEMA public TO billing_func_owner;

-- 2. Transfer ownership of all helper functions, trigger functions, and procedures
ALTER FUNCTION fn_compute_issue_fingerprint(DATE, VARCHAR, INTEGER, INTEGER, INTEGER, INTEGER, INTEGER, INTEGER) OWNER TO billing_func_owner;
ALTER FUNCTION fn_validate_rate_snapshot(JSONB) OWNER TO billing_func_owner;

ALTER FUNCTION enforce_child_record_lifecycle() OWNER TO billing_func_owner;
ALTER FUNCTION enforce_parent_month_lifecycle() OWNER TO billing_func_owner;
ALTER FUNCTION enforce_daily_record_issue_freshness() OWNER TO billing_func_owner;
ALTER FUNCTION enforce_inventory_events_append_only() OWNER TO billing_func_owner;
ALTER FUNCTION enforce_audit_logs_immutability() OWNER TO billing_func_owner;

ALTER FUNCTION fn_validate_month_for_submission(INTEGER) OWNER TO billing_func_owner;
ALTER FUNCTION fn_submit_month(INTEGER, INTEGER) OWNER TO billing_func_owner;
ALTER FUNCTION fn_retract_month(INTEGER, INTEGER, TEXT) OWNER TO billing_func_owner;
ALTER FUNCTION fn_finalize_month(INTEGER, INTEGER) OWNER TO billing_func_owner;
ALTER FUNCTION fn_record_borrowed_inflow(INTEGER, DATE, VARCHAR, NUMERIC, VARCHAR, VARCHAR, TEXT, INTEGER) OWNER TO billing_func_owner;
ALTER FUNCTION fn_record_borrowed_repayment(INTEGER, DATE, INTEGER, NUMERIC, VARCHAR, TEXT, INTEGER) OWNER TO billing_func_owner;
ALTER FUNCTION fn_record_repayment_reversal(INTEGER, DATE, INTEGER, NUMERIC, TEXT, INTEGER) OWNER TO billing_func_owner;
ALTER FUNCTION fn_record_physical_adjustment(INTEGER, DATE, VARCHAR, NUMERIC, VARCHAR, VARCHAR, TEXT, INTEGER) OWNER TO billing_func_owner;

-- 3. Revoke temporary CREATE immediately afterward. Role retains USAGE only.
REVOKE CREATE ON SCHEMA public FROM billing_func_owner;

-- 17B. LEAST-PRIVILEGE GRANTS FOR billing_func_owner
-- Read-only grants on application baseline tables required during validation & fingerprint checks
GRANT SELECT ON months, daily_records, schedules, schedule_days, form_1_rates, form_2_rates, holidays TO billing_func_owner;

-- Column-level UPDATE privilege on months strictly limited to lifecycle metadata
GRANT UPDATE (status, submitted_at, retracted_at, locked_at) ON months TO billing_func_owner;

-- Operational incidents: SELECT and INSERT only
GRANT SELECT, INSERT ON operational_incidents TO billing_func_owner;

-- Inventory events: SELECT and INSERT only (append-only ledger)
GRANT SELECT, INSERT ON inventory_events TO billing_func_owner;

-- Borrowed stock liabilities: SELECT, INSERT, and column-level UPDATE on balance/status/updated_at
GRANT SELECT, INSERT ON borrowed_stock_liabilities TO billing_func_owner;
GRANT UPDATE (repaid_quantity, status, updated_at) ON borrowed_stock_liabilities TO billing_func_owner;

-- Audit logs: INSERT ONLY (Zero SELECT, UPDATE, DELETE, or TRUNCATE)
GRANT INSERT ON audit_logs TO billing_func_owner;

-- Sequence USAGE grants for SERIAL ID generation
GRANT USAGE, SELECT ON SEQUENCE audit_logs_id_seq TO billing_func_owner;
GRANT USAGE, SELECT ON SEQUENCE inventory_events_id_seq TO billing_func_owner;
GRANT USAGE, SELECT ON SEQUENCE borrowed_stock_liabilities_id_seq TO billing_func_owner;
GRANT USAGE, SELECT ON SEQUENCE operational_incidents_id_seq TO billing_func_owner;

-- Runtime EXECUTE grants on trigger and helper functions called in function context
GRANT EXECUTE ON FUNCTION fn_compute_issue_fingerprint(DATE, VARCHAR, INTEGER, INTEGER, INTEGER, INTEGER, INTEGER, INTEGER) TO billing_func_owner;
GRANT EXECUTE ON FUNCTION fn_validate_rate_snapshot(JSONB) TO billing_func_owner;
GRANT EXECUTE ON FUNCTION fn_validate_month_for_submission(INTEGER) TO billing_func_owner;
GRANT EXECUTE ON FUNCTION enforce_child_record_lifecycle() TO billing_func_owner;
GRANT EXECUTE ON FUNCTION enforce_parent_month_lifecycle() TO billing_func_owner;
GRANT EXECUTE ON FUNCTION enforce_daily_record_issue_freshness() TO billing_func_owner;
GRANT EXECUTE ON FUNCTION enforce_inventory_events_append_only() TO billing_func_owner;
GRANT EXECUTE ON FUNCTION enforce_audit_logs_immutability() TO billing_func_owner;

-- 17C. PUBLIC SCHEMA & ROUTINE EXECUTION HARDENING
-- Revoke object creation privileges on public schema from untrusted roles
REVOKE CREATE ON SCHEMA public FROM PUBLIC;

-- Explicitly revoke execution privileges from PUBLIC on all privileged SECURITY DEFINER procedures and functions
REVOKE EXECUTE ON FUNCTION fn_validate_month_for_submission(INTEGER) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION fn_submit_month(INTEGER, INTEGER) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION fn_retract_month(INTEGER, INTEGER, TEXT) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION fn_finalize_month(INTEGER, INTEGER) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION fn_record_borrowed_inflow(INTEGER, DATE, VARCHAR, NUMERIC, VARCHAR, VARCHAR, TEXT, INTEGER) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION fn_record_borrowed_repayment(INTEGER, DATE, INTEGER, NUMERIC, VARCHAR, TEXT, INTEGER) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION fn_record_repayment_reversal(INTEGER, DATE, INTEGER, NUMERIC, TEXT, INTEGER) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION fn_record_physical_adjustment(INTEGER, DATE, VARCHAR, NUMERIC, VARCHAR, VARCHAR, TEXT, INTEGER) FROM PUBLIC;

-- 17D. APPLICATION ROLE (app_user) DISCRETIONARY ACCESS CONTROL
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
        REVOKE CREATE ON SCHEMA public FROM app_user;
        
        -- Prevent role escalation: ensure app_user is not granted billing_func_owner
        IF EXISTS (
            SELECT 1 FROM pg_auth_members m
            JOIN pg_roles r_member ON m.member = r_member.oid
            JOIN pg_roles r_role ON m.roleid = r_role.oid
            WHERE r_member.rolname = 'app_user' AND r_role.rolname = 'billing_func_owner'
        ) THEN
            REVOKE billing_func_owner FROM app_user;
        END IF;

        -- Audit logs table & sequence protection (explicit TRUNCATE revocation included)
        REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON audit_logs FROM app_user;
        GRANT SELECT ON audit_logs TO app_user;
        REVOKE ALL ON SEQUENCE audit_logs_id_seq FROM app_user;
        
        -- Inventory events table & sequence protection
        REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON inventory_events FROM app_user;
        GRANT SELECT ON inventory_events TO app_user;
        REVOKE ALL ON SEQUENCE inventory_events_id_seq FROM app_user;
        
        -- Borrowed stock liabilities table & sequence protection
        REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON borrowed_stock_liabilities FROM app_user;
        GRANT SELECT ON borrowed_stock_liabilities TO app_user;
        REVOKE ALL ON SEQUENCE borrowed_stock_liabilities_id_seq FROM app_user;
        
        -- Operational incidents sequence protection
        REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON operational_incidents FROM app_user;
        GRANT SELECT ON operational_incidents TO app_user;
        REVOKE ALL ON SEQUENCE operational_incidents_id_seq FROM app_user;
        
        -- Reconciliation View: Grant SELECT to app_user (Resolves Audit Finding)
        GRANT SELECT ON v_borrowed_liability_reconciliation TO app_user;

        -- Execution grants for trusted SECURITY DEFINER procedures to app_user only
        GRANT EXECUTE ON FUNCTION fn_validate_month_for_submission(INTEGER) TO app_user;
        GRANT EXECUTE ON FUNCTION fn_submit_month(INTEGER, INTEGER) TO app_user;
        GRANT EXECUTE ON FUNCTION fn_retract_month(INTEGER, INTEGER, TEXT) TO app_user;
        GRANT EXECUTE ON FUNCTION fn_finalize_month(INTEGER, INTEGER) TO app_user;
        GRANT EXECUTE ON FUNCTION fn_record_borrowed_inflow(INTEGER, DATE, VARCHAR, NUMERIC, VARCHAR, VARCHAR, TEXT, INTEGER) TO app_user;
        GRANT EXECUTE ON FUNCTION fn_record_borrowed_repayment(INTEGER, DATE, INTEGER, NUMERIC, VARCHAR, TEXT, INTEGER) TO app_user;
        GRANT EXECUTE ON FUNCTION fn_record_repayment_reversal(INTEGER, DATE, INTEGER, NUMERIC, TEXT, INTEGER) TO app_user;
        GRANT EXECUTE ON FUNCTION fn_record_physical_adjustment(INTEGER, DATE, VARCHAR, NUMERIC, VARCHAR, VARCHAR, TEXT, INTEGER) TO app_user;
    END IF;
END $$;

COMMIT;
-- ============================================================================
-- End of Migration: milestone7a_lifecycle_and_inventory.sql
-- ============================================================================
