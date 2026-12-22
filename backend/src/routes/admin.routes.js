const express = require("express");
const crypto = require("node:crypto");
const defaultPool = require("../../db");
const { authenticateToken, createRequireAdmin, requireAdmin: defaultRequireAdmin } = require("../middleware/auth.middleware");
const { acquireMonthLock, acquireRoleMutationLock } = require("../utils/month-lock");
const { handleDatabaseError } = require("../utils/db-error-handler");
const { escapeSqlWildcards, redactSensitiveData } = require("../utils/sanitizer");
const { sendPasswordResetEmail: defaultSendPasswordResetEmail } = require("../services/email.service");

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

function parseStrictNumericField(raw, { integer = false, min = 0 } = {}) {
	if (typeof raw === "boolean" || raw === null || typeof raw === "object") {
		return { valid: false };
	}
	if (typeof raw === "string") {
		if (raw.trim() === "") {
			return { valid: false };
		}
	} else if (typeof raw !== "number") {
		return { valid: false };
	}
	const val = Number(raw);
	if (!Number.isFinite(val)) {
		return { valid: false };
	}
	if (integer && !Number.isInteger(val)) {
		return { valid: false };
	}
	if (min !== null && val < min) {
		return { valid: false };
	}
	return { valid: true, value: val };
}

/**
 * Creates the administrative router with configurable database pool and services.
 *
 * @param {import('pg').Pool} dbPool
 * @param {object} [options]
 * @param {Function} [options.sendPasswordResetEmail]
 * @returns {import('express').Router}
 */
