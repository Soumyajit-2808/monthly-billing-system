/**
 * Formats a numeric value into Indian Rupee currency format (₹123.45).
 */
export function formatCurrency(amount) {
  const num = Number(amount || 0);
  return `₹${num.toFixed(2)}`;
}

/**
 * Formats a quantity in kg, liters or grams cleanly without unnecessary trailing zeros.
 */
export function formatQty(amount, maxDecimals = 3) {
  const num = Number(amount || 0);
  return parseFloat(num.toFixed(maxDecimals)).toString();
}

/**
 * Formats integer headcount counts.
 */
export function formatHeadcount(count) {
  return Number.isInteger(Number(count)) ? Number(count) : 0;
}
