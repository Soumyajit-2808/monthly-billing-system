"use strict";

/**
 * Disposable PostgreSQL Integration Test Definition for 8G-12A Documentary Evidence Governance.
 *
 * GATED BY DEFAULT: Executes ONLY when RUN_DISPOSABLE_PG_EVIDENCE_GOVERNANCE_TESTS=1 is
 * explicitly set with dedicated TEST_PG_* local loopback credentials. Never connects to
 * any database during standard DB-free unit test runs.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const { Client } = require("pg");

const {
	registerDocumentaryEvidence,
	verifyDocumentaryEvidence,
	rejectDocumentaryEvidence,
	validateForm1NormValues,
} = require("../src/services/evidence-governance.service");
const {
	REQUIRED_RATE_SLOTS,
	provisionForm2Rates,
} = require("../src/services/rate-provisioning.service");
const {
	resolveHarnessConfig,
	formatCanonicalDestination,
} = require("./harness/disposable_db_harness");
const {
	runStandaloneIntegration,
	verifyBaselineRerun,
} = require("./harness/run_disposable_integration");

const RUN_LIVE_DISPOSABLE = process.env.RUN_DISPOSABLE_PG_EVIDENCE_GOVERNANCE_TESTS === "1";

async function assertSavepointError(client, sql, params, expectedCheck, { inTransaction = false } = {}) {
	if (!inTransaction) {
		await client.query("BEGIN");
	}
	try {
		await client.query("SAVEPOINT sp_gov_neg");
		let succeededUnexpectedly = false;
		try {
			await client.query(sql, params);
			succeededUnexpectedly = true;
		} catch (err) {
			expectedCheck(err);
		} finally {
			await client.query("ROLLBACK TO SAVEPOINT sp_gov_neg").catch(() => {});
			await client.query("RELEASE SAVEPOINT sp_gov_neg").catch(() => {});
		}
		if (succeededUnexpectedly) {
			assert.fail(`Expected PostgreSQL error for '${sql}'`);
		}
	} finally {
		if (!inTransaction) {
			await client.query("ROLLBACK").catch(() => {});
		}
	}
}

async function assertDeniedSqlState42501(client, sql) {
	return assertSavepointError(
		client,
		sql,
		[],
		(err) => {
			assert.strictEqual(err.code, "42501", `Expected 42501, got ${err.code}: ${err.message}`);
		},
		{ inTransaction: true },
	);
}

test(
	"8G-12A - Disposable PG Integration: migrations 001..018 -> governance lifecycle -> 8G-11 compat -> FKs -> app_user SELECT-only",
	{ skip: !RUN_LIVE_DISPOSABLE },
	async () => {
		const validatedConfig = resolveHarnessConfig(process.env);

		await runStandaloneIntegration({
			config: validatedConfig,
			rerunVerifier: async (dbName, targetClient) => {
				const targetConfig = {
					databaseName: dbName,
					host: validatedConfig.host,
					port: validatedConfig.port,
					isLocal: true,
					expectedConfirmation: formatCanonicalDestination(
						dbName,
						validatedConfig.host,
						validatedConfig.port,
					),
				};

				await verifyBaselineRerun(targetClient, targetConfig, { logger: console });

				// 1. Register & Verify documentary evidence
				const regRes = await registerDocumentaryEvidence({
					client: targetClient,
					input: {
						scope: "COMBINED",
						issuing_authority: "Disposable Governance Test Authority",
						document_ref: "GOV-TEST-2026-01",
						issue_date: "2026-01-01",
						effective_date: "2026-02-01",
						document_sha256: "a".repeat(64),
						operator_identity: "operator-1",
						reason: "Disposable PG registration test",
					},
				});
				assert.strictEqual(regRes.status, "registered");
				const evId = regRes.evidence.id;

				const verRes = await verifyDocumentaryEvidence({
					client: targetClient,
					input: {
						evidence_id: evId,
						approver_name: "Approver-2",
						approver_designation: "Test Director",
						approval_ref: "APPROVAL-01",
						approved_at: "2026-02-01T10:00:00Z",
						operator_identity: "verifier-1",
						reason: "Disposable PG verification test",
					},
				});
				assert.strictEqual(verRes.status, "verified");

				// Trigger blocks invalid VERIFIED -> REJECTED transition
				await assert.rejects(
					() =>
						rejectDocumentaryEvidence({
							client: targetClient,
							input: {
								evidence_id: evId,
								operator_identity: "verifier-1",
								reason: "Should fail",
							},
						}),
					/INVALID_EVIDENCE_TRANSITION/,
				);

				// Documentary evidence header immutability & DELETE protection (SQLSTATE P0001)
				await assertSavepointError(
					targetClient,
					"UPDATE public.documentary_evidence SET document_ref = 'FORGED' WHERE id = $1",
					[evId],
					(err) => {
						assert.strictEqual(err.code, "P0001");
						assert.match(err.message, /DOC_EVIDENCE_HEADER_IMMUTABLE/);
					},
				);
				await assertSavepointError(
					targetClient,
					"DELETE FROM public.documentary_evidence WHERE id = $1",
					[evId],
					(err) => {
						assert.strictEqual(err.code, "P0001");
						assert.match(err.message, /DOC_EVIDENCE_IMMUTABLE/);
					},
				);

				// Separation-of-duties DB constraint violations (SQLSTATE 23514)
				const sodReg = await registerDocumentaryEvidence({
					client: targetClient,
					input: {
						scope: "FORM_1_NORMS",
						issuing_authority: "SoD DB Test Authority",
						document_ref: "SOD-DB-2026-01",
						issue_date: "2026-01-01",
						effective_date: "2026-02-01",
						document_sha256: "c".repeat(64),
						operator_identity: "Operator-Sod",
						reason: "SoD DB constraint test",
					},
				});
				await assertSavepointError(
					targetClient,
					`UPDATE public.documentary_evidence
					 SET evidence_status = 'VERIFIED',
					     approver_name = '  operator-sod ',
					     approver_designation = 'Director',
					     approval_ref = 'APP-SOD-1',
					     approved_at = CURRENT_TIMESTAMP,
					     verified_by_operator = 'verifier-2'
					 WHERE id = $1`,
					[sodReg.evidence.id],
					(err) => assert.strictEqual(err.code, "23514"),
				);
				await assertSavepointError(
					targetClient,
					`UPDATE public.documentary_evidence
					 SET evidence_status = 'VERIFIED',
					     approver_name = 'Distinct Director',
					     approver_designation = 'Director',
					     approval_ref = 'APP-SOD-2',
					     approved_at = CURRENT_TIMESTAMP,
					     verified_by_operator = '  OPERATOR-SOD '
					 WHERE id = $1`,
					[sodReg.evidence.id],
					(err) => assert.strictEqual(err.code, "23514"),
				);

				// Append-only documentary_evidence_events blocks UPDATE, DELETE, and TRUNCATE (SQLSTATE P0001)
				await assertSavepointError(
					targetClient,
					"UPDATE public.documentary_evidence_events SET reason = 'TAMPERED'",
					[],
					(err) => {
						assert.strictEqual(err.code, "P0001");
						assert.match(err.message, /DOC_EVIDENCE_EVENTS_APPEND_ONLY/);
					},
				);
				await assertSavepointError(
					targetClient,
					"DELETE FROM public.documentary_evidence_events WHERE evidence_id = $1",
					[evId],
					(err) => {
						assert.strictEqual(err.code, "P0001");
						assert.match(err.message, /DOC_EVIDENCE_EVENTS_APPEND_ONLY/);
					},
				);
				await assertSavepointError(
					targetClient,
					"TRUNCATE TABLE public.documentary_evidence_events",
					[],
					(err) => {
						assert.strictEqual(err.code, "P0001");
						assert.match(err.message, /DOC_EVIDENCE_EVENTS_APPEND_ONLY/);
					},
				);

				// 2. Existing 8G-11 provisioning still works and classifies new unlinked batch as UNLINKED_PROVISIONING
				const f2Manifest = {
					schedule_code: "ICDS_WB_CENTRE_236_STD",
					provenance: {
						circular_ref: "COMPAT-TEST-01",
						issued_by: "Disposable Test",
						issued_date: "2026-01-01",
						effective_date: "2026-02-01",
						document_sha256: "b".repeat(64),
					},
					approval: {
						approver_name: "Approver-2",
						approver_designation: "Test Director",
						approval_ref: "APPROVAL-01",
						approved_at: "2026-02-01T10:00:00Z",
					},
					operator_identity: "operator-1",
					reason: "8G-11 compatibility check under Migration 017",
					rates: REQUIRED_RATE_SLOTS.map((slot, idx) => ({
						...slot,
						mother_rate: Number((idx + 1).toFixed(2)),
						child_rate: Number((idx + 0.5).toFixed(2)),
					})),
				};
				const provRes = await provisionForm2Rates({ client: targetClient, manifest: f2Manifest, mode: "initial" });
				assert.strictEqual(provRes.status, "provisioned");

				const batchClassRes = await targetClient.query(
					"SELECT provenance_classification FROM public.form_2_rate_batches WHERE id = $1",
					[provRes.batchId],
				);
				assert.strictEqual(batchClassRes.rows[0].provenance_classification, "UNLINKED_PROVISIONING");

				// 3. Form 1 norm set + schedule_active_governance composite FK integrity
				const norms = validateForm1NormValues({
					rice_mother: 1.0,
					rice_child: 0.5,
					dal_group2_person: 0.25,
					oil_person_ml: 5,
					salt_person: 0.01,
				});
				const normRes = await targetClient.query(
					`INSERT INTO public.form_1_norm_sets (
						schedule_id, evidence_id, rice_mother, rice_child, dal_group2_person,
						oil_person_ml, salt_person, dal_applicable_groups, norms_sha256, created_by_operator
					) VALUES (1, $1, $2, $3, $4, $5, $6, $7::jsonb, $8, 'operator-1')
					RETURNING id`,
					[
						evId,
						norms.rice_mother,
						norms.rice_child,
						norms.dal_group2_person,
						norms.oil_person_ml,
						norms.salt_person,
						JSON.stringify(norms.dal_applicable_groups),
						norms.norms_sha256,
					],
				);
				const normSetId = normRes.rows[0].id;

				await targetClient.query(
					`INSERT INTO public.schedule_active_governance (
						schedule_id, active_form1_norm_set_id, active_form2_batch_id, updated_by_operator
					) VALUES (1, $1, $2, 'operator-1')`,
					[normSetId, provRes.batchId],
				);

				// Inconsistent VERIFIED_EVIDENCE without evidence_id rejected (SQLSTATE 23514)
				await assertSavepointError(
					targetClient,
					`INSERT INTO public.form_2_rate_batches (
						schedule_id, batch_type, circular_ref, issued_by, issued_date, effective_date,
						document_sha256, payload_sha256, rates_payload, approver_name, approver_designation,
						approval_ref, approved_at, operator_identity, reason, provenance_classification, evidence_id
					) VALUES (
						1, 'INITIAL', 'BAD-01', 'Test', '2026-01-01', '2026-02-01',
						$1, $1, '[]'::jsonb, 'Approver', 'Director',
						'APP', CURRENT_TIMESTAMP, 'op-1', 'bad', 'VERIFIED_EVIDENCE', NULL
					)`,
					["d".repeat(64)],
					(err) => assert.strictEqual(err.code, "23514"),
				);

				// Cross-schedule composite FK violation on schedule_active_governance (SQLSTATE 23503)
				const otherSchedRes = await targetClient.query(
					`INSERT INTO public.schedules (code, description, is_active)
					 VALUES ('TEST_CROSS_SCHED_8G12A', 'Cross-schedule FK test', FALSE)
					 RETURNING id`,
				);
				const otherScheduleId = otherSchedRes.rows[0].id;
				await assertSavepointError(
					targetClient,
					`INSERT INTO public.schedule_active_governance (
						schedule_id, active_form1_norm_set_id, active_form2_batch_id, updated_by_operator
					) VALUES ($1, $2, $3, 'operator-1')`,
					[otherScheduleId, normSetId, provRes.batchId],
					(err) => assert.strictEqual(err.code, "23503"),
				);

				// 4. Concurrent duplicate registration race maps cleanly to DUPLICATE_DOCUMENTARY_EVIDENCE
				const concurrentInput = {
					scope: "FORM_2_RATES",
					issuing_authority: "Concurrent Authority",
					document_ref: "CONC-2026-01",
					issue_date: "2026-01-01",
					effective_date: "2026-02-01",
					document_sha256: "e".repeat(64),
					operator_identity: "operator-conc",
					reason: "Concurrent duplicate registration test",
				};
				const c1 = new Client({
					host: validatedConfig.host,
					port: validatedConfig.port,
					user: validatedConfig.user,
					password: validatedConfig.password,
					database: dbName,
				});
				const c2 = new Client({
					host: validatedConfig.host,
					port: validatedConfig.port,
					user: validatedConfig.user,
					password: validatedConfig.password,
					database: dbName,
				});
				await Promise.all([c1.connect(), c2.connect()]);
				try {
					const results = await Promise.allSettled([
						registerDocumentaryEvidence({ client: c1, input: concurrentInput }),
						registerDocumentaryEvidence({ client: c2, input: concurrentInput }),
					]);
					const fulfilled = results.filter((r) => r.status === "fulfilled");
					const rejected = results.filter((r) => r.status === "rejected");
					assert.strictEqual(fulfilled.length, 1);
					assert.strictEqual(rejected.length, 1);
					assert.strictEqual(rejected[0].reason.code, "DUPLICATE_DOCUMENTARY_EVIDENCE");
				} finally {
					await Promise.allSettled([c1.end(), c2.end()]);
				}

				// 5. app_user SELECT-only enforcement (INSERT, UPDATE, DELETE, TRUNCATE -> 42501)
				const appRoleRes = await targetClient.query(
					`SELECT
						EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') AS role_exists,
						CASE
							WHEN EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user')
								THEN COALESCE((SELECT rolsuper FROM pg_roles WHERE rolname = current_user), FALSE)
									 OR pg_has_role(current_user, 'app_user', 'MEMBER')
							ELSE FALSE
						END AS can_assume`,
				);
				const { role_exists: appUserExists, can_assume: canAssumeAppUser } = appRoleRes.rows[0];
				if (appUserExists && canAssumeAppUser) {
					await targetClient.query("BEGIN");
					try {
						await targetClient.query("SET LOCAL ROLE app_user");
						await assertDeniedSqlState42501(
							targetClient,
							`INSERT INTO public.documentary_evidence (
								scope, issuing_authority, document_ref, issue_date, effective_date,
								document_sha256, registered_by_operator, registration_reason
							) VALUES ('COMBINED', 'X', 'Y', '2026-01-01', '2026-02-01', '${"f".repeat(64)}', 'op', 'r')`,
						);
						await assertDeniedSqlState42501(
							targetClient,
							"UPDATE public.documentary_evidence SET registration_reason = 'X' WHERE id = 1",
						);
						await assertDeniedSqlState42501(
							targetClient,
							`INSERT INTO public.documentary_evidence_events (
								evidence_id, from_status, to_status, actor_identity, reason
							) VALUES (${evId}, 'UNVERIFIED', 'VERIFIED', 'op', 'r')`,
						);
						await assertDeniedSqlState42501(
							targetClient,
							"UPDATE public.documentary_evidence_events SET reason = 'X' WHERE id = 1",
						);
						await assertDeniedSqlState42501(
							targetClient,
							`INSERT INTO public.form_1_norm_sets (
								schedule_id, evidence_id, rice_mother, rice_child, dal_group2_person,
								oil_person_ml, salt_person, norms_sha256, created_by_operator
							) VALUES (1, ${evId}, 0, 0, 0, 0, 0, '${"f".repeat(64)}', 'op')`,
						);
						await assertDeniedSqlState42501(
							targetClient,
							"UPDATE public.form_1_norm_sets SET created_by_operator = 'X' WHERE id = 1",
						);
						await assertDeniedSqlState42501(
							targetClient,
							`INSERT INTO public.schedule_evidence_bindings (
								schedule_id, scope_type, evidence_id, activated_by_operator, activation_reason
							) VALUES (1, 'FORM_1_NORMS', ${evId}, 'op', 'r')`,
						);
						await assertDeniedSqlState42501(
							targetClient,
							"UPDATE public.schedule_evidence_bindings SET activation_reason = 'X' WHERE id = 1",
						);
						await assertDeniedSqlState42501(
							targetClient,
							`INSERT INTO public.schedule_active_governance (
								schedule_id, updated_by_operator
							) VALUES (1, 'op')`,
						);
						await assertDeniedSqlState42501(
							targetClient,
							"UPDATE public.schedule_active_governance SET updated_by_operator = 'X' WHERE schedule_id = 1",
						);
						for (const tbl of [
							"documentary_evidence",
							"documentary_evidence_events",
							"form_1_norm_sets",
							"schedule_evidence_bindings",
							"schedule_active_governance",
						]) {
							await targetClient.query(`SELECT COUNT(*) FROM public.${tbl}`);
							await assertDeniedSqlState42501(targetClient, `DELETE FROM public.${tbl}`);
							await assertDeniedSqlState42501(targetClient, `TRUNCATE TABLE public.${tbl}`);
						}
					} finally {
						await targetClient.query("ROLLBACK");
					}
				}
			},
		});
	},
);
