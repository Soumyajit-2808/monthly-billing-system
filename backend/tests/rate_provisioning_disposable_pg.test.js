"use strict";

/**
 * Disposable PostgreSQL Integration Test Definition for 8G-11-6 / 8G-11-13 Form 2 Rate Provisioning.
 *
 * GATED BY DEFAULT: Executes ONLY when RUN_DISPOSABLE_PG_RATE_PROVISIONING_TESTS=1 is
 * explicitly set with dedicated TEST_PG_* local loopback credentials. Never connects to
 * any database during standard DB-free unit test runs.
 */

const test = require("node:test");
const assert = require("node:assert/strict");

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

const RUN_LIVE_DISPOSABLE = process.env.RUN_DISPOSABLE_PG_RATE_PROVISIONING_TESTS === "1";

function buildDisposableTestManifest(overrides = {}, rateOffset = 0) {
	return {
		schedule_code: "ICDS_WB_CENTRE_236_STD",
		provenance: {
			circular_ref: "DISPOSABLE-TEST-CIRCULAR-01",
			issued_by: "Disposable Test Harness",
			issued_date: "2026-01-10",
			effective_date: "2026-02-01",
			document_sha256: "b".repeat(64),
			...(overrides.provenance || {}),
		},
		approval: {
			approver_name: "Disposable Test Approver",
			approver_designation: "Test Reviewer",
			approval_ref: "TEST-APPROVAL-01",
			approved_at: "2026-02-01T09:00:00Z",
			...(overrides.approval || {}),
		},
		operator_identity: "disposable-test-operator",
		reason: "Disposable PostgreSQL integration verification for 8G-11-13",
		rates: REQUIRED_RATE_SLOTS.map((slot, idx) => ({
			...slot,
			mother_rate: Number((idx + 1 + rateOffset).toFixed(2)),
			child_rate: Number((idx + 0.25 + rateOffset).toFixed(2)),
		})),
		...overrides,
	};
}

function normalizeAuditRateSet(rates) {
	return [...rates]
		.map((r) => ({
			rate_status: String(r.rate_status).toUpperCase(),
			menu_group: String(r.menu_group).toUpperCase(),
			category: String(r.category).toUpperCase(),
			mother_rate: Number(r.mother_rate).toFixed(2),
			child_rate: Number(r.child_rate).toFixed(2),
		}))
		.sort((a, b) =>
			`${a.rate_status}|${a.menu_group}|${a.category}`.localeCompare(
				`${b.rate_status}|${b.menu_group}|${b.category}`,
			),
		);
}

async function assertDeniedSqlState42501(client, sql) {
	await client.query("SAVEPOINT sp_priv_check");
	try {
		await client.query(sql);
		assert.fail(`Expected PostgreSQL permission denied (42501) for: ${sql}`);
	} catch (err) {
		assert.strictEqual(err.code, "42501", `Expected SQLSTATE 42501 for '${sql}', got '${err.code}': ${err.message}`);
	} finally {
		await client.query("ROLLBACK TO SAVEPOINT sp_priv_check");
		await client.query("RELEASE SAVEPOINT sp_priv_check");
	}
}

