/**
 * Month Advisory Transaction Locking Utility
 * Monthly Billing System — ICDS West Bengal, Centre 236
 *
 * Enforces transaction-level advisory locking for month mutations.
 * Key convention: pg_advisory_xact_lock(hashtext('month_lock'), month_id)
 *
 * Rules:
 * 1. Must be called AFTER BEGIN and BEFORE any row-level SELECT FOR UPDATE,
 *    UPDATE, or DELETE on months, daily_records, or inventory_events.
 * 2. Multi-month locks must always be acquired in strictly ascending order
 *    (LEAST(m1, m2), GREATEST(m1, m2)) to prevent cross-transaction deadlocks.
 * 3. Advisory transaction locks automatically release on COMMIT or ROLLBACK.
 */

/**
 * Acquire a transaction-level advisory lock on a single month.
 *
 * @param {import('pg').PoolClient} client - Dedicated PostgreSQL client inside an active transaction.
 * @param {number|string} monthId - The ID of the month to lock.
 * @returns {Promise<void>}
 */
async function acquireMonthLock(client, monthId) {
	const numericMonthId = Number(monthId);
	if (!Number.isInteger(numericMonthId) || numericMonthId <= 0) {
		throw new Error(`INVALID_MONTH_ID_FOR_LOCK: Expected positive integer, got ${monthId}`);
	}

	await client.query("SELECT pg_advisory_xact_lock(hashtext('month_lock'), $1)", [
		numericMonthId,
	]);
}

/**
 * Acquire transaction-level advisory locks on multiple months in deterministic ascending order.
 *
 * @param {import('pg').PoolClient} client - Dedicated PostgreSQL client inside an active transaction.
 * @param {Array<number|string>} monthIds - Array of month IDs to lock.
 * @returns {Promise<void>}
 */
async function acquireMultiMonthLock(client, monthIds) {
	if (!Array.isArray(monthIds) || monthIds.length === 0) {
		return;
	}

	// Filter, deduplicate, and sort in strictly ascending order
	const uniqueSorted = Array.from(
		new Set(
			monthIds
				.map((id) => Number(id))
				.filter((id) => Number.isInteger(id) && id > 0),
		),
	).sort((a, b) => a - b);

	for (const mId of uniqueSorted) {
		await client.query("SELECT pg_advisory_xact_lock(hashtext('month_lock'), $1)", [mId]);
	}
}

/**
 * Acquire a transaction-level advisory lock for role governance mutations.
 * Key convention: pg_advisory_xact_lock(hashtext('role_mutation_lock'), 0)
 *
 * @param {import('pg').PoolClient} client - Dedicated PostgreSQL client inside an active transaction.
 * @returns {Promise<void>}
 */
async function acquireRoleMutationLock(client) {
	await client.query("SELECT pg_advisory_xact_lock(hashtext('role_mutation_lock'), 0)");
}

module.exports = {
	acquireMonthLock,
	acquireMultiMonthLock,
	acquireRoleMutationLock,
};
