/**
 * Localization & Numeric Formatting Utilities for Monthly Billing System.
 * Supports dual numeral systems (English digits 0-9 and Bengali digits ০-৯)
 * with independent interface language and digit preference.
 */

export const EN_DIGITS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
export const BN_DIGITS = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];

export const BN_TO_EN_MAP = {
  '০': '0', '১': '1', '২': '2', '৩': '3', '৪': '4',
  '৫': '5', '৬': '6', '৭': '7', '৮': '8', '৯': '9',
  '৷': '.', '।': '.'
};

export const EN_TO_BN_MAP = {
  '0': '০', '1': '১', '2': '২', '3': '৩', '4': '৪',
  '5': '৫', '6': '৬', '7': '৭', '8': '৮', '9': '৯'
};

/**
 * Converts any ASCII digits 0-9 in the input string or number to Bengali digits ০-৯.
 */
export function toBengaliDigits(input) {
  if (input === null || input === undefined) return '';
  return String(input).replace(/[0-9]/g, (d) => EN_TO_BN_MAP[d] ?? d);
}

/**
 * Converts any Bengali digits ০-৯ in the input string to ASCII English digits 0-9.
 */
export function toEnglishDigits(input) {
  if (input === null || input === undefined) return '';
  return String(input).replace(/[০-৯৷।]/g, (d) => BN_TO_EN_MAP[d] ?? d);
}

/**
 * Formats digits within any string or number according to digit preference ('en' | 'bn').
 */
export function formatDigits(val, digitPreference = 'en') {
  if (val === null || val === undefined) return '';
  return digitPreference === 'bn' ? toBengaliDigits(val) : toEnglishDigits(val);
}

/**
 * Formats a numeric value into Indian Rupee currency format (₹123.45 or ₹১২৩৪.৫০).
 */
export function formatCurrency(amount, digitPreference = 'en') {
  const num = Number(amount || 0);
  const formattedEn = `₹${num.toFixed(2)}`;
  return digitPreference === 'bn' ? toBengaliDigits(formattedEn) : formattedEn;
}

/**
 * Formats a quantity in kg, liters or grams cleanly without unnecessary trailing zeros.
 */
export function formatQty(amount, maxDecimals = 3, digitPreference = 'en') {
  const num = Number(amount || 0);
  const formattedEn = parseFloat(num.toFixed(maxDecimals)).toString();
  return digitPreference === 'bn' ? toBengaliDigits(formattedEn) : formattedEn;
}

/**
 * Formats integer headcount counts.
 */
export function formatHeadcount(count, digitPreference = 'en') {
  const num = Number.isInteger(Number(count)) ? Number(count) : 0;
  return digitPreference === 'bn' ? toBengaliDigits(num) : num.toString();
}

/**
 * Parses raw user input that may contain English digits (0-9) or Bengali digits (০-৯).
 * Normalizes input to standard JavaScript numbers.
 *
 * Never silently converts invalid input into zero.
 *
 * Returns:
 * {
 *   isValid: boolean,
 *   value: number,
 *   isEmpty: boolean,
 *   raw: string,
 *   normalized: string,
 *   error?: string
 * }
 */
export function parseLocalizedNumber(rawInput) {
  if (rawInput === null || rawInput === undefined) {
    return { isValid: true, value: 0, isEmpty: true, raw: '', normalized: '' };
  }

  const rawStr = String(rawInput);
  const trimmed = rawStr.trim();

  if (trimmed === '') {
    return { isValid: true, value: 0, isEmpty: true, raw: rawStr, normalized: '' };
  }

  // Convert all Bengali digits to English digits
  const normalized = toEnglishDigits(trimmed);

  // Validate strict numeric format (optional leading +/-, digits, and at most one decimal point)
  const isNumeric = /^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(normalized);

  if (!isNumeric) {
    return {
      isValid: false,
      value: NaN,
      isEmpty: false,
      raw: rawStr,
      normalized,
      error: 'Invalid number format'
    };
  }

  const parsedNumber = Number(normalized);

  if (isNaN(parsedNumber) || !isFinite(parsedNumber)) {
    return {
      isValid: false,
      value: NaN,
      isEmpty: false,
      raw: rawStr,
      normalized,
      error: 'Invalid numeric value'
    };
  }

  return {
    isValid: true,
    value: parsedNumber,
    isEmpty: false,
    raw: rawStr,
    normalized
  };
}
