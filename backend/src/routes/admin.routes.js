const express = require("express");
const defaultPool = require("../../db");
const { authenticateToken, createRequireAdmin, requireAdmin: defaultRequireAdmin } = require("../middleware/auth.middleware");
const { acquireMonthLock, acquireRoleMutationLock } = require("../utils/month-lock");
const { handleDatabaseError } = require("../utils/db-error-handler");

const HEADCOUNT_FIELDS = [
	"pregnant_mothers",
	"lactating_mothers",
	"boys_6m_3y",
	"girls_6m_3y",
	"boys_3y_6y",
	"girls_3y_6y",
];

const COMMODITY_FIELDS = [
	"rice_received",
	"dal_received",
	"oil_received",
	"salt_received",
];

const PROHIBITED_CORRECTION_FIELDS = [
	"id",
	"month_id",
	"date",
	"is_standard_issue_confirmed",
	"issue_confirmation_hash",
	"confirmed_at",
	"confirmed_by",
];

/**
 * Creates the administrative router with configurable database pool.
 *
 * @param {import('pg').Pool} dbPool
 * @returns {import('express').Router}
 */
function createAdminRouter(dbPool = defaultPool) {
	const router = express.Router();
	const requireAdminMiddleware = dbPool === defaultPool ? defaultRequireAdmin : createRequireAdmin(dbPool);

	router.use(authenticateToken);
	router.use(requireAdminMiddleware);

	// =========================================================================
	// 1. ADMINISTRATIVE DAILY-RECORD CORRECTION (PATCH)
	// =========================================================================
	router.patch("/daily-records/:recordId", async (req, res) => {
		const rId = Number(req.params.recordId);
		if (!Number.isInteger(rId) || rId <= 0) {
			return res.status(400).json({ status: "error", message: "Invalid record ID" });
		}

		// Administrative reason is mandatory
		const reason = typeof req.body.reason === "string" ? req.body.reason.trim() : "";
		if (reason.length === 0) {
			return res.status(400).json({
				status: "error",
				message: "Administrative reason is required",
			});
		}

		// Reject attempts to alter prohibited confirmation or identity fields
		for (const field of PROHIBITED_CORRECTION_FIELDS) {
			if (req.body[field] !== undefined) {
				return res.status(400).json({
					status: "error",
					message: `Cannot alter confirmation or identity field '${field}' via administrative correction`,
				});
			}
		}

		// Validate status if provided
		if (req.body.status !== undefined && !["WORKING", "HOLIDAY"].includes(req.body.status)) {
			return res.status(400).json({
				status: "error",
				message: "Status must be 'WORKING' or 'HOLIDAY'",
			});
		}

		// Validate headcount fields if provided
		for (const field of HEADCOUNT_FIELDS) {
			if (req.body[field] !== undefined && req.body[field] !== null && req.body[field] !== "") {
				const val = Number(req.body[field]);
				if (!Number.isInteger(val) || val < 0) {
					return res.status(400).json({
						status: "error",
						message: `${field} must be a non-negative integer`,
					});
				}
			}
		}

		// Validate commodity receipt fields if provided
		for (const field of COMMODITY_FIELDS) {
			if (req.body[field] !== undefined && req.body[field] !== null && req.body[field] !== "") {
				const val = Number(req.body[field]);
				if (!Number.isFinite(val) || val < 0) {
					return res.status(400).json({
						status: "error",
						message: `${field} must be a non-negative number`,
					});
				}
			}
		}

		const actorId = req.user && req.user.userId;
		const client = await dbPool.connect();
		try {
			await client.query("BEGIN");

			// Step 1: Revalidate actor inside transaction with FOR SHARE
			const actorRes = await client.query(
				"SELECT id, role, is_active FROM public.users WHERE id = $1 FOR SHARE",
				[actorId],
			);
			if (actorRes.rows.length === 0 || !actorRes.rows[0].is_active || actorRes.rows[0].role !== "ADMIN") {
				await client.query("ROLLBACK");
				return res.status(403).json({
					status: "error",
					message: "UNAUTHORIZED_ACTOR: Actor is not an active administrator inside transaction",
				});
			}

			// Step 2: Locate target daily record to identify parent month
			const recCheck = await client.query(
				"SELECT id, month_id FROM daily_records WHERE id = $1",
				[rId],
			);
			if (recCheck.rows.length === 0) {
				await client.query("ROLLBACK");
				return res.status(404).json({ status: "error", message: "Daily record not found" });
			}
			const monthId = recCheck.rows[0].month_id;

			// Step 3: Acquire Month Advisory Lock
			await acquireMonthLock(client, monthId);

			// Step 4: Parent month row FOR UPDATE (Lifecycle check: must be DRAFT)
			const monthRes = await client.query(
				"SELECT id, month, year, status FROM months WHERE id = $1 FOR UPDATE",
				[monthId],
			);
			if (monthRes.rows.length === 0) {
				await client.query("ROLLBACK");
				return res.status(404).json({ status: "error", message: "Parent month not found" });
			}
			const monthRow = monthRes.rows[0];
			if (monthRow.status !== "DRAFT") {
				await client.query("ROLLBACK");
				return res.status(409).json({
					status: "error",
					message: `MONTH_NOT_IN_DRAFT: Parent month is ${monthRow.status}. Only DRAFT months can be administratively modified.`,
				});
			}

			// Step 5: Child daily record row FOR UPDATE
			const childRes = await client.query(
				`SELECT 
					id, month_id, date::text AS date, status,
					pregnant_mothers, lactating_mothers, boys_6m_3y, girls_6m_3y, boys_3y_6y, girls_3y_6y,
					rice_received, dal_received, oil_received, salt_received,
					is_standard_issue_confirmed, issue_confirmation_hash, confirmed_at, confirmed_by
				FROM daily_records
				WHERE id = $1 AND month_id = $2
				FOR UPDATE`,
				[rId, monthId],
			);
			if (childRes.rows.length === 0) {
				await client.query("ROLLBACK");
				return res.status(404).json({ status: "error", message: "Daily record not found in parent month" });
			}
			const oldRecord = childRes.rows[0];

			// Revalidate confirmation lifecycle: Confirmed records CANNOT be edited
			if (oldRecord.is_standard_issue_confirmed === true) {
				await client.query("ROLLBACK");
				return res.status(409).json({
					status: "error",
					message: "CANNOT_MODIFY_CONFIRMED_RECORD: Confirmed daily records cannot be edited or deleted by administrative correction.",
				});
			}

			// Compute updated field values
			const newStatus = req.body.status !== undefined ? req.body.status : oldRecord.status;
			const newPregnant = req.body.pregnant_mothers !== undefined ? Number(req.body.pregnant_mothers) : oldRecord.pregnant_mothers;
			const newLactating = req.body.lactating_mothers !== undefined ? Number(req.body.lactating_mothers) : oldRecord.lactating_mothers;
			const newBoys6m = req.body.boys_6m_3y !== undefined ? Number(req.body.boys_6m_3y) : oldRecord.boys_6m_3y;
			const newGirls6m = req.body.girls_6m_3y !== undefined ? Number(req.body.girls_6m_3y) : oldRecord.girls_6m_3y;
			const newBoys3y = req.body.boys_3y_6y !== undefined ? Number(req.body.boys_3y_6y) : oldRecord.boys_3y_6y;
			const newGirls3y = req.body.girls_3y_6y !== undefined ? Number(req.body.girls_3y_6y) : oldRecord.girls_3y_6y;
			const newRice = req.body.rice_received !== undefined ? Number(req.body.rice_received) : oldRecord.rice_received;
			const newDal = req.body.dal_received !== undefined ? Number(req.body.dal_received) : oldRecord.dal_received;
			const newOil = req.body.oil_received !== undefined ? Number(req.body.oil_received) : oldRecord.oil_received;
			const newSalt = req.body.salt_received !== undefined ? Number(req.body.salt_received) : oldRecord.salt_received;

			// Step 6: Execute daily record update
			const updateRes = await client.query(
				`UPDATE daily_records SET
					status = $1,
					pregnant_mothers = $2,
					lactating_mothers = $3,
					boys_6m_3y = $4,
					girls_6m_3y = $5,
					boys_3y_6y = $6,
					girls_3y_6y = $7,
					rice_received = $8,
					dal_received = $9,
					oil_received = $10,
					salt_received = $11
				WHERE id = $12
				RETURNING
					id, month_id, date::text AS date, status,
					pregnant_mothers, lactating_mothers, boys_6m_3y, girls_6m_3y, boys_3y_6y, girls_3y_6y,
					rice_received, dal_received, oil_received, salt_received,
					is_standard_issue_confirmed, issue_confirmation_hash, confirmed_at, confirmed_by`,
				[
					newStatus, newPregnant, newLactating, newBoys6m, newGirls6m, newBoys3y, newGirls3y,
					newRice, newDal, newOil, newSalt, rId,
				],
			);
			const updatedRecord = updateRes.rows[0];

			// Step 7: Construct old and new snapshots and insert audit log record
			const oldSnapshot = {
				status: oldRecord.status,
				pregnant_mothers: oldRecord.pregnant_mothers,
				lactating_mothers: oldRecord.lactating_mothers,
				boys_6m_3y: oldRecord.boys_6m_3y,
				girls_6m_3y: oldRecord.girls_6m_3y,
				boys_3y_6y: oldRecord.boys_3y_6y,
				girls_3y_6y: oldRecord.girls_3y_6y,
				rice_received: Number(oldRecord.rice_received),
				dal_received: Number(oldRecord.dal_received),
				oil_received: Number(oldRecord.oil_received),
				salt_received: Number(oldRecord.salt_received),
			};
			const newSnapshot = {
				status: updatedRecord.status,
				pregnant_mothers: updatedRecord.pregnant_mothers,
				lactating_mothers: updatedRecord.lactating_mothers,
				boys_6m_3y: updatedRecord.boys_6m_3y,
				girls_6m_3y: updatedRecord.girls_6m_3y,
				boys_3y_6y: updatedRecord.boys_3y_6y,
				girls_3y_6y: updatedRecord.girls_3y_6y,
				rice_received: Number(updatedRecord.rice_received),
				dal_received: Number(updatedRecord.dal_received),
				oil_received: Number(updatedRecord.oil_received),
				salt_received: Number(updatedRecord.salt_received),
			};
			const metadata = {
				ip: req.ip,
				userAgent: req.get("user-agent") || null,
				endpoint: req.originalUrl,
			};

			await client.query(
				`INSERT INTO public.admin_audit_log (
					actor_user_id, actor_attribution_type, operation,
					month_id, daily_record_id, old_data, new_data, reason, metadata
				) VALUES ($1, 'APPLICATION', 'DAILY_RECORD_CORRECTION', $2, $3, $4, $5, $6, $7)`,
				[
					actorId,
					monthId,
					rId,
					JSON.stringify(oldSnapshot),
					JSON.stringify(newSnapshot),
					reason,
					JSON.stringify(metadata),
				],
			);

			await client.query("COMMIT");
			return res.json({
				status: "ok",
				message: "Daily record administratively corrected",
				dailyRecord: updatedRecord,
			});
		} catch (error) {
			await client.query("ROLLBACK");
			return handleDatabaseError(error, res);
		} finally {
			client.release();
		}
	});

	// =========================================================================
	// 2. ADMINISTRATIVE DAILY-RECORD DELETION (DELETE)
	// =========================================================================
	router.delete("/daily-records/:recordId", async (req, res) => {
		const rId = Number(req.params.recordId);
		if (!Number.isInteger(rId) || rId <= 0) {
			return res.status(400).json({ status: "error", message: "Invalid record ID" });
		}

		// Administrative reason is mandatory
		const reason = typeof req.body.reason === "string" ? req.body.reason.trim() : "";
		if (reason.length === 0) {
			return res.status(400).json({
				status: "error",
				message: "Administrative reason is required",
			});
		}

		const actorId = req.user && req.user.userId;
		const client = await dbPool.connect();
		try {
			await client.query("BEGIN");

			// Step 1: Revalidate actor inside transaction with FOR SHARE
			const actorRes = await client.query(
				"SELECT id, role, is_active FROM public.users WHERE id = $1 FOR SHARE",
				[actorId],
			);
			if (actorRes.rows.length === 0 || !actorRes.rows[0].is_active || actorRes.rows[0].role !== "ADMIN") {
				await client.query("ROLLBACK");
				return res.status(403).json({
					status: "error",
					message: "UNAUTHORIZED_ACTOR: Actor is not an active administrator inside transaction",
				});
			}

			// Step 2: Locate target daily record to identify parent month
			const recCheck = await client.query(
				"SELECT id, month_id FROM daily_records WHERE id = $1",
				[rId],
			);
			if (recCheck.rows.length === 0) {
				await client.query("ROLLBACK");
				return res.status(404).json({ status: "error", message: "Daily record not found" });
			}
			const monthId = recCheck.rows[0].month_id;

			// Step 3: Acquire Month Advisory Lock
			await acquireMonthLock(client, monthId);

			// Step 4: Parent month row FOR UPDATE (Lifecycle check: must be DRAFT)
			const monthRes = await client.query(
				"SELECT id, month, year, status FROM months WHERE id = $1 FOR UPDATE",
				[monthId],
			);
			if (monthRes.rows.length === 0) {
				await client.query("ROLLBACK");
				return res.status(404).json({ status: "error", message: "Parent month not found" });
			}
			const monthRow = monthRes.rows[0];
			if (monthRow.status !== "DRAFT") {
				await client.query("ROLLBACK");
				return res.status(409).json({
					status: "error",
					message: `MONTH_NOT_IN_DRAFT: Parent month is ${monthRow.status}. Only DRAFT months can be administratively modified.`,
				});
			}

			// Step 5: Child daily record row FOR UPDATE
			const childRes = await client.query(
				`SELECT 
					id, month_id, date::text AS date, status,
					pregnant_mothers, lactating_mothers, boys_6m_3y, girls_6m_3y, boys_3y_6y, girls_3y_6y,
					rice_received, dal_received, oil_received, salt_received,
					is_standard_issue_confirmed, issue_confirmation_hash, confirmed_at, confirmed_by
				FROM daily_records
				WHERE id = $1 AND month_id = $2
				FOR UPDATE`,
				[rId, monthId],
			);
			if (childRes.rows.length === 0) {
				await client.query("ROLLBACK");
				return res.status(404).json({ status: "error", message: "Daily record not found in parent month" });
			}
			const deletedRecord = childRes.rows[0];

			// Revalidate confirmation lifecycle: Confirmed records CANNOT be deleted
			if (deletedRecord.is_standard_issue_confirmed === true) {
				await client.query("ROLLBACK");
				return res.status(409).json({
					status: "error",
					message: "CANNOT_MODIFY_CONFIRMED_RECORD: Confirmed daily records cannot be edited or deleted by administrative correction.",
				});
			}

			// Step 6: Delete daily record
			await client.query("DELETE FROM daily_records WHERE id = $1", [rId]);

			// Step 7: Construct snapshot of deleted record and insert audit log record
			const oldSnapshot = {
				id: deletedRecord.id,
				month_id: deletedRecord.month_id,
				date: deletedRecord.date,
				status: deletedRecord.status,
				pregnant_mothers: deletedRecord.pregnant_mothers,
				lactating_mothers: deletedRecord.lactating_mothers,
				boys_6m_3y: deletedRecord.boys_6m_3y,
				girls_6m_3y: deletedRecord.girls_6m_3y,
				boys_3y_6y: deletedRecord.boys_3y_6y,
				girls_3y_6y: deletedRecord.girls_3y_6y,
				rice_received: Number(deletedRecord.rice_received),
				dal_received: Number(deletedRecord.dal_received),
				oil_received: Number(deletedRecord.oil_received),
				salt_received: Number(deletedRecord.salt_received),
			};
			const metadata = {
				ip: req.ip,
				userAgent: req.get("user-agent") || null,
				endpoint: req.originalUrl,
			};

			await client.query(
				`INSERT INTO public.admin_audit_log (
					actor_user_id, actor_attribution_type, operation,
					month_id, daily_record_id, old_data, new_data, reason, metadata
				) VALUES ($1, 'APPLICATION', 'DAILY_RECORD_DELETION', $2, $3, $4, NULL, $5, $6)`,
				[
					actorId,
					monthId,
					rId,
					JSON.stringify(oldSnapshot),
					reason,
					JSON.stringify(metadata),
				],
			);

			await client.query("COMMIT");
			return res.json({
				status: "ok",
				message: "Daily record administratively deleted",
				deletedRecordId: rId,
			});
		} catch (error) {
			await client.query("ROLLBACK");
			return handleDatabaseError(error, res);
		} finally {
			client.release();
		}
	});

	// =========================================================================
	// 3. USER ROLE GOVERNANCE (PATCH /users/:userId/role)
	// =========================================================================
	router.patch("/users/:userId/role", async (req, res) => {
		const targetUserId = Number(req.params.userId);
		if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
			return res.status(400).json({ status: "error", message: "Invalid user ID" });
		}

		const { role: requestedRole } = req.body;
		if (!requestedRole || !["WORKER", "ADMIN"].includes(requestedRole)) {
			return res.status(400).json({
				status: "error",
				message: "Invalid role. Supported roles are 'WORKER' and 'ADMIN'",
			});
		}

		const reason = typeof req.body.reason === "string" ? req.body.reason.trim() : "";
		if (reason.length === 0) {
			return res.status(400).json({
				status: "error",
				message: "Administrative reason is required",
			});
		}

		const actorId = req.user && req.user.userId;
		const client = await dbPool.connect();
		try {
			await client.query("BEGIN");

			// Step 1: Acquire role_mutation_lock
			await acquireRoleMutationLock(client);

			// Step 2: Actor user row FOR SHARE (Revalidate actor inside transaction)
			const actorRes = await client.query(
				"SELECT id, role, is_active FROM public.users WHERE id = $1 FOR SHARE",
				[actorId],
			);
			if (actorRes.rows.length === 0 || !actorRes.rows[0].is_active || actorRes.rows[0].role !== "ADMIN") {
				await client.query("ROLLBACK");
				return res.status(403).json({
					status: "error",
					message: "UNAUTHORIZED_ACTOR: Actor is not an active administrator inside transaction",
				});
			}

			// Step 3: Target user row FOR UPDATE
			const targetRes = await client.query(
				"SELECT id, name, email, role, is_active FROM public.users WHERE id = $1 FOR UPDATE",
				[targetUserId],
			);
			if (targetRes.rows.length === 0) {
				await client.query("ROLLBACK");
				return res.status(404).json({ status: "error", message: "Target user not found" });
			}
			const targetUser = targetRes.rows[0];

			// Step 4: Sole active admin check (prevent demoting the last active administrator)
			if (targetUser.role === "ADMIN" && targetUser.is_active && requestedRole === "WORKER") {
				const remainingRes = await client.query(
					"SELECT COUNT(*)::int AS count FROM public.users WHERE role = 'ADMIN' AND is_active = true AND id <> $1",
					[targetUserId],
				);
				const remainingCount = remainingRes.rows[0].count;
				if (remainingCount < 1) {
					await client.query("ROLLBACK");
					return res.status(409).json({
						status: "error",
						message: "CANNOT_REMOVE_LAST_ACTIVE_ADMIN: At least one active administrator must remain.",
					});
				}
			}

			// Step 5: Perform user role mutation
			const updateRes = await client.query(
				"UPDATE public.users SET role = $1 WHERE id = $2 RETURNING id, name, email, role, is_active",
				[requestedRole, targetUserId],
			);
			const updatedUser = updateRes.rows[0];

			// Step 6: Insert immutable audit log record
			const operation = requestedRole === "ADMIN" ? "ADMIN_ROLE_PROMOTION" : "ADMIN_ROLE_DEMOTION";
			const oldSnapshot = { role: targetUser.role, is_active: targetUser.is_active };
			const newSnapshot = { role: updatedUser.role, is_active: updatedUser.is_active };
			const metadata = {
				ip: req.ip,
				userAgent: req.get("user-agent") || null,
				endpoint: req.originalUrl,
			};

			await client.query(
				`INSERT INTO public.admin_audit_log (
					actor_user_id, actor_attribution_type, operation,
					target_user_id, old_data, new_data, reason, metadata
				) VALUES ($1, 'APPLICATION', $2, $3, $4, $5, $6, $7)`,
				[
					actorId,
					operation,
					targetUserId,
					JSON.stringify(oldSnapshot),
					JSON.stringify(newSnapshot),
					reason,
					JSON.stringify(metadata),
				],
			);

			await client.query("COMMIT");
			return res.json({
				status: "ok",
				message: `User role updated to ${requestedRole} successfully`,
				user: updatedUser,
			});
		} catch (error) {
			await client.query("ROLLBACK");
			return handleDatabaseError(error, res);
		} finally {
			client.release();
		}
	});

	// =========================================================================
	// 4. USER STATUS GOVERNANCE (PATCH /users/:userId/status)
	// =========================================================================
	router.patch("/users/:userId/status", async (req, res) => {
		const targetUserId = Number(req.params.userId);
		if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
			return res.status(400).json({ status: "error", message: "Invalid user ID" });
		}

		if (typeof req.body.is_active !== "boolean") {
			return res.status(400).json({
				status: "error",
				message: "Field 'is_active' must be a boolean (true or false)",
			});
		}
		const newStatus = req.body.is_active;

		const reason = typeof req.body.reason === "string" ? req.body.reason.trim() : "";
		if (reason.length === 0) {
			return res.status(400).json({
				status: "error",
				message: "Administrative reason is required",
			});
		}

		const actorId = req.user && req.user.userId;
		const client = await dbPool.connect();
		try {
			await client.query("BEGIN");

			// Step 1: Acquire role_mutation_lock
			await acquireRoleMutationLock(client);

			// Step 2: Actor user row FOR SHARE (Revalidate actor inside transaction)
			const actorRes = await client.query(
				"SELECT id, role, is_active FROM public.users WHERE id = $1 FOR SHARE",
				[actorId],
			);
			if (actorRes.rows.length === 0 || !actorRes.rows[0].is_active || actorRes.rows[0].role !== "ADMIN") {
				await client.query("ROLLBACK");
				return res.status(403).json({
					status: "error",
					message: "UNAUTHORIZED_ACTOR: Actor is not an active administrator inside transaction",
				});
			}

			// Step 3: Target user row FOR UPDATE
			const targetRes = await client.query(
				"SELECT id, name, email, role, is_active FROM public.users WHERE id = $1 FOR UPDATE",
				[targetUserId],
			);
			if (targetRes.rows.length === 0) {
				await client.query("ROLLBACK");
				return res.status(404).json({ status: "error", message: "Target user not found" });
			}
			const targetUser = targetRes.rows[0];

			// Step 4: Sole active admin check (prevent deactivating the last active administrator)
			if (targetUser.role === "ADMIN" && targetUser.is_active && newStatus === false) {
				const remainingRes = await client.query(
					"SELECT COUNT(*)::int AS count FROM public.users WHERE role = 'ADMIN' AND is_active = true AND id <> $1",
					[targetUserId],
				);
				const remainingCount = remainingRes.rows[0].count;
				if (remainingCount < 1) {
					await client.query("ROLLBACK");
					return res.status(409).json({
						status: "error",
						message: "CANNOT_DEACTIVATE_LAST_ACTIVE_ADMIN: At least one active administrator must remain.",
					});
				}
			}

			// Step 5: Perform user status mutation
			const updateRes = await client.query(
				"UPDATE public.users SET is_active = $1 WHERE id = $2 RETURNING id, name, email, role, is_active",
				[newStatus, targetUserId],
			);
			const updatedUser = updateRes.rows[0];

			// Step 6: Insert immutable audit log record
			const operation = newStatus ? "ADMIN_ACCOUNT_REACTIVATION" : "ADMIN_ACCOUNT_DEACTIVATION";
			const oldSnapshot = { role: targetUser.role, is_active: targetUser.is_active };
			const newSnapshot = { role: updatedUser.role, is_active: updatedUser.is_active };
			const metadata = {
				ip: req.ip,
				userAgent: req.get("user-agent") || null,
				endpoint: req.originalUrl,
			};

			await client.query(
				`INSERT INTO public.admin_audit_log (
					actor_user_id, actor_attribution_type, operation,
					target_user_id, old_data, new_data, reason, metadata
				) VALUES ($1, 'APPLICATION', $2, $3, $4, $5, $6, $7)`,
				[
					actorId,
					operation,
					targetUserId,
					JSON.stringify(oldSnapshot),
					JSON.stringify(newSnapshot),
					reason,
					JSON.stringify(metadata),
				],
			);

			await client.query("COMMIT");
			return res.json({
				status: "ok",
				message: `User account ${newStatus ? "reactivated" : "deactivated"} successfully`,
				user: updatedUser,
			});
		} catch (error) {
			await client.query("ROLLBACK");
			return handleDatabaseError(error, res);
		} finally {
			client.release();
		}
	});

	return router;
}

const defaultAdminRouter = createAdminRouter(defaultPool);
defaultAdminRouter.createAdminRouter = createAdminRouter;

module.exports = defaultAdminRouter;
module.exports.createAdminRouter = createAdminRouter;