function createAdminRouter(dbPool = defaultPool, options = {}) {
	const router = express.Router();
	const requireAdminMiddleware = dbPool === defaultPool ? defaultRequireAdmin : createRequireAdmin(dbPool);
	const sendResetEmail = (options && options.sendPasswordResetEmail) || defaultSendPasswordResetEmail;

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

		const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};

		// Administrative reason is mandatory
		const reason = typeof body.reason === "string" ? body.reason.trim() : "";
		if (reason.length === 0) {
			return res.status(400).json({
				status: "error",
				message: "Administrative reason is required",
			});
		}

		// Reject attempts to alter prohibited confirmation or identity fields
		for (const field of PROHIBITED_CORRECTION_FIELDS) {
			if (body[field] !== undefined) {
				return res.status(400).json({
					status: "error",
					message: `Cannot alter confirmation or identity field '${field}' via administrative correction`,
				});
			}
		}

		// Validate status if provided
		if (body.status !== undefined && !["WORKING", "HOLIDAY"].includes(body.status)) {
			return res.status(400).json({
				status: "error",
				message: "Status must be 'WORKING' or 'HOLIDAY'",
			});
		}

		const parsedUpdates = {};

		// Validate headcount fields if provided (strict non-negative integer; rejects null, "", whitespace, booleans)
		for (const field of HEADCOUNT_FIELDS) {
			if (body[field] !== undefined) {
				const parsed = parseStrictNumericField(body[field], { integer: true, min: 0 });
				if (!parsed.valid) {
					return res.status(400).json({
						status: "error",
						message: `${field} must be a non-negative integer`,
					});
				}
				parsedUpdates[field] = parsed.value;
			}
		}

		// Validate commodity receipt fields if provided (finite number; negative values allowed for loans/adjustments; rejects null, "", whitespace, booleans)
		for (const field of COMMODITY_FIELDS) {
			if (body[field] !== undefined) {
				const parsed = parseStrictNumericField(body[field], { integer: false, min: null });
				if (!parsed.valid) {
					return res.status(400).json({
						status: "error",
						message: `${field} must be a finite number`,
					});
				}
				parsedUpdates[field] = parsed.value;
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

			// Compute updated field values from strictly validated inputs
			const newStatus = body.status !== undefined ? body.status : oldRecord.status;
			const newPregnant = parsedUpdates.pregnant_mothers !== undefined ? parsedUpdates.pregnant_mothers : oldRecord.pregnant_mothers;
			const newLactating = parsedUpdates.lactating_mothers !== undefined ? parsedUpdates.lactating_mothers : oldRecord.lactating_mothers;
			const newBoys6m = parsedUpdates.boys_6m_3y !== undefined ? parsedUpdates.boys_6m_3y : oldRecord.boys_6m_3y;
			const newGirls6m = parsedUpdates.girls_6m_3y !== undefined ? parsedUpdates.girls_6m_3y : oldRecord.girls_6m_3y;
			const newBoys3y = parsedUpdates.boys_3y_6y !== undefined ? parsedUpdates.boys_3y_6y : oldRecord.boys_3y_6y;
			const newGirls3y = parsedUpdates.girls_3y_6y !== undefined ? parsedUpdates.girls_3y_6y : oldRecord.girls_3y_6y;
			const newRice = parsedUpdates.rice_received !== undefined ? parsedUpdates.rice_received : oldRecord.rice_received;
			const newDal = parsedUpdates.dal_received !== undefined ? parsedUpdates.dal_received : oldRecord.dal_received;
			const newOil = parsedUpdates.oil_received !== undefined ? parsedUpdates.oil_received : oldRecord.oil_received;
			const newSalt = parsedUpdates.salt_received !== undefined ? parsedUpdates.salt_received : oldRecord.salt_received;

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
	// 3. ADMINISTRATIVE USER LISTING & SEARCH (GET /users)
	// =========================================================================
	router.get("/users", async (req, res) => {
		try {
			// 1. Pagination validation
			let page = 1;
			if (req.query.page !== undefined) {
				const parsedPage = Number(req.query.page);
				if (!Number.isInteger(parsedPage) || parsedPage < 1) {
					return res.status(400).json({
						status: "error",
						message: "Invalid page parameter. Must be an integer >= 1",
					});
				}
				page = parsedPage;
			}

			let limit = 20;
			if (req.query.limit !== undefined) {
				const parsedLimit = Number(req.query.limit);
				if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 100) {
					return res.status(400).json({
						status: "error",
						message: "Invalid limit parameter. Must be an integer between 1 and 100",
					});
				}
				limit = parsedLimit;
			}

			// 2. Role filter validation
			let roleFilter = null;
			if (req.query.role !== undefined) {
				const rawRole = typeof req.query.role === "string" ? req.query.role.trim().toUpperCase() : "";
				if (rawRole !== "WORKER" && rawRole !== "ADMIN") {
					return res.status(400).json({
						status: "error",
						message: "Invalid role parameter. Allowed values: WORKER, ADMIN",
					});
				}
				roleFilter = rawRole;
			}

			// 3. Active status filter validation
			let isActiveFilter = null;
			if (req.query.is_active !== undefined) {
				const rawActive = typeof req.query.is_active === "string" ? req.query.is_active.trim().toLowerCase() : "";
				if (rawActive !== "true" && rawActive !== "false") {
					return res.status(400).json({
						status: "error",
						message: "Invalid is_active parameter. Allowed values: true, false",
					});
				}
				isActiveFilter = rawActive === "true";
			}

			// 4. Search query validation & wildcard escaping
			let searchPattern = null;
			if (req.query.q !== undefined) {
				if (typeof req.query.q !== "string") {
					return res.status(400).json({
						status: "error",
						message: "Invalid search query parameter",
					});
				}
				const rawQ = req.query.q.trim();
				if (rawQ.length > 100) {
					return res.status(400).json({
						status: "error",
						message: "Search query exceeds maximum length of 100 characters",
					});
				}
				if (rawQ.length > 0) {
					searchPattern = `%${escapeSqlWildcards(rawQ)}%`;
				}
			}

			// 5. Deterministic sorting validation
			const ALLOWED_SORT_COLUMNS = {
				id: "u.id",
				created_at: "u.created_at",
				name: "u.name",
				email: "u.email",
				role: "u.role",
				is_active: "u.is_active",
			};

			let sortByCol = "u.id";
			let sortOrderDir = "DESC";

			if (req.query.sortBy !== undefined) {
				const rawSortBy = typeof req.query.sortBy === "string" ? req.query.sortBy.trim().toLowerCase() : "";
				if (!ALLOWED_SORT_COLUMNS[rawSortBy]) {
					return res.status(400).json({
						status: "error",
						message: "Invalid sortBy parameter. Allowed values: id, created_at, name, email, role, is_active",
					});
				}
				sortByCol = ALLOWED_SORT_COLUMNS[rawSortBy];
			}

			if (req.query.sortOrder !== undefined) {
				const rawOrder = typeof req.query.sortOrder === "string" ? req.query.sortOrder.trim().toUpperCase() : "";
				if (rawOrder !== "ASC" && rawOrder !== "DESC") {
					return res.status(400).json({
						status: "error",
						message: "Invalid sortOrder parameter. Allowed values: ASC, DESC",
					});
				}
				sortOrderDir = rawOrder;
			}

			const orderSql = sortByCol === "u.id"
				? `u.id ${sortOrderDir}`
				: `${sortByCol} ${sortOrderDir}, u.id DESC`;

			// 6. Build parameterized WHERE clauses
			const whereClauses = [];
			const queryParams = [];

			if (roleFilter !== null) {
				queryParams.push(roleFilter);
				whereClauses.push(`u.role = $${queryParams.length}`);
			}

			if (isActiveFilter !== null) {
				queryParams.push(isActiveFilter);
				whereClauses.push(`u.is_active = $${queryParams.length}`);
			}

			if (searchPattern !== null) {
				queryParams.push(searchPattern);
				const pIdx = queryParams.length;
				whereClauses.push(
					`(u.name ILIKE $${pIdx} OR u.email ILIKE $${pIdx} OR p.centre_name ILIKE $${pIdx} OR p.centre_no ILIKE $${pIdx})`
				);
			}

			const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(" AND ")}` : "";

			// 7. Execute count query for pagination metadata
			const countQuery = `
				SELECT COUNT(u.id)::int AS total
				FROM public.users u
				LEFT JOIN public.user_profiles p ON p.user_id = u.id
				${whereSql}
			`;
			const countResult = await dbPool.query(countQuery, queryParams);
			const total = countResult.rows[0]?.total || 0;

			// 8. Execute paginated data query
			const offset = (page - 1) * limit;
			const dataParams = [...queryParams];
			dataParams.push(limit);
			const limitIdx = dataParams.length;
			dataParams.push(offset);
			const offsetIdx = dataParams.length;

			const dataQuery = `
				SELECT
					u.id,
					u.name,
					u.email,
					u.role,
					u.is_active,
					u.email_verified,
					u.created_at,
					u.password_changed_at,
					p.centre_name,
					p.centre_no,
					p.awc_code,
					p.project_name,
					p.district
				FROM public.users u
				LEFT JOIN public.user_profiles p ON p.user_id = u.id
				${whereSql}
				ORDER BY ${orderSql}
				LIMIT $${limitIdx} OFFSET $${offsetIdx}
			`;
			const dataResult = await dbPool.query(dataQuery, dataParams);

			// 9. Map rows to safe response DTOs (strictly excluding credential material)
			const users = dataResult.rows.map((row) => {
				const hasProfile = row.centre_name !== null ||
					row.centre_no !== null ||
					row.awc_code !== null ||
					row.project_name !== null ||
					row.district !== null;

				return {
					id: row.id,
					name: row.name,
					email: row.email,
					role: row.role,
					is_active: row.is_active,
					email_verified: row.email_verified,
					created_at: row.created_at,
					password_changed_at: row.password_changed_at,
					profile: hasProfile ? {
						centre_name: row.centre_name,
						centre_no: row.centre_no,
						awc_code: row.awc_code,
						project_name: row.project_name,
						district: row.district,
					} : null,
				};
			});

			return res.json({
				status: "ok",
				data: {
					users,
					pagination: {
						total,
						page,
						limit,
						totalPages: Math.ceil(total / limit),
					},
				},
			});
		} catch (error) {
			return handleDatabaseError(error, res);
		}
	});

	// =========================================================================
	// 4. USER ROLE GOVERNANCE (PATCH /users/:userId/role)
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
	// 5. USER STATUS GOVERNANCE (PATCH /users/:userId/status)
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

	// =========================================================================
	// 6. ADMINISTRATIVE PASSWORD RESET TRIGGER (POST /users/:userId/reset-password)
	// =========================================================================
	router.post("/users/:userId/reset-password", async (req, res) => {
		const targetUserId = Number(req.params.userId);
		if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
			return res.status(400).json({ status: "error", message: "Invalid user ID" });
		}

		const reason = typeof req.body.reason === "string" ? req.body.reason.trim() : "";
		if (reason.length < 10) {
			return res.status(400).json({
				status: "error",
				message: "Administrative reason is required (minimum 10 characters)",
			});
		}

		const actorId = req.user && req.user.userId;
		if (actorId === targetUserId) {
			return res.status(400).json({
				status: "error",
				message: "Administrators cannot reset their own password via administrative reset",
			});
		}

		let client;
		let targetUser;
		let rawToken;
		let tokenHash;
		let expiresAt;

		// ---------------------------------------------------------------------
		// PHASE 1: DATABASE TRANSACTION (Row lock, Token Commit, Request Audit)
		// ---------------------------------------------------------------------
		try {
			client = await dbPool.connect();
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

			// Step 2: Target user row FOR UPDATE
			const targetRes = await client.query(
				"SELECT id, name, email, is_active FROM public.users WHERE id = $1 FOR UPDATE",
				[targetUserId],
			);
			if (targetRes.rows.length === 0) {
				await client.query("ROLLBACK");
				return res.status(404).json({
					status: "error",
					message: "Target user not found",
				});
			}
			targetUser = targetRes.rows[0];

			// Step 3: Inactive target account check
			if (targetUser.is_active !== true) {
				await client.query("ROLLBACK");
				return res.status(400).json({
					status: "error",
					message: "Cannot initiate password reset for an inactive account. Please reactivate the account first.",
				});
			}

			// Step 4: Cryptographically secure token generation
			rawToken = crypto.randomBytes(32).toString("hex");
			tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
			expiresAt = new Date(Date.now() + 60 * 60 * 1000); // exactly 1 hour

			// Step 5: Store token hash and expiry WITHOUT incrementing token_version
			await client.query(
				`UPDATE public.users
				 SET password_reset_token_hash = $1,
				     password_reset_expires_at = $2
				 WHERE id = $3`,
				[tokenHash, expiresAt, targetUserId],
			);

			// Step 6: Insert audit log event for reset initiation
			const metadata = {
				ip: req.ip,
				userAgent: req.get("user-agent") || null,
				endpoint: req.originalUrl,
			};

			await client.query(
				`INSERT INTO public.admin_audit_log (
					actor_user_id,
					actor_attribution_type,
					operation,
					target_user_id,
					old_data,
					new_data,
					reason,
					metadata
				) VALUES ($1, 'APPLICATION', $2, $3, NULL, $4, $5, $6)`,
				[
					actorId,
					"ADMIN_PASSWORD_RESET_REQUEST",
					targetUserId,
					JSON.stringify({ reset_initiated: true, expires_at: expiresAt.toISOString() }),
					reason,
					JSON.stringify(metadata),
				],
			);

			await client.query("COMMIT");
		} catch (error) {
			if (client) {
				try {
					await client.query("ROLLBACK");
				} catch {
					// Suppress rollback error
				}
			}
			return handleDatabaseError(error, res);
		} finally {
			if (client) {
				client.release();
				client = null;
			}
		}

		// ---------------------------------------------------------------------
		// PHASE 2: OUT-OF-TRANSACTION EMAIL DISPATCH & DELIVERY AUDIT
		// ---------------------------------------------------------------------
		try {
			await sendResetEmail(targetUser.email, rawToken, targetUser.name);

			const metadata = {
				ip: req.ip,
				userAgent: req.get("user-agent") || null,
				endpoint: req.originalUrl,
			};

			await dbPool.query(
				`INSERT INTO public.admin_audit_log (
					actor_user_id,
					actor_attribution_type,
					operation,
					target_user_id,
					old_data,
					new_data,
					reason,
					metadata
				) VALUES ($1, 'APPLICATION', $2, $3, NULL, $4, $5, $6)`,
				[
					actorId,
					"ADMIN_PASSWORD_RESET_EMAIL_DELIVERED",
					targetUserId,
					JSON.stringify({ delivered_at: new Date().toISOString() }),
					"Reset notification delivered to user email",
					JSON.stringify(metadata),
				],
			);

			return res.status(200).json({
				status: "ok",
				message: "Password reset link sent to user email",
			});
		} catch (emailErr) {
			console.error("Password reset email delivery failure:", redactSensitiveData(emailErr.message));

			// -----------------------------------------------------------------
			// PHASE 3: EXACT-TOKEN CONDITIONAL COMPENSATION
			// -----------------------------------------------------------------
			try {
				await dbPool.query(
					`UPDATE public.users
					 SET password_reset_token_hash = NULL,
					     password_reset_expires_at = NULL
					 WHERE id = $1 AND password_reset_token_hash = $2`,
					[targetUserId, tokenHash],
				);

				const metadata = {
					ip: req.ip,
					userAgent: req.get("user-agent") || null,
					endpoint: req.originalUrl,
				};

				await dbPool.query(
					`INSERT INTO public.admin_audit_log (
						actor_user_id,
						actor_attribution_type,
						operation,
						target_user_id,
						old_data,
						new_data,
						reason,
						metadata
					) VALUES ($1, 'APPLICATION', $2, $3, NULL, $4, $5, $6)`,
					[
						actorId,
						"ADMIN_PASSWORD_RESET_EMAIL_FAILED",
						targetUserId,
						JSON.stringify({ error: redactSensitiveData(emailErr.message || "Email delivery failed") }),
						"Email delivery failed; reset link invalidated",
						JSON.stringify(metadata),
					],
				);
			} catch (compErr) {
				console.error("Compensating invalidation failure:", redactSensitiveData(compErr.message));
			}

			return res.status(502).json({
				status: "error",
				message: "Failed to deliver password reset email. The generated reset link was safely invalidated. Please verify email configuration and try again.",
			});
		}
	});

	// =========================================================================
	// 7. ADMINISTRATIVE AUDIT LOG QUERY (GET /audit-logs)
	// =========================================================================
	router.get("/audit-logs", async (req, res) => {
		try {
			// 1. Pagination validation
			let page = 1;
			if (req.query.page !== undefined) {
				const parsedPage = Number(req.query.page);
				if (!Number.isInteger(parsedPage) || parsedPage < 1) {
					return res.status(400).json({
						status: "error",
						message: "Invalid page parameter. Must be an integer >= 1",
					});
				}
				page = parsedPage;
			}

			let limit = 20;
			if (req.query.limit !== undefined) {
				const parsedLimit = Number(req.query.limit);
				if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 100) {
					return res.status(400).json({
						status: "error",
						message: "Invalid limit parameter. Must be an integer between 1 and 100",
					});
				}
				limit = parsedLimit;
			}

			// 2. Date range validation
			let startDateFilter = null;
			if (req.query.startDate !== undefined) {
				if (typeof req.query.startDate !== "string" || req.query.startDate.trim() === "") {
					return res.status(400).json({
						status: "error",
						message: "Invalid startDate parameter. Must be a valid ISO 8601 date string",
					});
				}
				const parsedStart = new Date(req.query.startDate);
				if (isNaN(parsedStart.getTime())) {
					return res.status(400).json({
						status: "error",
						message: "Invalid startDate parameter. Must be a valid ISO 8601 date string",
					});
				}
				startDateFilter = parsedStart.toISOString();
			}

			let endDateFilter = null;
			if (req.query.endDate !== undefined) {
				if (typeof req.query.endDate !== "string" || req.query.endDate.trim() === "") {
					return res.status(400).json({
						status: "error",
						message: "Invalid endDate parameter. Must be a valid ISO 8601 date string",
					});
				}
				const parsedEnd = new Date(req.query.endDate);
				if (isNaN(parsedEnd.getTime())) {
					return res.status(400).json({
						status: "error",
						message: "Invalid endDate parameter. Must be a valid ISO 8601 date string",
					});
				}
				endDateFilter = parsedEnd.toISOString();
			}

			if (startDateFilter && endDateFilter && new Date(startDateFilter) > new Date(endDateFilter)) {
				return res.status(400).json({
					status: "error",
					message: "startDate cannot be after endDate",
				});
			}

			// 3. Actor ID filter validation
			let actorIdFilter = null;
			if (req.query.actorId !== undefined) {
				const parsedActorId = Number(req.query.actorId);
				if (!Number.isInteger(parsedActorId) || parsedActorId <= 0) {
					return res.status(400).json({
						status: "error",
						message: "Invalid actorId parameter. Must be a positive integer",
					});
				}
				actorIdFilter = parsedActorId;
			}

			// 4. Target user ID filter validation
			let targetUserIdFilter = null;
			if (req.query.targetUserId !== undefined) {
				const parsedTargetUserId = Number(req.query.targetUserId);
				if (!Number.isInteger(parsedTargetUserId) || parsedTargetUserId <= 0) {
					return res.status(400).json({
						status: "error",
						message: "Invalid targetUserId parameter. Must be a positive integer",
					});
				}
				targetUserIdFilter = parsedTargetUserId;
			}

			// 5. Operation filter validation
			let operationFilter = null;
			if (req.query.operation !== undefined) {
				if (typeof req.query.operation !== "string" || req.query.operation.trim() === "") {
					return res.status(400).json({
						status: "error",
						message: "Invalid operation parameter. Must be a non-empty string",
					});
				}
				const trimmedOp = req.query.operation.trim();
				if (trimmedOp.length > 60) {
					return res.status(400).json({
						status: "error",
						message: "Operation parameter exceeds maximum length of 60 characters",
					});
				}
				operationFilter = trimmedOp;
			}

			// 6. Month ID filter validation
			let monthIdFilter = null;
			if (req.query.monthId !== undefined) {
				const parsedMonthId = Number(req.query.monthId);
				if (!Number.isInteger(parsedMonthId) || parsedMonthId <= 0) {
					return res.status(400).json({
						status: "error",
						message: "Invalid monthId parameter. Must be a positive integer",
					});
				}
				monthIdFilter = parsedMonthId;
			}

			// 7. Build parameterized WHERE clauses
			const whereClauses = [];
			const queryParams = [];

			if (startDateFilter !== null) {
				queryParams.push(startDateFilter);
				whereClauses.push(`a.created_at >= $${queryParams.length}`);
			}

			if (endDateFilter !== null) {
				queryParams.push(endDateFilter);
				whereClauses.push(`a.created_at <= $${queryParams.length}`);
			}

			if (actorIdFilter !== null) {
				queryParams.push(actorIdFilter);
				whereClauses.push(`a.actor_user_id = $${queryParams.length}`);
			}

			if (targetUserIdFilter !== null) {
				queryParams.push(targetUserIdFilter);
				whereClauses.push(`a.target_user_id = $${queryParams.length}`);
			}

			if (operationFilter !== null) {
				queryParams.push(operationFilter);
				whereClauses.push(`a.operation = $${queryParams.length}`);
			}

			if (monthIdFilter !== null) {
				queryParams.push(monthIdFilter);
				whereClauses.push(`a.month_id = $${queryParams.length}`);
			}

			const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(" AND ")}` : "";

			// 8. Execute count query
			const countQuery = `
				SELECT COUNT(a.id)::int AS total
				FROM public.admin_audit_log a
				${whereSql}
			`;
			const countResult = await dbPool.query(countQuery, queryParams);
			const total = countResult.rows[0]?.total || 0;

			// 9. Execute paginated data query
			const offset = (page - 1) * limit;
			const dataParams = [...queryParams];
			dataParams.push(limit);
			const limitIdx = dataParams.length;
			dataParams.push(offset);
			const offsetIdx = dataParams.length;

			const dataQuery = `
				SELECT
					a.id,
					a.actor_user_id,
					a.actor_attribution_type,
					a.db_session_user,
					a.operation,
					a.target_user_id,
					a.month_id,
					a.daily_record_id,
					a.old_data,
					a.new_data,
					a.reason,
					a.created_at,
					a.metadata,
					u_actor.name AS actor_name,
					u_actor.email AS actor_email,
					u_target.name AS target_name,
					u_target.email AS target_email
				FROM public.admin_audit_log a
				LEFT JOIN public.users u_actor ON u_actor.id = a.actor_user_id
				LEFT JOIN public.users u_target ON u_target.id = a.target_user_id
				${whereSql}
				ORDER BY a.created_at DESC, a.id DESC
				LIMIT $${limitIdx} OFFSET $${offsetIdx}
			`;
			const dataResult = await dbPool.query(dataQuery, dataParams);

			// 10. Map rows to safe response DTOs
			function safeParseJson(val) {
				if (val === null || val === undefined) return null;
				if (typeof val === "object") return val;
				if (typeof val === "string") {
					try {
						return JSON.parse(val);
					} catch {
						return val;
					}
				}
				return val;
			}

			const logs = dataResult.rows.map((row) => {
				// Actor attribution
				let actor;
				if (row.actor_attribution_type === "APPLICATION") {
					actor = {
						id: row.actor_user_id !== null ? Number(row.actor_user_id) : null,
						name: row.actor_name || null,
						email: row.actor_email || null,
						attribution_type: row.actor_attribution_type,
					};
				} else {
					actor = {
						id: null,
						name: "System CLI",
						email: null,
						attribution_type: row.actor_attribution_type,
					};
				}

				// Target user
				let targetUser = null;
				if (row.target_user_id !== null) {
					targetUser = {
						id: Number(row.target_user_id),
						name: row.target_name || null,
						email: row.target_email || null,
					};
				}

				const rawOld = safeParseJson(row.old_data);
				const rawNew = safeParseJson(row.new_data);
				const rawMeta = safeParseJson(row.metadata);

				const oldData = rawOld !== null ? redactSensitiveData(rawOld) : null;
				const newData = rawNew !== null ? redactSensitiveData(rawNew) : null;
				const metadata = rawMeta !== null && rawMeta !== undefined ? redactSensitiveData(rawMeta) : {};

				return {
					id: typeof row.id === "string" ? Number(row.id) : row.id,
					actor,
					db_session_user: row.db_session_user,
					operation: row.operation,
					target_user: targetUser,
					month_id: row.month_id !== null ? Number(row.month_id) : null,
					daily_record_id: row.daily_record_id !== null ? Number(row.daily_record_id) : null,
					old_data: oldData,
					new_data: newData,
					reason: row.reason,
					created_at: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
					metadata,
				};
			});

			return res.json({
				status: "ok",
				data: {
					logs,
					pagination: {
						total,
						page,
						limit,
						totalPages: Math.ceil(total / limit),
					},
				},
			});
		} catch (error) {
			return handleDatabaseError(error, res);
		}
	});

	return router;
}

const defaultAdminRouter = createAdminRouter(defaultPool);
defaultAdminRouter.createAdminRouter = createAdminRouter;

module.exports = defaultAdminRouter;
module.exports.createAdminRouter = createAdminRouter;
