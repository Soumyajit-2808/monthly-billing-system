/**
 * Validation utilities for Milestone 7B Month Lifecycle & Inventory operations.
 */

const ALLOWED_COMMODITIES = ["rice", "dal", "oil", "salt"];
const ALLOWED_INCIDENT_TYPES = [
	"PHYSICAL_ADJUSTMENT",
	"STOCK_DEFICIT",
	"MEAL_OMISSION",
	"EMERGENCY_CLOSURE",
	"OTHER",
];

/**
 * Validates a positive integer ID (e.g. monthId, eventId).
 */
function validatePositiveInteger(val, fieldName = "ID") {
	if (typeof val === "boolean") {
		return `${fieldName} cannot be a boolean`;
	}
	const num = Number(val);
	if (!Number.isInteger(num) || num <= 0) {
		return `${fieldName} must be a positive integer`;
	}
	return null;
}

/**
 * Validates authenticated actor identity (extracted from req.user.userId).
 */
function validateActorId(actorId) {
	if (typeof actorId === "boolean") {
		return "Actor ID cannot be a boolean";
	}
	const num = Number(actorId);
	if (!Number.isInteger(num) || num <= 0) {
		return "Invalid or missing user identity in authentication token";
	}
	return null;
}

/**
 * Validates an ISO 8601 date string (YYYY-MM-DD) and checks calendar validity.
 */
function validateDateString(dateStr, fieldName = "Date") {
	if (!dateStr || typeof dateStr !== "string") {
		return `${fieldName} is required and must be a string (YYYY-MM-DD)`;
	}
	const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
	if (!dateRegex.test(dateStr)) {
		return `Invalid date format for ${fieldName}. Expected YYYY-MM-DD`;
	}
	const [y, m, d] = dateStr.split("-").map(Number);
	if (m < 1 || m > 12) {
		return `Invalid month ${m} in ${fieldName}`;
	}
	const daysInMonth = new Date(y, m, 0).getDate();
	if (d < 1 || d > daysInMonth) {
		return `Invalid day ${d} for month ${m} in ${fieldName}`;
	}
	return null;
}

/**
 * Validates that an event date belongs strictly to the target month/year.
 */
function validateDateInMonth(dateStr, month, year, fieldName = "Event date") {
	const dateError = validateDateString(dateStr, fieldName);
	if (dateError) {
		return dateError;
	}
	const [y, m] = dateStr.split("-").map(Number);
	if (y !== Number(year) || m !== Number(month)) {
		return `${fieldName} (${dateStr}) does not belong to target month ${month}/${year}`;
	}
	return null;
}

/**
 * Validates raw quantity format before commodity/unit are evaluated.
 * - Rejects booleans (true, false)
 * - Rejects null, undefined, arrays, objects
 * - Rejects empty strings and whitespace-only strings
 * - Rejects scientific notation (e.g. 1e-4, 1e5, 1E-2)
 * - Enforces clean decimal format
 * - Rejects NaN, Infinity, -Infinity
 * - Enforces positive (> 0) unless allowSigned is true (in which case !== 0, rejecting -0 and +0)
 */
function validateQuantityFormat(quantity, { allowSigned = false } = {}) {
	if (typeof quantity === "boolean") {
		return "Quantity cannot be a boolean";
	}
	if (quantity === undefined || quantity === null) {
		return "Quantity is required";
	}
	if (typeof quantity === "object") {
		return "Quantity must be a valid number or numeric string";
	}

	let strVal;
	if (typeof quantity === "string") {
		strVal = quantity.trim();
		if (strVal.length === 0) {
			return "Quantity cannot be empty or whitespace";
		}
	} else if (typeof quantity === "number") {
		strVal = String(quantity);
	} else {
		return "Quantity must be a valid number or numeric string";
	}

	// Reject scientific notation
	if (/[eE]/.test(strVal)) {
		return "Scientific notation is not allowed for quantity";
	}

	// Enforce strict decimal format
	const decimalRegex = allowSigned
		? /^-?\d+(\.\d+)?$/
		: /^\d+(\.\d+)?$/;

	if (!decimalRegex.test(strVal)) {
		return allowSigned
			? "Quantity must be a valid decimal number"
			: "Quantity must be a positive number without signs";
	}

	const num = Number(strVal);
	if (!Number.isFinite(num) || Number.isNaN(num)) {
		return "Quantity must be a finite number";
	}

	if (allowSigned) {
		if (num === 0 || Object.is(num, -0)) {
			return "Adjustment quantity cannot be zero";
		}
	} else {
		if (num <= 0) {
			return "Quantity must be a positive number greater than zero";
		}
	}

	return null;
}

/**
 * Validates commodity, unit, and quantity constraints.
 * - Allowed commodities: rice, dal, oil, salt
 * - oil must use 'ml' and integer whole quantity
 * - dry rations must use 'kg' and at most 3 decimal places
 * - quantity must be positive (> 0) unless allowSigned is true (in which case !== 0)
 */
function validateCommodityQuantityUnit(commodity, quantity, unit, { allowSigned = false } = {}) {
	if (!commodity || typeof commodity !== "string" || !ALLOWED_COMMODITIES.includes(commodity.toLowerCase())) {
		return `Commodity must be one of: ${ALLOWED_COMMODITIES.join(", ")}`;
	}
	const normCommodity = commodity.toLowerCase();

	const qtyFormatError = validateQuantityFormat(quantity, { allowSigned });
	if (qtyFormatError) {
		return qtyFormatError;
	}

	const strVal = String(quantity).trim();
	const num = Number(strVal);

	if (normCommodity === "oil") {
		if (unit !== "ml") {
			return "Commodity oil must use unit 'ml'";
		}
		if (!Number.isInteger(num) || strVal.includes(".")) {
			return "Commodity oil requires whole integer millilitres (no fractions allowed)";
		}
	} else {
		// Dry rations: rice, dal, salt
		if (unit !== "kg") {
			return `Dry ration commodity ${normCommodity} must use unit 'kg'`;
		}
		const decimalPart = strVal.split(".")[1];
		if (decimalPart && decimalPart.length > 3) {
			return `Dry ration quantity for ${normCommodity} cannot exceed 3 decimal places (gram precision)`;
		}
	}

	return null;
}

/**
 * Validates a mandatory non-empty reason string.
 */
function validateReason(reason, fieldName = "Reason") {
	if (!reason || typeof reason !== "string" || reason.trim().length === 0) {
		return `${fieldName} is required and cannot be empty`;
	}
	return null;
}

/**
 * Validates incident type for physical adjustments.
 */
function validateIncidentType(incidentType) {
	if (!incidentType || !ALLOWED_INCIDENT_TYPES.includes(incidentType)) {
		return `Incident type must be one of: ${ALLOWED_INCIDENT_TYPES.join(", ")}`;
	}
	return null;
}

module.exports = {
	ALLOWED_COMMODITIES,
	ALLOWED_INCIDENT_TYPES,
	validatePositiveInteger,
	validateActorId,
	validateDateString,
	validateDateInMonth,
	validateQuantityFormat,
	validateCommodityQuantityUnit,
	validateReason,
	validateIncidentType,
};
