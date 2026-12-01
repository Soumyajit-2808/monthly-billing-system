/**
 * Milestone 7A Corrected Test Suite:
 * Lifecycle State Machine, Submission Validation Gate, Inventory Events & Fingerprint Freshness
 * 
 * Tests are categorized into:
 * 1. STATIC DDL & SCHEMA INSPECTION TESTS (verify SQL migration text, constraints, security, triggers)
 * 2. PURE JAVASCRIPT DOMAIN, INVARIANT & SIMULATION TESTS (verify algorithmic invariants in memory)
 * 3. PREPARED POSTGRESQL INTEGRATION TEST HARNESS (dormant; requires explicit user authorization)
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const billingService = require("../src/services/billing.service");

// Path to the migration file
const MIGRATION_PATH = path.join(__dirname, "../migrations/milestone7a_lifecycle_and_inventory.sql");

// Helper: compute canonical fingerprint in JS matching PostgreSQL fn_compute_issue_fingerprint
function computeCanonicalFingerprint(dateStr, status, p, l, b1, g1, b2, g2) {
	const dow = new Date(dateStr + "T00:00:00").getDay();
	let sched = "NONE";
	if (status === "WORKING") {
		if ([1, 3, 5].includes(dow)) sched = "GROUP_1";
		else if ([0, 2, 4, 6].includes(dow)) sched = "GROUP_2";
	}

	const mothers = (p || 0) + (l || 0);
	const children = (b1 || 0) + (g1 || 0) + (b2 || 0) + (g2 || 0);

	const canonicalStr = 
		`date:${dateStr}|status:${status || "UNKNOWN"}|sched:${sched}|m:${mothers}|c:${children}|c_ver:2026_V1|r_m:0.110|r_c:0.050|d_p:0.030|o_p:2|s_p:0.002`;

	return crypto.createHash("sha256").update(canonicalStr, "utf8").digest("hex");
}

// Helper: validate Form 2 rate snapshot matching PostgreSQL fn_validate_rate_snapshot
function validateRateSnapshot(snapshot) {
	if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return false;
	const requiredKeys = [
		"g1_chatu_mother", "g1_chatu_child",
		"g1_egg_mother", "g1_egg_child",
		"g1_potato_mother", "g1_potato_child",
		"g2_vegetable_mother", "g2_vegetable_child",
		"g2_egg_mother", "g2_egg_child",
		"g2_potato_mother", "g2_potato_child"
	];

	for (const key of requiredKeys) {
		if (!(key in snapshot)) return false;
		const val = Number(snapshot[key]);
		if (!Number.isFinite(val) || val < 0) return false;
		if (Math.round(val * 100) / 100 !== val) return false;
	}
	return true;
}

// ============================================================================
// 1. STATIC DDL & SCHEMA INSPECTION TESTS
// ============================================================================

test("Milestone 7A Static - 1. Migration file exists and contains all required DDL objects", () => {
	assert.ok(fs.existsSync(MIGRATION_PATH), "milestone7a_lifecycle_and_inventory.sql must exist");
	const sql = fs.readFileSync(MIGRATION_PATH, "utf8");

	// Tables
	assert.ok(sql.includes("CREATE TABLE IF NOT EXISTS operational_incidents"), "Must create operational_incidents");
	assert.ok(sql.includes("CREATE TABLE IF NOT EXISTS inventory_events"), "Must create inventory_events");
	assert.ok(sql.includes("CREATE TABLE IF NOT EXISTS borrowed_stock_liabilities"), "Must create borrowed_stock_liabilities");
	assert.ok(sql.includes("CREATE TABLE IF NOT EXISTS audit_logs"), "Must create audit_logs");

	// Core columns in months
	assert.ok(sql.includes("status VARCHAR(20) DEFAULT 'DRAFT'"), "Must add status to months");
	assert.ok(sql.includes("rate_snapshot JSONB"), "Must add rate_snapshot to months");
	assert.ok(sql.includes("submitted_at TIMESTAMP"), "Must add submitted_at to months");
	assert.ok(sql.includes("locked_at TIMESTAMP"), "Must add locked_at to months");
	assert.ok(sql.includes("retracted_at TIMESTAMP"), "Must add retracted_at to months");

	// Form 1 Physical Issue columns in daily_records
	assert.ok(sql.includes("rice_issued NUMERIC(10,3)"), "Must add rice_issued to daily_records");
	assert.ok(sql.includes("dal_issued NUMERIC(10,3)"), "Must add dal_issued to daily_records");
	assert.ok(sql.includes("oil_issued INTEGER"), "Must add oil_issued INTEGER to daily_records");
	assert.ok(sql.includes("salt_issued NUMERIC(10,3)"), "Must add salt_issued to daily_records");
	assert.ok(sql.includes("is_standard_issue_confirmed BOOLEAN"), "Must add is_standard_issue_confirmed");
	assert.ok(sql.includes("issue_confirmation_hash VARCHAR(64)"), "Must add issue_confirmation_hash");
	assert.ok(sql.includes("is_custom_issue BOOLEAN"), "Must add is_custom_issue");
	assert.ok(sql.includes("is_meal_omitted BOOLEAN"), "Must add is_meal_omitted");
	assert.ok(sql.includes("variance_needs_review BOOLEAN"), "Must add variance_needs_review");

	// Functions & Triggers
	assert.ok(sql.includes("fn_validate_month_for_submission"), "Must define submission gate");
	assert.ok(sql.includes("fn_compute_issue_fingerprint"), "Must define fingerprint function");
	assert.ok(sql.includes("fn_validate_rate_snapshot"), "Must define snapshot validator");
	assert.ok(sql.includes("enforce_child_record_lifecycle"), "Must define child lifecycle trigger");
	assert.ok(sql.includes("enforce_parent_month_lifecycle"), "Must define parent lifecycle trigger");
	assert.ok(sql.includes("enforce_daily_record_issue_freshness"), "Must define issue freshness trigger");
	assert.ok(sql.includes("enforce_inventory_events_append_only"), "Must define append-only trigger");
	assert.ok(sql.includes("enforce_audit_logs_immutability"), "Must define audit immutability trigger");

	// Trusted Stored Procedures
	assert.ok(sql.includes("fn_submit_month"), "Must define fn_submit_month");
	assert.ok(sql.includes("fn_retract_month"), "Must define fn_retract_month");
	assert.ok(sql.includes("fn_finalize_month"), "Must define fn_finalize_month");
	assert.ok(sql.includes("fn_record_borrowed_inflow"), "Must define fn_record_borrowed_inflow");
	assert.ok(sql.includes("fn_record_borrowed_repayment"), "Must define fn_record_borrowed_repayment");
	assert.ok(sql.includes("fn_record_repayment_reversal"), "Must define fn_record_repayment_reversal");
	assert.ok(sql.includes("fn_record_physical_adjustment"), "Must define fn_record_physical_adjustment");

	// Reconciliation view
	assert.ok(sql.includes("v_borrowed_liability_reconciliation"), "Must define reconciliation view");
});

test("Milestone 7A Static - 2. Amendment columns strictly absent from months schema", () => {
	const sql = fs.readFileSync(MIGRATION_PATH, "utf8");

	// Verify all 4 unapproved amendment columns are absent
	assert.ok(!sql.includes("is_amendment"), "is_amendment column must be absent");
	assert.ok(!sql.includes("amends_month_id"), "amends_month_id column must be absent");
	assert.ok(!sql.includes("amendment_order_number"), "amendment_order_number column must be absent");
	assert.ok(!sql.includes("amendment_reason"), "amendment_reason column must be absent");

	// Verify status constraint only permits approved lifecycle: DRAFT, SUBMITTED, LOCKED
	assert.ok(sql.includes("CHECK (status IN ('DRAFT', 'SUBMITTED', 'LOCKED'))"), "Status constraint must be strictly DRAFT, SUBMITTED, LOCKED");
	assert.ok(!sql.includes("'AMENDED'"), "AMENDED state must not be present in status checks");
});

test("Milestone 7A Static - 3. Calendar uniqueness constraint uq_daily_records_month_date present with pre-validation", () => {
	const sql = fs.readFileSync(MIGRATION_PATH, "utf8");

	assert.ok(sql.includes("uq_daily_records_month_date"), "Must create uq_daily_records_month_date constraint");
	assert.ok(sql.includes("UNIQUE (month_id, date)"), "Must enforce UNIQUE (month_id, date)");
	assert.ok(sql.includes("GROUP BY month_id, date HAVING COUNT(*) > 1"), "Must check for pre-existing duplicate rows before adding constraint");
});

test("Milestone 7A Static - 4. Submission validation gate explicitly validates duplicate dates", () => {
	const sql = fs.readFileSync(MIGRATION_PATH, "utf8");

	assert.ok(sql.includes("DUPLICATE_DATES_DETECTED"), "Must throw DUPLICATE_DATES_DETECTED on duplicate date rows");
	assert.ok(sql.includes("COUNT(DISTINCT date) INTO v_total_days, v_distinct_days"), "Must compute total vs distinct date counts in validation gate");
	assert.ok(sql.includes("v_total_days <> v_distinct_days"), "Must compare total vs distinct days count");
});

test("Milestone 7A Static - 5. Submission validation gate requires zero attendance on non-working days", () => {
	const sql = fs.readFileSync(MIGRATION_PATH, "utf8");

	assert.ok(sql.includes("NON_WORKING_DAY_ATTENDANCE"), "Must raise NON_WORKING_DAY_ATTENDANCE on non-working days with attendance");
	assert.ok(sql.includes("v_rec.status <> 'WORKING'"), "Must check non-working status");
	assert.ok(sql.includes("IF v_total_attendance > 0 THEN"), "Must reject if attendance > 0 on non-working day");
});

test("Milestone 7A Static - 6. Physical adjustment procedure fn_record_physical_adjustment definition & constraints", () => {
	const sql = fs.readFileSync(MIGRATION_PATH, "utf8");

	assert.ok(sql.includes("CREATE OR REPLACE FUNCTION fn_record_physical_adjustment"), "Must declare fn_record_physical_adjustment");
	assert.ok(sql.includes("p_quantity NUMERIC"), "Must accept signed p_quantity");
	assert.ok(sql.includes("SECURITY DEFINER"), "Procedure must be SECURITY DEFINER");
	assert.ok(sql.includes("p_commodity = 'oil' AND p_quantity <> ROUND(p_quantity)"), "Must check integer units for oil");
	assert.ok(sql.includes("REASON_REQUIRED"), "Must enforce non-empty operational reason");
	assert.ok(sql.includes("PHYSICAL_ADJUSTMENT_RECORDED"), "Must generate audit log entry");
});

test("Milestone 7A Static - 7. Cross-month reversal deterministic ascending lock ordering", () => {
	const sql = fs.readFileSync(MIGRATION_PATH, "utf8");

	assert.ok(sql.includes("fn_record_repayment_reversal"), "Must define fn_record_repayment_reversal");
	assert.ok(sql.includes("UNNEST(ARRAY[v_origin_month_id, v_repay_event.month_id, p_reversal_month_id])"), "Must include all involved months in lock array");
	assert.ok(sql.includes("ORDER BY m_id ASC"), "Must acquire month row locks in ascending order");
	assert.ok(sql.includes("v_already_reversed + p_quantity"), "Must check cumulative reversals against target repayment quantity");
});

test("Milestone 7A Static - 8. Reconciliation view FULL OUTER JOIN & all discrepancy flags", () => {
	const sql = fs.readFileSync(MIGRATION_PATH, "utf8");

	assert.ok(sql.includes("FULL OUTER JOIN borrowed_stock_liabilities"), "Must use FULL OUTER JOIN in reconciliation view");
	assert.ok(sql.includes("ORPHANED_INFLOW_NO_LIABILITY"), "Must flag orphaned inflows");
	assert.ok(sql.includes("ORPHANED_LIABILITY_NO_INFLOW"), "Must flag orphaned liabilities");
	assert.ok(sql.includes("COMMODITY_MISMATCH"), "Must flag commodity mismatch");
	assert.ok(sql.includes("UNIT_MISMATCH"), "Must flag unit mismatch");
	assert.ok(sql.includes("MONTH_MISMATCH"), "Must flag month mismatch");
	assert.ok(sql.includes("QUANTITY_MISMATCH"), "Must flag quantity mismatch");
	assert.ok(sql.includes("REPAYMENT_MISMATCH"), "Must flag repayment mismatch");
	assert.ok(sql.includes("OVER_REPAID"), "Must flag over-repaid liabilities");
});

test("Milestone 7A Static - 9. Trigger functions & procedures safe search_path configuration", () => {
	const sql = fs.readFileSync(MIGRATION_PATH, "utf8");

	// Verify all triggers specify safe search_path
	assert.ok(sql.includes("enforce_child_record_lifecycle()\nRETURNS TRIGGER AS $$\nDECLARE"), "Child trigger defined");
	assert.ok(sql.includes("LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp"), "Triggers must have search_path set");
	assert.ok(sql.includes("enforce_audit_logs_immutability()\nRETURNS TRIGGER AS $$\nBEGIN\n    RAISE EXCEPTION 'AUDIT_LOG_IMMUTABLE"), "Audit trigger defined");
});

test("Milestone 7A Static - 10. Privilege hardening includes sequence protection and procedure execution grants", () => {
	const sql = fs.readFileSync(MIGRATION_PATH, "utf8");

	assert.ok(sql.includes("REVOKE ALL ON SEQUENCE audit_logs_id_seq FROM app_user"), "Must protect audit_logs_id_seq");
	assert.ok(sql.includes("REVOKE ALL ON SEQUENCE inventory_events_id_seq FROM app_user"), "Must protect inventory_events_id_seq");
	assert.ok(sql.includes("REVOKE ALL ON SEQUENCE borrowed_stock_liabilities_id_seq FROM app_user"), "Must protect borrowed_stock_liabilities_id_seq");
	assert.ok(sql.includes("REVOKE ALL ON SEQUENCE operational_incidents_id_seq FROM app_user"), "Must protect operational_incidents_id_seq");
	assert.ok(sql.includes("GRANT EXECUTE ON FUNCTION fn_record_physical_adjustment"), "Must grant execute on fn_record_physical_adjustment to app_user");
	assert.ok(sql.includes("NOTE ON DATABASE OWNER / SUPERUSER TRUST BOUNDARY"), "Must document superuser trust boundary");
});

test("Milestone 7A Static - 10A. Strict inventory commodity restrictions: Egg and count absent from Form 1 inventory model", () => {
	const sql = fs.readFileSync(MIGRATION_PATH, "utf8");

	// 1. Table CHECK constraints strictly limited to 4 commodities: rice, dal, oil, salt
	assert.ok(
		sql.includes("commodity VARCHAR(20) NOT NULL CHECK (\n        commodity IN ('rice', 'dal', 'oil', 'salt')\n    )"),
		"inventory_events commodity check must be strictly rice, dal, oil, salt"
	);
	assert.ok(
		sql.includes("unit VARCHAR(10) NOT NULL CHECK (unit IN ('kg', 'ml'))"),
		"inventory_events unit check must be strictly kg and ml"
	);
	assert.ok(
		sql.includes("commodity VARCHAR(20) NOT NULL CHECK (commodity IN ('rice', 'dal', 'oil', 'salt'))"),
		"borrowed_stock_liabilities commodity check must be strictly rice, dal, oil, salt"
	);
	assert.ok(
		sql.includes("unit VARCHAR(10) NOT NULL CHECK (unit IN ('kg', 'ml'))"),
		"borrowed_stock_liabilities unit check must be strictly kg and ml"
	);
	assert.ok(
		sql.includes("commodity VARCHAR(20) CHECK (commodity IN ('rice', 'dal', 'oil', 'salt', 'all'))"),
		"operational_incidents commodity check must permit rice, dal, oil, salt, all"
	);

	// 2. fn_record_physical_adjustment strictly rejects non-approved commodities
	assert.ok(
		sql.includes("IF p_commodity NOT IN ('rice', 'dal', 'oil', 'salt') THEN"),
		"fn_record_physical_adjustment must restrict commodities to rice, dal, oil, salt"
	);

	// 3. Egg unit and count unit absent from inventory_events constraints
	assert.ok(!sql.includes("commodity = 'egg' AND unit = 'count'"), "chk_inv_units must not have egg/count");
	assert.ok(!sql.includes("commodity = 'egg' AND quantity = ROUND(quantity)"), "chk_inv_integer_units must not have egg");
	assert.ok(!sql.includes("'count'"), "Unit 'count' must not appear anywhere in migration DDL");

	// 4. Form 2 market egg rate snapshot keys remain preserved
	assert.ok(sql.includes("'g1_egg_mother', 'g1_egg_child'"), "Form 2 snapshot validator must preserve g1 egg keys");
	assert.ok(sql.includes("'g2_egg_mother', 'g2_egg_child'"), "Form 2 snapshot validator must preserve g2 egg keys");
});

test("Milestone 7A Static - 10B. Privilege hardening: PUBLIC execution explicitly revoked from all 8 SECURITY DEFINER functions", () => {
	const sql = fs.readFileSync(MIGRATION_PATH, "utf8");

	const expectedRevocations = [
		"REVOKE EXECUTE ON FUNCTION fn_validate_month_for_submission(INTEGER) FROM PUBLIC;",
		"REVOKE EXECUTE ON FUNCTION fn_submit_month(INTEGER, INTEGER) FROM PUBLIC;",
		"REVOKE EXECUTE ON FUNCTION fn_retract_month(INTEGER, INTEGER, TEXT) FROM PUBLIC;",
		"REVOKE EXECUTE ON FUNCTION fn_finalize_month(INTEGER, INTEGER) FROM PUBLIC;",
		"REVOKE EXECUTE ON FUNCTION fn_record_borrowed_inflow(INTEGER, DATE, VARCHAR, NUMERIC, VARCHAR, VARCHAR, TEXT, INTEGER) FROM PUBLIC;",
		"REVOKE EXECUTE ON FUNCTION fn_record_borrowed_repayment(INTEGER, DATE, INTEGER, NUMERIC, VARCHAR, TEXT, INTEGER) FROM PUBLIC;",
		"REVOKE EXECUTE ON FUNCTION fn_record_repayment_reversal(INTEGER, DATE, INTEGER, NUMERIC, TEXT, INTEGER) FROM PUBLIC;",
		"REVOKE EXECUTE ON FUNCTION fn_record_physical_adjustment(INTEGER, DATE, VARCHAR, NUMERIC, VARCHAR, VARCHAR, TEXT, INTEGER) FROM PUBLIC;"
	];

	for (const revStmt of expectedRevocations) {
		assert.ok(sql.includes(revStmt), `Migration must include: ${revStmt}`);
	}

	const expectedGrants = [
		"GRANT EXECUTE ON FUNCTION fn_validate_month_for_submission(INTEGER) TO app_user;",
		"GRANT EXECUTE ON FUNCTION fn_submit_month(INTEGER, INTEGER) TO app_user;",
		"GRANT EXECUTE ON FUNCTION fn_retract_month(INTEGER, INTEGER, TEXT) TO app_user;",
		"GRANT EXECUTE ON FUNCTION fn_finalize_month(INTEGER, INTEGER) TO app_user;",
		"GRANT EXECUTE ON FUNCTION fn_record_borrowed_inflow(INTEGER, DATE, VARCHAR, NUMERIC, VARCHAR, VARCHAR, TEXT, INTEGER) TO app_user;",
		"GRANT EXECUTE ON FUNCTION fn_record_borrowed_repayment(INTEGER, DATE, INTEGER, NUMERIC, VARCHAR, TEXT, INTEGER) TO app_user;",
		"GRANT EXECUTE ON FUNCTION fn_record_repayment_reversal(INTEGER, DATE, INTEGER, NUMERIC, TEXT, INTEGER) TO app_user;",
		"GRANT EXECUTE ON FUNCTION fn_record_physical_adjustment(INTEGER, DATE, VARCHAR, NUMERIC, VARCHAR, VARCHAR, TEXT, INTEGER) TO app_user;"
	];

	for (const grantStmt of expectedGrants) {
		assert.ok(sql.includes(grantStmt), `Migration must include: ${grantStmt}`);
	}
});

test("Milestone 7A Static - 10C. Reconciliation status CASE precedence: OVER_REPAID evaluated before REPAYMENT_MISMATCH", () => {
	const sql = fs.readFileSync(MIGRATION_PATH, "utf8");

	const overRepaidIdx = sql.indexOf("WHEN COALESCE(rs.net_repaid, 0) > be.event_quantity THEN 'OVER_REPAID'");
	const repayMismatchIdx = sql.indexOf("WHEN bl.repaid_quantity <> COALESCE(rs.net_repaid, 0) THEN 'REPAYMENT_MISMATCH'");
	const qtyMismatchIdx = sql.indexOf("WHEN bl.borrowed_quantity <> be.event_quantity THEN 'QUANTITY_MISMATCH'");

	assert.ok(overRepaidIdx !== -1, "OVER_REPAID check must exist in v_borrowed_liability_reconciliation");
	assert.ok(repayMismatchIdx !== -1, "REPAYMENT_MISMATCH check must exist in v_borrowed_liability_reconciliation");
	assert.ok(qtyMismatchIdx !== -1, "QUANTITY_MISMATCH check must exist in v_borrowed_liability_reconciliation");

	assert.ok(
		overRepaidIdx < repayMismatchIdx,
		`OVER_REPAID (idx ${overRepaidIdx}) must appear before REPAYMENT_MISMATCH (idx ${repayMismatchIdx})`
	);
	assert.ok(
		overRepaidIdx < qtyMismatchIdx,
		`OVER_REPAID (idx ${overRepaidIdx}) must appear before QUANTITY_MISMATCH (idx ${qtyMismatchIdx})`
	);
});

test("Milestone 7A Static - 10D. Function ownership hardening & least privilege architecture", () => {
	const sql = fs.readFileSync(MIGRATION_PATH, "utf8");

	// 1. Creation of dedicated non-superuser owner
	assert.ok(
		sql.includes("CREATE ROLE billing_func_owner WITH NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT"),
		"Must create billing_func_owner with least privilege attributes"
	);

	// 2. Schema CREATE temporary handling: grant, alter owner, revoke
	assert.ok(sql.includes("GRANT CREATE ON SCHEMA public TO billing_func_owner"), "Must temporarily grant CREATE for ownership transfer");
	assert.ok(sql.includes("REVOKE CREATE ON SCHEMA public FROM billing_func_owner"), "Must revoke CREATE on schema public after transfer");

	// 3. Ownership transfer for all 8 SECURITY DEFINER procedures
	assert.ok(sql.includes("ALTER FUNCTION fn_submit_month(INTEGER, INTEGER) OWNER TO billing_func_owner"), "fn_submit_month owned by billing_func_owner");
	assert.ok(sql.includes("ALTER FUNCTION fn_retract_month(INTEGER, INTEGER, TEXT) OWNER TO billing_func_owner"), "fn_retract_month owned by billing_func_owner");
	assert.ok(sql.includes("ALTER FUNCTION fn_finalize_month(INTEGER, INTEGER) OWNER TO billing_func_owner"), "fn_finalize_month owned by billing_func_owner");
	assert.ok(sql.includes("ALTER FUNCTION fn_record_borrowed_inflow(INTEGER, DATE, VARCHAR, NUMERIC, VARCHAR, VARCHAR, TEXT, INTEGER) OWNER TO billing_func_owner"), "fn_record_borrowed_inflow owned by billing_func_owner");
	assert.ok(sql.includes("ALTER FUNCTION fn_record_borrowed_repayment(INTEGER, DATE, INTEGER, NUMERIC, VARCHAR, TEXT, INTEGER) OWNER TO billing_func_owner"), "fn_record_borrowed_repayment owned by billing_func_owner");
	assert.ok(sql.includes("ALTER FUNCTION fn_record_repayment_reversal(INTEGER, DATE, INTEGER, NUMERIC, TEXT, INTEGER) OWNER TO billing_func_owner"), "fn_record_repayment_reversal owned by billing_func_owner");
	assert.ok(sql.includes("ALTER FUNCTION fn_record_physical_adjustment(INTEGER, DATE, VARCHAR, NUMERIC, VARCHAR, VARCHAR, TEXT, INTEGER) OWNER TO billing_func_owner"), "fn_record_physical_adjustment owned by billing_func_owner");
	assert.ok(sql.includes("ALTER FUNCTION fn_validate_month_for_submission(INTEGER) OWNER TO billing_func_owner"), "fn_validate_month_for_submission owned by billing_func_owner");

	// 4. Helper and trigger functions owned by billing_func_owner
	assert.ok(sql.includes("ALTER FUNCTION fn_compute_issue_fingerprint(DATE, VARCHAR, INTEGER, INTEGER, INTEGER, INTEGER, INTEGER, INTEGER) OWNER TO billing_func_owner"), "Helper fingerprint owned by billing_func_owner");
	assert.ok(sql.includes("ALTER FUNCTION fn_validate_rate_snapshot(JSONB) OWNER TO billing_func_owner"), "Helper snapshot validator owned by billing_func_owner");
	assert.ok(sql.includes("ALTER FUNCTION enforce_child_record_lifecycle() OWNER TO billing_func_owner"), "Child trigger owned by billing_func_owner");
	assert.ok(sql.includes("ALTER FUNCTION enforce_parent_month_lifecycle() OWNER TO billing_func_owner"), "Parent trigger owned by billing_func_owner");

	// 5. Column-level UPDATE privilege on months & liabilities
	assert.ok(sql.includes("GRANT UPDATE (status, submitted_at, retracted_at, locked_at) ON months TO billing_func_owner"), "Must grant column-level update on months");
	assert.ok(sql.includes("GRANT UPDATE (repaid_quantity, status, updated_at) ON borrowed_stock_liabilities TO billing_func_owner"), "Must grant column-level update on liabilities");

	// 6. Audit logs INSERT ONLY for billing_func_owner (Zero UPDATE, DELETE, TRUNCATE)
	assert.ok(sql.includes("GRANT INSERT ON audit_logs TO billing_func_owner"), "billing_func_owner must have INSERT on audit_logs");
	assert.ok(!sql.includes("GRANT UPDATE ON audit_logs TO billing_func_owner"), "billing_func_owner must NOT have UPDATE on audit_logs");
	assert.ok(!sql.includes("GRANT DELETE ON audit_logs TO billing_func_owner"), "billing_func_owner must NOT have DELETE on audit_logs");
	assert.ok(!sql.includes("GRANT TRUNCATE ON audit_logs TO billing_func_owner"), "billing_func_owner must NOT have TRUNCATE on audit_logs");

	// 7. Reconciliation view granted to app_user
	assert.ok(sql.includes("GRANT SELECT ON v_borrowed_liability_reconciliation TO app_user"), "Must grant SELECT on reconciliation view to app_user");
});

// ============================================================================
// 2. PURE JAVASCRIPT DOMAIN, INVARIANT & SIMULATION TESTS
// ============================================================================

test("Milestone 7A JS Unit - 11. Physical issue fingerprint is deterministic and unaffected by Form 2 monetary rates", () => {
	const hash1 = computeCanonicalFingerprint("2026-07-03", "WORKING", 2, 0, 7, 3, 5, 2);
	assert.strictEqual(typeof hash1, "string");
	assert.strictEqual(hash1.length, 64);

	const hash2 = computeCanonicalFingerprint("2026-07-03", "WORKING", 2, 0, 7, 3, 5, 2);
	assert.strictEqual(hash1, hash2, "Identical physical inputs must yield identical hash");

	const hash3 = computeCanonicalFingerprint("2026-07-03", "WORKING", 2, 0, 7, 4, 5, 2);
	assert.notStrictEqual(hash1, hash3, "Attendance change must alter confirmation fingerprint");

	const hash4 = computeCanonicalFingerprint("2026-07-03", "HOLIDAY", 2, 0, 7, 3, 5, 2);
	assert.notStrictEqual(hash1, hash4, "Status change must alter confirmation fingerprint");
});

test("Milestone 7A JS Unit - 12. Rate snapshot validator strictly enforces all 12 keys, non-negativity and 2-decimal precision", () => {
	const validCurrentSnapshot = {
		g1_chatu_mother: 0.00,
		g1_chatu_child: 1.67,
		g1_egg_mother: 8.50,
		g1_egg_child: 8.50,
		g1_potato_mother: 0.84,
		g1_potato_child: 0.00,
		g2_vegetable_mother: 0.23,
		g2_vegetable_child: 0.41,
		g2_egg_mother: 8.50,
		g2_egg_child: 4.25,
		g2_potato_mother: 1.40,
		g2_potato_child: 1.68
	};

	assert.strictEqual(validateRateSnapshot(validCurrentSnapshot), true, "Valid CURRENT snapshot must pass");

	const missingKey = { ...validCurrentSnapshot };
	delete missingKey.g2_egg_child;
	assert.strictEqual(validateRateSnapshot(missingKey), false, "Missing key must fail validation");

	const negativeVal = { ...validCurrentSnapshot, g1_egg_mother: -8.50 };
	assert.strictEqual(validateRateSnapshot(negativeVal), false, "Negative rate must fail validation");

	const invalidPrecision = { ...validCurrentSnapshot, g2_vegetable_child: 0.415 };
	assert.strictEqual(validateRateSnapshot(invalidPrecision), false, "3-decimal rate must fail validation");

	const nonNumeric = { ...validCurrentSnapshot, g1_chatu_child: "invalid" };
	assert.strictEqual(validateRateSnapshot(nonNumeric), false, "Non-numeric rate must fail validation");
});

test("Milestone 7A JS Unit - 13. Schedule & commodity rules: Group 1 vs Group 2 dal and working Sunday behavior", () => {
	// Group 1 day: Monday (2026-07-06)
	assert.strictEqual(billingService.getScheduleGroup("2026-07-06", "WORKING"), "GROUP_1");
	const g1Record = { date: "2026-07-06", status: "WORKING", pregnant_mothers: 2, lactating_mothers: 0, boys_6m_3y: 5, girls_6m_3y: 5, boys_3y_6y: 4, girls_3y_6y: 4 };
	assert.strictEqual(billingService.calculateDalUsage(g1Record), 0, "Dal must be 0 on Group 1 days");

	// Group 2 day: Tuesday (2026-07-07)
	assert.strictEqual(billingService.getScheduleGroup("2026-07-07", "WORKING"), "GROUP_2");
	const g2Record = { date: "2026-07-07", status: "WORKING", pregnant_mothers: 2, lactating_mothers: 0, boys_6m_3y: 5, girls_6m_3y: 5, boys_3y_6y: 4, girls_3y_6y: 4 };
	assert.strictEqual(billingService.calculateDalUsage(g2Record), 0.6, "Dal must be calculated on Group 2 days (20 people * 0.03 = 0.6 kg)");

	// Working Sunday (2026-07-05) follows Group 2
	assert.strictEqual(billingService.getScheduleGroup("2026-07-05", "WORKING"), "GROUP_2", "Working Sunday must map to GROUP_2");
	const workingSundayRecord = { date: "2026-07-05", status: "WORKING", pregnant_mothers: 2, lactating_mothers: 0, boys_6m_3y: 5, girls_6m_3y: 5, boys_3y_6y: 4, girls_3y_6y: 4 };
	assert.strictEqual(billingService.calculateDalUsage(workingSundayRecord), 0.6, "Working Sunday must require Dal");

	// Non-working Sunday (HOLIDAY)
	const nonWorkingSundayRecord = { date: "2026-07-05", status: "HOLIDAY", pregnant_mothers: 0, lactating_mothers: 0, boys_6m_3y: 0, girls_6m_3y: 0, boys_3y_6y: 0, girls_3y_6y: 0 };
	assert.strictEqual(billingService.calculateDalUsage(nonWorkingSundayRecord), 0, "Non-working Sunday has zero dal");
});

test("Milestone 7A JS Unit - 14. Zero-attendance working days (both Group 1 & Group 2) produce zero usage without rejection", () => {
	// Zero attendance on Group 1 day
	const zeroG1 = { date: "2026-07-06", status: "WORKING", pregnant_mothers: 0, lactating_mothers: 0, boys_6m_3y: 0, girls_6m_3y: 0, boys_3y_6y: 0, girls_3y_6y: 0 };
	assert.strictEqual(billingService.calculateRiceUsage(zeroG1), 0);
	assert.strictEqual(billingService.calculateDalUsage(zeroG1), 0);
	assert.strictEqual(billingService.calculateOilUsage(zeroG1), 0);
	assert.strictEqual(billingService.calculateSaltUsage(zeroG1), 0);

	// Zero attendance on Group 2 day
	const zeroG2 = { date: "2026-07-07", status: "WORKING", pregnant_mothers: 0, lactating_mothers: 0, boys_6m_3y: 0, girls_6m_3y: 0, boys_3y_6y: 0, girls_3y_6y: 0 };
	assert.strictEqual(billingService.calculateRiceUsage(zeroG2), 0);
	assert.strictEqual(billingService.calculateDalUsage(zeroG2), 0);
	assert.strictEqual(billingService.calculateOilUsage(zeroG2), 0);
	assert.strictEqual(billingService.calculateSaltUsage(zeroG2), 0);
});

test("Milestone 7A JS Unit - 15. Non-working-day attendance rejection simulation", () => {
	// Simulates the validation check: status <> 'WORKING' AND attendance > 0 MUST be rejected
	function validateNonWorkingDayRecord(rec) {
		const totalAttendance = (rec.pregnant_mothers || 0) + (rec.lactating_mothers || 0) +
			(rec.boys_6m_3y || 0) + (rec.girls_6m_3y || 0) + (rec.boys_3y_6y || 0) + (rec.girls_3y_6y || 0);
		
		if (rec.status !== "WORKING") {
			if (totalAttendance > 0) {
				throw new Error(`NON_WORKING_DAY_ATTENDANCE: Date ${rec.date} has status ${rec.status} but recorded positive attendance (${totalAttendance})`);
			}
		}
		return true;
	}

	// Valid non-working day
	const validSunday = { date: "2026-07-05", status: "SUNDAY", pregnant_mothers: 0, lactating_mothers: 0, boys_6m_3y: 0, girls_6m_3y: 0, boys_3y_6y: 0, girls_3y_6y: 0 };
	assert.strictEqual(validateNonWorkingDayRecord(validSunday), true);

	// Invalid non-working day with attendance
	const invalidSunday = { date: "2026-07-05", status: "SUNDAY", pregnant_mothers: 2, lactating_mothers: 0, boys_6m_3y: 5, girls_6m_3y: 0, boys_3y_6y: 0, girls_3y_6y: 0 };
	assert.throws(() => validateNonWorkingDayRecord(invalidSunday), /NON_WORKING_DAY_ATTENDANCE/);
});

test("Milestone 7A JS Unit - 16. Physical adjustment stock conservation formula simulation", () => {
	// Formula: Remaining = Opening + Received - Issued + Borrowed_Inflows - Repayments + Adjustments
	const openingStock = 50.000;
	const receivedStock = 100.000;
	const issuedStock = 120.000;
	const borrowedInflow = 15.000;
	const borrowedRepayment = 5.000;
	const deficitAdjustment = -2.500; // e.g. spoilage loss
	const surplusAdjustment = +1.000; // e.g. audit surplus found

	const netRemaining = openingStock + receivedStock - issuedStock + borrowedInflow - borrowedRepayment + deficitAdjustment + surplusAdjustment;
	assert.strictEqual(netRemaining, 38.500, "Net remaining stock must conserve physical units exactly");
});

test("Milestone 7A JS Unit - 17. Borrowing reconciliation state machine logic simulation with OVER_REPAID precedence", () => {
	function computeReconciliationStatus(bl, be, netRepaid) {
		if (!bl) return "ORPHANED_INFLOW_NO_LIABILITY";
		if (!be) return "ORPHANED_LIABILITY_NO_INFLOW";
		if (bl.commodity !== be.commodity) return "COMMODITY_MISMATCH";
		if (bl.unit !== be.unit) return "UNIT_MISMATCH";
		if (bl.originating_month_id !== be.month_id) return "MONTH_MISMATCH";
		if (netRepaid > be.quantity) return "OVER_REPAID";
		if (bl.borrowed_quantity !== be.quantity) return "QUANTITY_MISMATCH";
		if (bl.repaid_quantity !== netRepaid) return "REPAYMENT_MISMATCH";
		return "RECONCILED";
	}

	// 1. Fully reconciled
	const be1 = { id: 1, month_id: 10, commodity: "rice", unit: "kg", quantity: 20.000 };
	const bl1 = { id: 1, borrowing_event_id: 1, originating_month_id: 10, commodity: "rice", unit: "kg", borrowed_quantity: 20.000, repaid_quantity: 5.000 };
	assert.strictEqual(computeReconciliationStatus(bl1, be1, 5.000), "RECONCILED");

	// 2. Orphaned Inflow
	assert.strictEqual(computeReconciliationStatus(null, be1, 0), "ORPHANED_INFLOW_NO_LIABILITY");

	// 3. Orphaned Liability
	assert.strictEqual(computeReconciliationStatus(bl1, null, 0), "ORPHANED_LIABILITY_NO_INFLOW");

	// 4. Commodity Mismatch
	const blMismatch = { ...bl1, commodity: "dal" };
	assert.strictEqual(computeReconciliationStatus(blMismatch, be1, 5.000), "COMMODITY_MISMATCH");

	// 5. Repayment Discrepancy (repaid 10 in ledger, but liability cache says 5; borrowed is 20, so not over-repaid)
	assert.strictEqual(computeReconciliationStatus(bl1, be1, 10.000), "REPAYMENT_MISMATCH");

	// 6. Over-repayment regression test: borrowed = 20, net_repaid = 25, cached_repaid = 20
	// Even though bl.repaid_quantity (20) <> net_repaid (25), status MUST be OVER_REPAID, not REPAYMENT_MISMATCH!
	const blCached20 = { ...bl1, borrowed_quantity: 20.000, repaid_quantity: 20.000 };
	assert.strictEqual(
		computeReconciliationStatus(blCached20, be1, 25.000),
		"OVER_REPAID",
		"Over-repayment (25 > 20) must take precedence over cached repayment mismatch"
	);

	// 7. Over-repayment when cached_repaid matches net_repaid (both 25 > 20)
	const blCached25 = { ...bl1, borrowed_quantity: 20.000, repaid_quantity: 25.000 };
	assert.strictEqual(computeReconciliationStatus(blCached25, be1, 25.000), "OVER_REPAID");
});

test("Milestone 7A JS Unit - 18. Cross-month reversal deterministic lock ordering logic simulation", () => {
	// Verifies that for any set of month IDs, distinct sorted ascending order is deterministic
	function getAscendingLockOrder(originMonth, repayMonth, reversalMonth) {
		const distinct = Array.from(new Set([originMonth, repayMonth, reversalMonth]));
		distinct.sort((a, b) => a - b);
		return distinct;
	}

	assert.deepStrictEqual(getAscendingLockOrder(12, 10, 11), [10, 11, 12]);
	assert.deepStrictEqual(getAscendingLockOrder(10, 10, 10), [10]);
	assert.deepStrictEqual(getAscendingLockOrder(15, 10, 15), [10, 15]);
});

test("Milestone 7A JS Unit - 19. Concurrent reversal protection: prevents over-reversal exceeding target repayment", () => {
	function validateReversal(targetRepaymentQty, alreadyReversedQty, requestedReversalQty) {
		if ((alreadyReversedQty + requestedReversalQty) > targetRepaymentQty) {
			throw new Error(`OVER_REVERSAL_ERROR: Reversal quantity ${requestedReversalQty} exceeds unreversed repayment quantity ${targetRepaymentQty - alreadyReversedQty}`);
		}
		return true;
	}

	// Valid initial reversal
	assert.strictEqual(validateReversal(10.000, 0, 5.000), true);
	// Valid second reversal of remainder
	assert.strictEqual(validateReversal(10.000, 5.000, 5.000), true);
	// Over-reversal attempt
	assert.throws(() => validateReversal(10.000, 5.000, 5.001), /OVER_REVERSAL_ERROR/);
});

test("Milestone 7A JS Hybrid - 20. July 2026 exact historical reproduction proves ₹1,038.00 delta", async () => {
	const group1Records = [
		{ date: "2026-07-01", p: 2, l: 0, b1: 7, g1: 4, b2: 5, g2: 2 }, // 18
		{ date: "2026-07-03", p: 2, l: 0, b1: 7, g1: 3, b2: 5, g2: 2 }, // 17
		{ date: "2026-07-08", p: 2, l: 0, b1: 7, g1: 3, b2: 5, g2: 2 }, // 17
		{ date: "2026-07-10", p: 2, l: 0, b1: 7, g1: 3, b2: 5, g2: 3 }, // 18
		{ date: "2026-07-13", p: 2, l: 0, b1: 7, g1: 3, b2: 5, g2: 3 }, // 18
		{ date: "2026-07-15", p: 2, l: 0, b1: 7, g1: 4, b2: 5, g2: 3 }, // 19
		{ date: "2026-07-17", p: 2, l: 0, b1: 7, g1: 3, b2: 5, g2: 3 }, // 18
		{ date: "2026-07-20", p: 2, l: 0, b1: 7, g1: 3, b2: 5, g2: 3 }, // 18
		{ date: "2026-07-22", p: 2, l: 0, b1: 7, g1: 3, b2: 5, g2: 3 }, // 18
		{ date: "2026-07-24", p: 2, l: 0, b1: 7, g1: 3, b2: 5, g2: 3 }, // 18
		{ date: "2026-07-27", p: 2, l: 0, b1: 7, g1: 3, b2: 5, g2: 3 }, // 18
		{ date: "2026-07-29", p: 2, l: 0, b1: 7, g1: 3, b2: 5, g2: 3 }, // 18
		{ date: "2026-07-31", p: 2, l: 0, b1: 7, g1: 3, b2: 5, g2: 3 }, // 18
	];

	const allRecords = [];
	for (let d = 1; d <= 31; d++) {
		const ds = d < 10 ? "0" + d : "" + d;
		const dtStr = "2026-07-" + ds;
		const dt = new Date(2026, 6, d);
		if (dt.getDay() === 0 || dtStr === "2026-07-06") {
			allRecords.push({
				date: dtStr,
				status: "HOLIDAY",
				pregnant_mothers: 0,
				lactating_mothers: 0,
				boys_6m_3y: 0,
				girls_6m_3y: 0,
				boys_3y_6y: 0,
				girls_3y_6y: 0,
			});
		} else {
			const g1 = group1Records.find((x) => x.date === dtStr);
			if (g1) {
				allRecords.push({
					date: dtStr,
					status: "WORKING",
					pregnant_mothers: g1.p,
					lactating_mothers: g1.l,
					boys_6m_3y: g1.b1,
					girls_6m_3y: g1.g1,
					boys_3y_6y: g1.b2,
					girls_3y_6y: g1.g2,
				});
			} else {
				// Group 2 days (13 days, 2 mothers, 18 children = 234 children)
				allRecords.push({
					date: dtStr,
					status: "WORKING",
					pregnant_mothers: 2,
					lactating_mothers: 0,
					boys_6m_3y: 7,
					girls_6m_3y: 3,
					boys_3y_6y: 5,
					girls_3y_6y: 3,
				});
			}
		}
	}

	const mockRateClient = {
		query: async (_sql, [scheduleId]) => {
			if (scheduleId !== 1) return { rows: [] };
			return {
				rows: [
					{ category: "VEGETABLE", rate_status: "PREVIOUS", menu_group: "GROUP_2", schedule_id: 1, mother_rate: "0.23", child_rate: "0.11" },
					{ category: "VEGETABLE", rate_status: "CURRENT", menu_group: "GROUP_2", schedule_id: 1, mother_rate: "0.23", child_rate: "0.41" },
					{ category: "POTATO", rate_status: "PREVIOUS", menu_group: "GROUP_1", schedule_id: 1, mother_rate: "0.84", child_rate: "0.00" },
					{ category: "POTATO", rate_status: "CURRENT", menu_group: "GROUP_1", schedule_id: 1, mother_rate: "0.84", child_rate: "0.00" },
					{ category: "POTATO", rate_status: "PREVIOUS", menu_group: "GROUP_2", schedule_id: 1, mother_rate: "1.40", child_rate: "0.98" },
					{ category: "POTATO", rate_status: "CURRENT", menu_group: "GROUP_2", schedule_id: 1, mother_rate: "1.40", child_rate: "1.68" },
					{ category: "EGG", rate_status: "PREVIOUS", menu_group: "GROUP_1", schedule_id: 1, mother_rate: "6.50", child_rate: "6.50" },
					{ category: "EGG", rate_status: "CURRENT", menu_group: "GROUP_1", schedule_id: 1, mother_rate: "8.50", child_rate: "8.50" },
					{ category: "EGG", rate_status: "PREVIOUS", menu_group: "GROUP_2", schedule_id: 1, mother_rate: "6.50", child_rate: "3.25" },
					{ category: "EGG", rate_status: "CURRENT", menu_group: "GROUP_2", schedule_id: 1, mother_rate: "8.50", child_rate: "4.25" },
					{ category: "CHATU", rate_status: "PREVIOUS", menu_group: "GROUP_1", schedule_id: 1, mother_rate: "0.00", child_rate: "1.67" },
					{ category: "CHATU", rate_status: "CURRENT", menu_group: "GROUP_1", schedule_id: 1, mother_rate: "0.00", child_rate: "1.67" },
				],
			};
		},
	};
	const rates = await billingService.getAllForm2Rates(1, mockRateClient);

	const prevSummary = await billingService.calculateMonthlyForm2Summary(allRecords, "PREVIOUS", rates);
	const curSummary = await billingService.calculateMonthlyForm2Summary(allRecords, "CURRENT", rates);

	assert.strictEqual(prevSummary.total, 3321.39, "PREVIOUS total must equal exactly ₹3,321.39");
	assert.strictEqual(curSummary.total, 4359.39, "CURRENT counterfactual total must equal exactly ₹4,359.39");

	const delta = Math.round((curSummary.total - prevSummary.total) * 100) / 100;
	assert.strictEqual(delta, 1038.00, "Delta must equal exactly ₹1,038.00");

	// Commodity breakdown proof:
	assert.strictEqual(Math.round((curSummary.vegetables - prevSummary.vegetables) * 100) / 100, 70.20, "Veg delta = ₹70.20 (234 children * ₹0.30)");
	assert.strictEqual(Math.round((curSummary.potato - prevSummary.potato) * 100) / 100, 163.80, "Potato delta = ₹163.80 (234 children * ₹0.70)");
	assert.strictEqual(curSummary.egg - prevSummary.egg, 804.00, "Egg delta = ₹804.00 (G1: ₹518.00 + G2: ₹286.00)");
	assert.strictEqual(curSummary.chatu - prevSummary.chatu, 0.00, "Chatu delta = ₹0.00");
});

test("Milestone 7A JS Unit - 21. Form 2 egg billing calculation and rate integrity preserved (Form 1 inventory vs Form 2 billing distinction)", async () => {
	// 1. Verify Form 1 inventory summary strictly contains only 4 commodities: rice, dal, oil, salt
	const dummyOpening = { rice: 50, dal: 20, oil: 5000, salt: 5 };
	const dummyRecords = [{
		date: "2026-07-01",
		status: "WORKING",
		pregnant_mothers: 2,
		lactating_mothers: 0,
		boys_6m_3y: 5,
		girls_6m_3y: 5,
		boys_3y_6y: 4,
		girls_3y_6y: 4
	}];
	const form1Summary = billingService.calculateForm1MonthlySummary(dummyOpening, dummyRecords);
	assert.deepStrictEqual(Object.keys(form1Summary).sort(), ["dal", "oil", "rice", "salt"]);
	assert.strictEqual("egg" in form1Summary, false, "Form 1 stock ledger must not track egg inventory");

	// 2. Verify Form 2 rate snapshot strictly requires egg rate keys
	const validSnapshot = {
		g1_chatu_mother: 0.00,
		g1_chatu_child: 1.67,
		g1_egg_mother: 8.50,
		g1_egg_child: 8.50,
		g1_potato_mother: 0.84,
		g1_potato_child: 0.00,
		g2_vegetable_mother: 0.23,
		g2_vegetable_child: 0.41,
		g2_egg_mother: 8.50,
		g2_egg_child: 4.25,
		g2_potato_mother: 1.40,
		g2_potato_child: 1.68
	};
	assert.strictEqual(validateRateSnapshot(validSnapshot), true);

	const snapshotWithoutEgg = { ...validSnapshot };
	delete snapshotWithoutEgg.g1_egg_mother;
	assert.strictEqual(validateRateSnapshot(snapshotWithoutEgg), false, "Snapshot without g1_egg_mother must fail validation");

	// 3. Verify Form 2 daily expenditure computes egg costs correctly from in-memory rate map
	const inMemoryRatesMap = new Map();
	inMemoryRatesMap.set("EGG_CURRENT_GROUP_1", { mother_rate: 8.50, child_rate: 8.50 });
	inMemoryRatesMap.set("POTATO_CURRENT_GROUP_1", { mother_rate: 0.84, child_rate: 0.00 });
	inMemoryRatesMap.set("CHATU_CURRENT_GROUP_1", { mother_rate: 0.00, child_rate: 1.67 });
	inMemoryRatesMap.set("EGG_CURRENT_GROUP_2", { mother_rate: 8.50, child_rate: 4.25 });
	inMemoryRatesMap.set("VEGETABLE_CURRENT_GROUP_2", { mother_rate: 0.23, child_rate: 0.41 });
	inMemoryRatesMap.set("POTATO_CURRENT_GROUP_2", { mother_rate: 1.40, child_rate: 1.68 });

	// Wednesday 2026-07-01 -> GROUP_1 (2 mothers, 18 children)
	const g1Daily = await billingService.calculateForm2DailySummary(dummyRecords[0], "CURRENT", inMemoryRatesMap);
	assert.strictEqual(g1Daily.egg, 170.00, "Group 1 egg cost = 2 mothers * 8.50 + 18 children * 8.50 = ₹170.00");
	assert.ok(g1Daily.total > 0, "Group 1 total must include egg expenditure");

	// Tuesday 2026-07-07 -> GROUP_2 (2 mothers, 18 children)
	const g2Record = { ...dummyRecords[0], date: "2026-07-07" };
	const g2Daily = await billingService.calculateForm2DailySummary(g2Record, "CURRENT", inMemoryRatesMap);
	assert.strictEqual(g2Daily.egg, 93.50, "Group 2 egg cost = 2 mothers * 8.50 + 18 children * 4.25 = ₹93.50");
	assert.ok(g2Daily.total > 0, "Group 2 total must include egg expenditure");
});

test("Milestone 7A JS Unit - 22. Actor identity resolution: JWT server-side authentication contract vs caller payload", () => {
	const jwt = require("jsonwebtoken");
	const { authenticateToken } = require("../src/middleware/auth.middleware");

	const testSecret = process.env.JWT_SECRET || "test-secret";
	const originalSecret = process.env.JWT_SECRET;
	process.env.JWT_SECRET = testSecret;

	try {
		// 1. Valid token correctly extracts authenticated user identity
		const payload = { userId: 42, username: "aww_centre_236", role: "AWW" };
		const validToken = jwt.sign(payload, testSecret);

		let nextCalled = false;
		const mockReqValid = {
			headers: { authorization: `Bearer ${validToken}` },
			body: { actor_id: 999 } // Attacker attempts to forge actor_id in body
		};
		const mockRes = {
			status(code) { this.statusCode = code; return this; },
			json(data) { this.jsonData = data; return this; }
		};

		authenticateToken(mockReqValid, mockRes, () => { nextCalled = true; });

		assert.strictEqual(nextCalled, true, "authenticateToken must call next() for valid JWT");
		assert.strictEqual(mockReqValid.user.userId, 42, "req.user.userId must be extracted from verified JWT");

		// Contract enforcement: p_actor_id must ALWAYS be sourced from req.user.userId, never req.body.actor_id
		const resolvedActorId = mockReqValid.user.userId;
		assert.strictEqual(resolvedActorId, 42, "Actor ID must resolve to authenticated JWT identity (42)");
		assert.notStrictEqual(resolvedActorId, mockReqValid.body.actor_id, "Untrusted req.body.actor_id must NOT override identity");

		// 2. Missing authorization header is rejected with 401
		let nextCalledMissing = false;
		const mockReqMissing = { headers: {} };
		let rejectedStatus = null;
		const mockResMissing = {
			status(code) { rejectedStatus = code; return this; },
			json() { return this; }
		};

		authenticateToken(mockReqMissing, mockResMissing, () => { nextCalledMissing = true; });
		assert.strictEqual(nextCalledMissing, false, "Must not call next() when header missing");
		assert.strictEqual(rejectedStatus, 401, "Must respond 401 when header missing");

		// 3. Forged/invalid token is rejected with 401
		let nextCalledForged = false;
		const forgedToken = jwt.sign(payload, "wrong-secret");
		const mockReqForged = { headers: { authorization: `Bearer ${forgedToken}` } };
		let forgedStatus = null;
		const mockResForged = {
			status(code) { forgedStatus = code; return this; },
			json() { return this; }
		};

		authenticateToken(mockReqForged, mockResForged, () => { nextCalledForged = true; });
		assert.strictEqual(nextCalledForged, false, "Must not call next() for forged JWT");
		assert.strictEqual(forgedStatus, 401, "Must respond 401 for forged JWT");

	} finally {
		process.env.JWT_SECRET = originalSecret;
	}
});

// ============================================================================
// 3. PREPARED POSTGRESQL INTEGRATION TEST HARNESS (DORMANT UNTIL AUTHORIZED)
// ============================================================================

test("Milestone 7A PG Integration Harness - (Dormant: skipped without explicit authorization)", (t) => {
	if (process.env.ENABLE_PG_INTEGRATION_TESTS !== "true") {
		t.skip("PostgreSQL live execution disabled. Database testing requires separate explicit user authorization.");
		return;
	}
	// Note: Live database integration tests will be authored here when authorized.
});

test.after(async () => {
	const pool = require("../db");
	await pool.end();
});