test(
	"8G-11-13 - Disposable PG Integration: bootstrap -> migrate 001..016 -> initial -> snapshot -> revision -> remediation -> privileges",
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

				// Preserve standard baseline rerun NON_EMPTY_CATALOG verification
				await verifyBaselineRerun(targetClient, targetConfig, { logger: console });

				// ----------------------------------------------------------------
				// 1. Initial provisioning, idempotent repeat & conflict rejection
				// ----------------------------------------------------------------
				const initialManifest = buildDisposableTestManifest();
				const initialRes = await provisionForm2Rates({
					client: targetClient,
					manifest: initialManifest,
					mode: "initial",
				});
				assert.strictEqual(initialRes.status, "provisioned");
				assert.strictEqual(initialRes.batchType, "INITIAL");

				const repeatRes = await provisionForm2Rates({
					client: targetClient,
					manifest: initialManifest,
					mode: "initial",
				});
				assert.strictEqual(repeatRes.status, "idempotent_noop");

				const conflictingManifest = buildDisposableTestManifest({}, 5);
				await assert.rejects(
					() =>
						provisionForm2Rates({
							client: targetClient,
							manifest: conflictingManifest,
							mode: "initial",
						}),
					(err) => err.code === "RATE_SET_CONFLICT",
				);

				// ----------------------------------------------------------------
				// 2. Snapshot capture via fn_submit_month() BEFORE revision
				// ----------------------------------------------------------------
				const userRes = await targetClient.query(
					`INSERT INTO public.users (name, email, password_hash, email_verified, role, is_active)
					 VALUES ('Test Worker', 'test.worker@example.local', '$2b$12$placeholderhashplaceholderhashpl', TRUE, 'WORKER', TRUE)
					 RETURNING id`,
				);
				const userId = userRes.rows[0].id;

				const monthRes = await targetClient.query(
					`INSERT INTO public.months (month, year, opening_rice, opening_dal, opening_oil, opening_salt, user_id, schedule_id, status)
					 VALUES (7, 2026, 0, 0, 0, 0, $1, 1, 'DRAFT')
					 RETURNING id`,
					[userId],
				);
				const monthId = monthRes.rows[0].id;

				await targetClient.query("SELECT fn_submit_month($1, $2)", [monthId, userId]);

				const snapBeforeRes = await targetClient.query(
					"SELECT status, rate_snapshot FROM public.months WHERE id = $1",
					[monthId],
				);
				assert.strictEqual(snapBeforeRes.rows[0].status, "SUBMITTED");
				const snapshotBeforeRevision = snapBeforeRes.rows[0].rate_snapshot;
				assert.strictEqual(snapshotBeforeRevision.snapshot_version, 2);
				assert.strictEqual(
					Number(snapshotBeforeRevision.rates_by_status.CURRENT.g1_chatu_mother),
					initialManifest.rates.find(
						(r) => r.rate_status === "CURRENT" && r.menu_group === "GROUP_1" && r.category === "CHATU",
					).mother_rate,
				);

				// ----------------------------------------------------------------
				// 3. Explicit Revision (mode: "update") & audit verification
				// ----------------------------------------------------------------
				const revisedManifest = buildDisposableTestManifest(
					{
						provenance: {
							circular_ref: "DISPOSABLE-TEST-CIRCULAR-02",
							issued_by: "Disposable Test Harness",
							issued_date: "2026-03-01",
							effective_date: "2026-04-01",
							document_sha256: "c".repeat(64),
						},
						reason: "Disposable PG test approved rate revision",
					},
					10,
				);
				const revRes = await provisionForm2Rates({
					client: targetClient,
					manifest: revisedManifest,
					mode: "update",
				});
				assert.strictEqual(revRes.status, "provisioned");
				assert.strictEqual(revRes.batchType, "REVISION");
				assert.strictEqual(revRes.auditOperation, "CLI_FORM2_RATE_UPDATE");

				const batchesRes = await targetClient.query(
					"SELECT id, batch_type FROM public.form_2_rate_batches WHERE schedule_id = 1 ORDER BY id ASC",
				);
				assert.deepStrictEqual(
					batchesRes.rows.map((r) => r.batch_type),
					["INITIAL", "REVISION"],
				);

				const revAuditRes = await targetClient.query(
					`SELECT actor_user_id, actor_attribution_type, operation, old_data, new_data
					 FROM public.admin_audit_log
					 WHERE id = $1`,
					[revRes.auditLogId],
				);
				assert.strictEqual(revAuditRes.rows.length, 1);
				const revAudit = revAuditRes.rows[0];
				assert.strictEqual(revAudit.actor_attribution_type, "CLI_RATE_PROVISION");
				assert.strictEqual(revAudit.actor_user_id, null);
				assert.strictEqual(revAudit.operation, "CLI_FORM2_RATE_UPDATE");
				assert.strictEqual(revAudit.old_data.rates.length, 12);
				assert.strictEqual(revAudit.new_data.rates.length, 12);
				assert.deepStrictEqual(
					normalizeAuditRateSet(revAudit.old_data.rates),
					normalizeAuditRateSet(initialManifest.rates),
				);
				assert.deepStrictEqual(
					normalizeAuditRateSet(revAudit.new_data.rates),
					normalizeAuditRateSet(revisedManifest.rates),
				);

				// Verify submitted month's v2 snapshot remained immutable after revision
				const snapAfterRes = await targetClient.query(
					"SELECT rate_snapshot FROM public.months WHERE id = $1",
					[monthId],
				);
				assert.deepStrictEqual(snapAfterRes.rows[0].rate_snapshot, snapshotBeforeRevision);

				// ----------------------------------------------------------------
				// 4. Historical unaudited-rate remediation on separate test schedule
				// ----------------------------------------------------------------
				const remSchedRes = await targetClient.query(
					`INSERT INTO public.schedules (code, name, description, is_active)
					 VALUES ('ICDS_TEST_REMEDIATE', 'Test Remediation Schedule', 'Isolated schedule for unaudited remediation test', TRUE)
					 RETURNING id`,
				);
				const remScheduleId = remSchedRes.rows[0].id;

				const weekdayGroups = [
					[0, "SUNDAY"],
					[1, "GROUP_1"],
					[2, "GROUP_2"],
					[3, "GROUP_1"],
					[4, "GROUP_2"],
					[5, "GROUP_1"],
					[6, "GROUP_2"],
				];
				for (const [weekday, menuGroup] of weekdayGroups) {
					await targetClient.query(
						`INSERT INTO public.schedule_days (schedule_id, weekday, menu_group)
						 VALUES ($1, $2, $3)`,
						[remScheduleId, weekday, menuGroup],
					);
				}

				const historicalManifest = buildDisposableTestManifest(
					{
						schedule_code: "ICDS_TEST_REMEDIATE",
						provenance: {
							circular_ref: "DISPOSABLE-REMEDIATE-CIRCULAR-01",
							issued_by: "Disposable Test Harness",
							issued_date: "2026-01-05",
							effective_date: "2026-01-15",
							document_sha256: "d".repeat(64),
						},
						reason: "Disposable PG historical unaudited rate remediation",
					},
					20,
				);

				for (const r of historicalManifest.rates) {
					await targetClient.query(
						`INSERT INTO public.form_2_rates (category, rate_status, schedule_id, menu_group, mother_rate, child_rate)
						 VALUES ($1, $2, $3, $4, $5, $6)`,
						[r.category, r.rate_status, remScheduleId, r.menu_group, r.mother_rate, r.child_rate],
					);
				}

				await assert.rejects(
					() =>
						provisionForm2Rates({
							client: targetClient,
							manifest: historicalManifest,
							mode: "initial",
						}),
					(err) => err.code === "UNAUDITED_EXISTING_RATES",
				);

				await assert.rejects(
					() =>
						provisionForm2Rates({
							client: targetClient,
							manifest: historicalManifest,
							mode: "update",
						}),
					(err) => err.code === "UNAUDITED_EXISTING_RATES",
				);

				const remRes = await provisionForm2Rates({
					client: targetClient,
					manifest: historicalManifest,
					mode: "remediate",
				});
				assert.strictEqual(remRes.status, "provisioned");
				assert.strictEqual(remRes.batchType, "REMEDIATION");

				const remAuditRes = await targetClient.query(
					`SELECT actor_user_id, actor_attribution_type, old_data
					 FROM public.admin_audit_log
					 WHERE id = $1`,
					[remRes.auditLogId],
				);
				assert.strictEqual(remAuditRes.rows[0].actor_attribution_type, "CLI_RATE_PROVISION");
				assert.strictEqual(remAuditRes.rows[0].actor_user_id, null);
				assert.strictEqual(remAuditRes.rows[0].old_data.prior_provenance_status, "UNAUDITED_HISTORICAL");
				assert.strictEqual(remAuditRes.rows[0].old_data.rates.length, 12);

				// ----------------------------------------------------------------
				// 5. Live PostgreSQL privilege enforcement (app_user, if present & assumable)
				// ----------------------------------------------------------------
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
				if (!appUserExists) {
					console.log("SKIP_PRIVILEGE_CHECK: Role 'app_user' does not exist on local test cluster.");
				} else if (!canAssumeAppUser) {
					console.log("SKIP_PRIVILEGE_CHECK: Current test role cannot assume 'app_user' without modifying cluster-global roles.");
				} else {
					await targetClient.query("BEGIN");
					try {
						await targetClient.query("SET LOCAL ROLE app_user");
						const selRates = await targetClient.query("SELECT COUNT(*)::int AS cnt FROM public.form_2_rates");
						assert.ok(selRates.rows[0].cnt >= 12);

						const selBatches = await targetClient.query(
							"SELECT COUNT(*)::int AS cnt FROM public.form_2_rate_batches",
						);
						assert.ok(selBatches.rows[0].cnt >= 2);

						await assertDeniedSqlState42501(
							targetClient,
							`INSERT INTO public.form_2_rates (category, rate_status, schedule_id, menu_group, mother_rate, child_rate)
							 VALUES ('EGG', 'CURRENT', 1, 'GROUP_1', 1.00, 1.00)`,
						);
						await assertDeniedSqlState42501(
							targetClient,
							"UPDATE public.form_2_rates SET mother_rate = 9.99 WHERE schedule_id = 1",
						);
						await assertDeniedSqlState42501(
							targetClient,
							"DELETE FROM public.form_2_rates WHERE schedule_id = 1",
						);
						await assertDeniedSqlState42501(
							targetClient,
							"TRUNCATE TABLE public.form_2_rates",
						);

						await assertDeniedSqlState42501(
							targetClient,
							`INSERT INTO public.form_2_rate_batches (
								schedule_id, batch_type, circular_ref, issued_by, issued_date, effective_date,
								document_sha256, payload_sha256, rates_payload,
								approver_name, approver_designation, approval_ref, approved_at,
								operator_identity, reason
							) VALUES (
								1, 'INITIAL', 'FORGED', 'FORGED', '2026-01-01', '2026-01-01',
								'${"e".repeat(64)}', '${"e".repeat(64)}', '[]'::jsonb,
								'FORGED', 'FORGED', 'FORGED', NOW(), 'FORGED', 'FORGED'
							)`,
						);
						await assertDeniedSqlState42501(
							targetClient,
							"UPDATE public.form_2_rate_batches SET reason = 'FORGED' WHERE schedule_id = 1",
						);
						await assertDeniedSqlState42501(
							targetClient,
							"DELETE FROM public.form_2_rate_batches WHERE schedule_id = 1",
						);
						await assertDeniedSqlState42501(
							targetClient,
							"TRUNCATE TABLE public.form_2_rate_batches",
						);
					} finally {
						await targetClient.query("ROLLBACK");
					}
				}
			},
		});
	},
);
