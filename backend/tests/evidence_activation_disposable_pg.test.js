"use strict";

/**
 * Disposable PostgreSQL Integration Test Definition for 8G-12B Transactional Evidence Activation.
 *
 * GATED BY DEFAULT: Executes ONLY when RUN_DISPOSABLE_PG_EVIDENCE_ACTIVATION_TESTS=1 is
 * explicitly set with dedicated TEST_PG_* local loopback credentials. Never connects to
 * any database during standard DB-free unit test runs.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const { Client } = require("pg");

const {
	registerDocumentaryEvidence,
	verifyDocumentaryEvidence,
} = require("../src/services/evidence-governance.service");
const {
	activateForm1NormSet,
	activateForm2RateBatch,
} = require("../src/services/evidence-activation.service");
const {
	loadDefaultSchedule,
	parseBillingSnapshot,
} = require("../src/services/billing.service");
const { REQUIRED_RATE_SLOTS } = require("../src/services/rate-provisioning.service");
const {
	resolveHarnessConfig,
	formatCanonicalDestination,
} = require("./harness/disposable_db_harness");
const {
	runStandaloneIntegration,
	verifyBaselineRerun,
} = require("./harness/run_disposable_integration");

const RUN_LIVE_DISPOSABLE = process.env.RUN_DISPOSABLE_PG_EVIDENCE_ACTIVATION_TESTS === "1";

function make12Rates(offset = 0) {
	return REQUIRED_RATE_SLOTS.map((slot, idx) => ({
		...slot,
		mother_rate: Number((idx + 1 + offset).toFixed(2)),
		child_rate: Number((idx + 0.5 + offset).toFixed(2)),
	}));
}

async function assertSavepointTriggerError(client, sql, params, pattern) {
	await client.query("BEGIN");
	try {
		await client.query("SAVEPOINT sp_act_neg");
		let succeeded = false;
		try {
			await client.query(sql, params);
			succeeded = true;
		} catch (err) {
			assert.match(err.message, pattern);
		} finally {
			await client.query("ROLLBACK TO SAVEPOINT sp_act_neg").catch(() => {});
			await client.query("RELEASE SAVEPOINT sp_act_neg").catch(() => {});
		}
		if (succeeded) {
			assert.fail(`Expected PostgreSQL trigger error matching ${pattern}`);
		}
	} finally {
		await client.query("ROLLBACK").catch(() => {});
	}
}

test(
	"8G-12B - Disposable PG Integration: migrations 001..019 -> activation -> snapshot v3 -> supersession -> concurrency",
	{ skip: !RUN_LIVE_DISPOSABLE },
	async () => {
		const validatedConfig = resolveHarnessConfig({}, process.env);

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

				// 1. Register & verify Form 1 and Form 2 evidence
				const ev1 = await registerDocumentaryEvidence({
					client: targetClient,
					input: {
						scope: "COMBINED",
						issuing_authority: "Activation Test Authority",
						document_ref: "ACT-2026-01",
						issue_date: "2026-01-01",
						effective_date: "2026-01-15",
						document_sha256: "1".repeat(64),
						operator_identity: "op-reg",
						reason: "8G-12B PG test",
					},
				});
				await verifyDocumentaryEvidence({
					client: targetClient,
					input: {
						evidence_id: ev1.evidence.id,
						approver_name: "Approver One",
						approver_designation: "Director",
						approval_ref: "APP-ACT-1",
						approved_at: "2026-01-15T09:00:00Z",
						operator_identity: "op-ver",
						reason: "Verify v1",
					},
				});

				// Unverified evidence blocked by Migration 019 trigger
				const evUnverified = await registerDocumentaryEvidence({
					client: targetClient,
					input: {
						scope: "FORM_1_NORMS",
						issuing_authority: "Unverified Authority",
						document_ref: "UNVER-2026-01",
						issue_date: "2026-01-01",
						effective_date: "2026-01-15",
						document_sha256: "2".repeat(64),
						operator_identity: "op-reg",
						reason: "Unverified trigger check",
					},
				});
				await assertSavepointTriggerError(
					targetClient,
					`INSERT INTO public.form_1_norm_sets (
						schedule_id, evidence_id, rice_mother, rice_child, dal_group2_person,
						oil_person_ml, salt_person, norms_sha256, created_by_operator
					) VALUES (1, $1, 0.11, 0.05, 0.03, 2, 0.002, $2, 'op')`,
					[evUnverified.evidence.id, "3".repeat(64)],
					/UNVERIFIED_EVIDENCE/,
				);

				// 2. Activate Form 1 norm set v1 + Form 2 rate batch v1
				const act1 = await activateForm1NormSet({
					client: targetClient,
					input: {
						schedule_code: "ICDS_WB_CENTRE_236_STD",
						evidence_id: ev1.evidence.id,
						norms: { rice_mother: 0.12, rice_child: 0.06, dal_group2_person: 0.035, oil_person_ml: 2.5, salt_person: 0.003 },
						operator_identity: "op-act",
						reason: "Activate v1 Form 1 norms",
					},
					referenceDate: "2026-02-01",
				});
				assert.strictEqual(act1.status, "activated");

				const act2 = await activateForm2RateBatch({
					client: targetClient,
					input: {
						schedule_code: "ICDS_WB_CENTRE_236_STD",
						evidence_id: ev1.evidence.id,
						rates: make12Rates(0),
						operator_identity: "op-act",
						reason: "Activate v1 Form 2 rates",
					},
					referenceDate: "2026-02-01",
				});
				assert.strictEqual(act2.status, "activated");

				const loadedSched = await loadDefaultSchedule(targetClient);
				assert.strictEqual(loadedSched.activeForm1NormSetId, act1.normSet.id);
				assert.strictEqual(loadedSched.form1Norms.rice_mother, 0.12);

				// 3. Submit a DRAFT month and verify Snapshot v3 traceability
				const userRes = await targetClient.query(
					`INSERT INTO public.users (name, email, password_hash, role, is_active)
					 VALUES ('Test User', 'act-test@example.com', 'hash', 'USER', TRUE)
					 RETURNING id`,
				);
				const userId = userRes.rows[0].id;
				const monthRes = await targetClient.query(
					`INSERT INTO public.months (user_id, month, year, status, schedule_id)
					 VALUES ($1, 2, 2026, 'DRAFT', 1)
					 RETURNING id`,
					[userId],
				);
				const monthId = monthRes.rows[0].id;
				await targetClient.query("SELECT fn_submit_month($1, $2)", [monthId, userId]);

				const snapRes = await targetClient.query(
					"SELECT rate_snapshot FROM public.months WHERE id = $1",
					[monthId],
				);
				const snapshotV3 = snapRes.rows[0].rate_snapshot;
				assert.strictEqual(snapshotV3.snapshot_version, 3);
				assert.ok(Number.isInteger(snapshotV3.governance_provenance.active_form1_norm_set_id));
				assert.ok(Number.isInteger(snapshotV3.governance_provenance.active_form2_batch_id));
				assert.strictEqual(
					Number(snapshotV3.governance_provenance.active_form1_norm_set_id),
					Number(act1.normSet.id),
				);
				assert.strictEqual(
					Number(snapshotV3.governance_provenance.active_form2_batch_id),
					Number(act2.batchId),
				);
				const parsedV3 = parseBillingSnapshot(snapshotV3, "CURRENT");
				assert.strictEqual(parsedV3.scheduleConfig.form1Norms.rice_mother, 0.12);

				// 4. Supersede Form 1 norm set with v2 and confirm historical snapshot remains immutable
				const ev2 = await registerDocumentaryEvidence({
					client: targetClient,
					input: {
						scope: "FORM_1_NORMS",
						issuing_authority: "Activation Test Authority",
						document_ref: "ACT-2026-02",
						issue_date: "2026-02-01",
						effective_date: "2026-02-10",
						document_sha256: "4".repeat(64),
						operator_identity: "op-reg",
						reason: "8G-12B supersession test",
					},
				});
				await verifyDocumentaryEvidence({
					client: targetClient,
					input: {
						evidence_id: ev2.evidence.id,
						approver_name: "Approver Two",
						approver_designation: "Director",
						approval_ref: "APP-ACT-2",
						approved_at: "2026-02-10T09:00:00Z",
						operator_identity: "op-ver",
						reason: "Verify v2",
					},
				});

				const act1v2 = await activateForm1NormSet({
					client: targetClient,
					input: {
						schedule_code: "ICDS_WB_CENTRE_236_STD",
						evidence_id: ev2.evidence.id,
						norms: { rice_mother: 0.15, rice_child: 0.07, dal_group2_person: 0.04, oil_person_ml: 3.0, salt_person: 0.004 },
						operator_identity: "op-act",
						reason: "Supersede with v2",
					},
					referenceDate: "2026-02-15",
				});
				assert.strictEqual(act1v2.status, "activated");

				const activeBindings = await targetClient.query(
					`SELECT id, binding_status, evidence_id, superseded_by_binding_id
					 FROM public.schedule_evidence_bindings
					 WHERE schedule_id = 1 AND scope_type = 'FORM_1_NORMS'
					 ORDER BY id ASC`,
				);
				assert.strictEqual(activeBindings.rows.length, 2);
				assert.strictEqual(activeBindings.rows[0].binding_status, "SUPERSEDED");
				assert.strictEqual(activeBindings.rows[0].superseded_by_binding_id, activeBindings.rows[1].id);
				assert.strictEqual(activeBindings.rows[1].binding_status, "ACTIVE");

				const snapAfterRes = await targetClient.query(
					"SELECT rate_snapshot FROM public.months WHERE id = $1",
					[monthId],
				);
				assert.deepStrictEqual(snapAfterRes.rows[0].rate_snapshot, snapshotV3);

				// 5. Concurrent Form 1 activation race serializes cleanly with 1 ACTIVE binding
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
					const raceResults = await Promise.all([
						activateForm1NormSet({
							client: c1,
							input: {
								schedule_code: "ICDS_WB_CENTRE_236_STD",
								evidence_id: ev2.evidence.id,
								norms: { rice_mother: 0.16, rice_child: 0.07, dal_group2_person: 0.04, oil_person_ml: 3.0, salt_person: 0.004 },
								operator_identity: "op-c1",
								reason: "Race 1",
							},
							referenceDate: "2026-02-15",
						}),
						activateForm1NormSet({
							client: c2,
							input: {
								schedule_code: "ICDS_WB_CENTRE_236_STD",
								evidence_id: ev2.evidence.id,
								norms: { rice_mother: 0.17, rice_child: 0.07, dal_group2_person: 0.04, oil_person_ml: 3.0, salt_person: 0.004 },
								operator_identity: "op-c2",
								reason: "Race 2",
							},
							referenceDate: "2026-02-15",
						}),
					]);
					assert.strictEqual(raceResults.filter((r) => r.status === "activated").length, 2);
					const activeCountRes = await targetClient.query(
						`SELECT COUNT(*)::int AS cnt FROM public.schedule_evidence_bindings
						 WHERE schedule_id = 1 AND scope_type = 'FORM_1_NORMS' AND binding_status = 'ACTIVE'`,
					);
					assert.strictEqual(activeCountRes.rows[0].cnt, 1);
				} finally {
					await Promise.allSettled([c1.end(), c2.end()]);
				}
			},
		});
	},
);
