const { redactSensitiveData } = require("./sanitizer");

/**
 * Maps PostgreSQL exceptions and database errors to appropriate HTTP status codes
 * and safe, user-friendly error messages without exposing SQL queries, schema,
 * connection details, or internal stack traces.
 *
 * @param {Error|object} error - The error thrown by PostgreSQL or database operations
 * @param {object} res - Express response object
 * @returns {object} Express response
 */
function handleDatabaseError(error, res) {
	const rawMessage = error && error.message ? String(error.message) : "Unknown database error";
	const errorCode = error && error.code ? String(error.code) : "";

	// Clean out Postgres error prefixes if present
	const message = rawMessage.replace(/^error:\s*/i, "").trim();

	// 1. 404 Not Found (Explicit missing-resource exceptions only)
	if (
		message.startsWith("MONTH_NOT_FOUND") ||
		message.startsWith("LIABILITY_NOT_FOUND") ||
		message.startsWith("DAILY_RECORD_NOT_FOUND") ||
		message.startsWith("RECORD_NOT_FOUND") ||
		errorCode === "P0002"
	) {
		return res.status(404).json({
			status: "error",
			message: "The requested resource was not found",
		});
	}

	// 1b. 403 Forbidden (Role, tenancy, and unauthorized actor checks)
	if (
		message.startsWith("UNAUTHORIZED_REQUESTER") ||
		message.startsWith("UNAUTHORIZED_ACTOR") ||
		message.startsWith("FORBIDDEN_ACTOR_IMPERSONATION") ||
		message.startsWith("UNAUTHORIZED_MONTH_ACCESS") ||
		message.startsWith("UNAUTHORIZED_ROLE") ||
		errorCode === "42501"
	) {
		return res.status(403).json({
			status: "error",
			message: message,
		});
	}

	// 2. 409 Conflict (Concurrency deadlocks, serialization conflicts, lifecycle violations)
	if (
		errorCode === "40P01" ||
		errorCode === "40001" ||
		message.startsWith("DEADLOCK_DETECTED")
	) {
		return res.status(409).json({
			status: "error",
			message: "Concurrent transaction conflict detected. Please retry.",
		});
	}

	if (
		errorCode === "23503" ||
		errorCode === "23505" ||
		message.startsWith("FOREIGN_KEY_VIOLATION")
	) {
		return res.status(409).json({
			status: "error",
			message: "Database relation conflict or referenced resource cannot be modified",
		});
	}

	if (
		errorCode === "25001" ||
		errorCode === "55000" ||
		message.startsWith("INVALID_STATUS_TRANSITION") ||
		message.startsWith("MONTH_LOCKED_OR_SUBMITTED") ||
		message.startsWith("MONTH_PERMANENTLY_LOCKED") ||
		message.startsWith("MONTH_NOT_DRAFT") ||
		message.startsWith("MONTH_NOT_IN_DRAFT") ||
		message.startsWith("CANNOT_MODIFY_CONFIRMED_RECORD") ||
		message.startsWith("CANNOT_REMOVE_LAST_ACTIVE_ADMIN") ||
		message.startsWith("CANNOT_DEACTIVATE_LAST_ACTIVE_ADMIN") ||
		message.startsWith("SOLE_ACTIVE_ADMIN_PRESERVATION") ||
		message.startsWith("INVALID_REPAYMENT_MONTH") ||
		message.startsWith("INVALID_REVERSAL_MONTH") ||
		message.startsWith("CANNOT_DELETE_NON_DRAFT") ||
		message.startsWith("SUBMITTED_MONTH_METADATA_IMMUTABLE")
	) {
		return res.status(409).json({
			status: "error",
			message: message,
		});
	}

	// 3. 422 Unprocessable Entity (Procedural validation failures, stock rules, calendar gates)
	if (
		message.startsWith("CALENDAR_COVERAGE_ERROR") ||
		message.startsWith("DATE_OUT_OF_RANGE") ||
		message.startsWith("DUPLICATE_DATES_DETECTED") ||
		message.startsWith("INCOMPLETE_OPENING_STOCK") ||
		message.startsWith("INVALID_RATE_SNAPSHOT") ||
		message.startsWith("NON_WORKING_DAY_ATTENDANCE") ||
		message.startsWith("NON_WORKING_DAY_ISSUES") ||
		message.startsWith("MISSING_BASIC_COMMODITY_ISSUES") ||
		message.startsWith("MISSING_GROUP_2_DAL") ||
		message.startsWith("INVALID_GROUP_1_DAL") ||
		message.startsWith("ZERO_ATTENDANCE_POSITIVE_ISSUE") ||
		message.startsWith("ZERO_DAL_WITHOUT_OMISSION") ||
		message.startsWith("ZERO_ISSUE_WITHOUT_OMISSION") ||
		message.startsWith("MEAL_OMISSION_MISSING_INCIDENT") ||
		message.startsWith("STALE_ISSUE_FINGERPRINT") ||
		message.startsWith("UNCONFIRMED_STANDARD_ISSUE") ||
		message.startsWith("NULL_CONFIRMATION_HASH") ||
		message.startsWith("CANNOT_CONFIRM_WITHOUT_METADATA") ||
		message.startsWith("SCHEDULE_DAY_UNCONFIGURED") ||
		message.startsWith("INCOMPLETE_SCHEDULE_DAYS") ||
		message.startsWith("MISSING_SCHEDULE_DEPENDENCY") ||
		message.startsWith("FINGERPRINT_COMPUTATION_FAILED") ||
		message.startsWith("UNREVIEWED_CUSTOM_VARIANCE") ||
		message.startsWith("CANNOT_SUBMIT_DELETED_MONTH") ||
		message.startsWith("CANNOT_ADJUST_DELETED_MONTH") ||
		message.startsWith("PARENT_MONTH_SOFT_DELETED") ||
		message.startsWith("OVER_REPAYMENT_ERROR") ||
		message.startsWith("OVER_REVERSAL_ERROR") ||
		message.startsWith("INVALID_TARGET_REPAYMENT") ||
		message.startsWith("INVALID_COMMODITY") ||
		message.startsWith("INVALID_UNIT") ||
		message.startsWith("INVALID_QUANTITY") ||
		message.startsWith("FRACTIONAL_UNIT_PROHIBITED") ||
		message.startsWith("REASON_REQUIRED") ||
		message.startsWith("INVALID_INCIDENT_TYPE") ||
		message.startsWith("INVENTORY_EVENTS_APPEND_ONLY") ||
		message.startsWith("AUDIT_LOG_IMMUTABLE") ||
		errorCode === "23514" // check_violation
	) {
		return res.status(422).json({
			status: "error",
			message: message,
		});
	}

	// 4. 400 Bad Request (Client syntax / data violations)
	if (errorCode === "22P02" || errorCode === "22007" || errorCode === "22008") {
		return res.status(400).json({
			status: "error",
			message: "Invalid request data format",
		});
	}

	// 5. 500 Internal Server Error (Unexpected failure, sanitize and do not leak internals)
	console.error("Database operation failed:", redactSensitiveData(rawMessage));
	return res.status(500).json({
		status: "error",
		message: "Internal server error",
	});
}

module.exports = {
	handleDatabaseError,
};
