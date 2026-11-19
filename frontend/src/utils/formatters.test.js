import test from 'node:test';
import assert from 'node:assert/strict';
import {
  toBengaliDigits,
  toEnglishDigits,
  formatDigits,
  formatCurrency,
  formatQty,
  formatHeadcount,
  parseLocalizedNumber
} from './formatters.js';

test('Formatters - 1. Digit conversions between English (0-9) and Bengali (০-৯)', () => {
  assert.strictEqual(toBengaliDigits('0123456789'), '০১২৩৪৫৬৭৮৯');
  assert.strictEqual(toBengaliDigits('Date: 2026-10-31'), 'Date: ২০২৬-১০-৩১');
  assert.strictEqual(toEnglishDigits('০১২৩৪৫৬৭৮৯'), '0123456789');
  assert.strictEqual(toEnglishDigits('তারিখ: ২০২৬-১০-৩১'), 'তারিখ: 2026-10-31');
});

test('Formatters - 2. formatDigits under both preferences', () => {
  assert.strictEqual(formatDigits('999', 'en'), '999');
  assert.strictEqual(formatDigits('999', 'bn'), '৯৯৯');
  assert.strictEqual(formatDigits('৯৯৯', 'en'), '999');
  assert.strictEqual(formatDigits('৯৯৯', 'bn'), '৯৯৯');
});

test('Formatters - 3. formatCurrency with both preferences', () => {
  assert.strictEqual(formatCurrency(142.5, 'en'), '₹142.50');
  assert.strictEqual(formatCurrency(142.5, 'bn'), '₹১৪২.৫০');
  assert.strictEqual(formatCurrency(0, 'en'), '₹0.00');
  assert.strictEqual(formatCurrency(0, 'bn'), '₹০.০০');
});

test('Formatters - 4. formatQty with trailing zeros cleanly trimmed', () => {
  assert.strictEqual(formatQty(12.500, 3, 'en'), '12.5');
  assert.strictEqual(formatQty(12.500, 3, 'bn'), '১২.৫');
  assert.strictEqual(formatQty(0.050, 3, 'en'), '0.05');
  assert.strictEqual(formatQty(0.050, 3, 'bn'), '০.০৫');
  assert.strictEqual(formatQty(20, 3, 'en'), '20');
  assert.strictEqual(formatQty(20, 3, 'bn'), '২০');
});

test('Formatters - 5. formatHeadcount with integer validation', () => {
  assert.strictEqual(formatHeadcount(16, 'en'), '16');
  assert.strictEqual(formatHeadcount(16, 'bn'), '১৬');
  assert.strictEqual(formatHeadcount('25', 'en'), '25');
  assert.strictEqual(formatHeadcount('25', 'bn'), '২৫');
  assert.strictEqual(formatHeadcount(null, 'en'), '0');
  assert.strictEqual(formatHeadcount(null, 'bn'), '০');
});

test('Formatters - 6. parseLocalizedNumber valid numeric input in English and Bengali', () => {
  // English integers and floats
  const enInt = parseLocalizedNumber('16');
  assert.strictEqual(enInt.isValid, true);
  assert.strictEqual(enInt.value, 16);

  const enFloat = parseLocalizedNumber('35.5');
  assert.strictEqual(enFloat.isValid, true);
  assert.strictEqual(enFloat.value, 35.5);

  // Bengali integers and floats
  const bnInt = parseLocalizedNumber('১৬');
  assert.strictEqual(bnInt.isValid, true);
  assert.strictEqual(bnInt.value, 16);

  const bnFloat = parseLocalizedNumber('৩৫.৫');
  assert.strictEqual(bnFloat.isValid, true);
  assert.strictEqual(bnFloat.value, 35.5);

  const bnDecimalFiftyPointFive = parseLocalizedNumber('৫০.৫');
  assert.strictEqual(bnDecimalFiftyPointFive.isValid, true);
  assert.strictEqual(bnDecimalFiftyPointFive.value, 50.5);

  // Decimals with leading 0 or dot
  const decimalLeadingZero = parseLocalizedNumber('০.০৫');
  assert.strictEqual(decimalLeadingZero.isValid, true);
  assert.strictEqual(decimalLeadingZero.value, 0.05);

  // Zero handling
  const bnZero = parseLocalizedNumber('০');
  assert.strictEqual(bnZero.isValid, true);
  assert.strictEqual(bnZero.value, 0);
  assert.strictEqual(bnZero.isEmpty, false);
});

test('Formatters - 7. parseLocalizedNumber empty and whitespace input', () => {
  const empty = parseLocalizedNumber('');
  assert.strictEqual(empty.isValid, true);
  assert.strictEqual(empty.value, 0);
  assert.strictEqual(empty.isEmpty, true);

  const spaces = parseLocalizedNumber('   ');
  assert.strictEqual(spaces.isValid, true);
  assert.strictEqual(spaces.value, 0);
  assert.strictEqual(spaces.isEmpty, true);

  const nullVal = parseLocalizedNumber(null);
  assert.strictEqual(nullVal.isValid, true);
  assert.strictEqual(nullVal.value, 0);
  assert.strictEqual(nullVal.isEmpty, true);
});

test('Formatters - 8. parseLocalizedNumber NEVER silently converts invalid text to zero', () => {
  const textInput = parseLocalizedNumber('abc');
  assert.strictEqual(textInput.isValid, false, 'abc must NOT be considered valid');
  assert.strictEqual(Number.isNaN(textInput.value), true, 'value must be NaN, not silently 0');

  const mixedInput = parseLocalizedNumber('12a');
  assert.strictEqual(mixedInput.isValid, false);
  assert.strictEqual(Number.isNaN(mixedInput.value), true);

  const multiDot = parseLocalizedNumber('1.2.3');
  assert.strictEqual(multiDot.isValid, false);
  assert.strictEqual(Number.isNaN(multiDot.value), true);

  const bnMixed = parseLocalizedNumber('১২ক');
  assert.strictEqual(bnMixed.isValid, false);
  assert.strictEqual(Number.isNaN(bnMixed.value), true);

  // Bengali danda (।) must NEVER be interpreted as a decimal separator
  const bnDanda = parseLocalizedNumber('৫০।৫');
  assert.strictEqual(bnDanda.isValid, false, 'Bengali danda (।) must NOT be accepted as decimal separator');
  assert.strictEqual(Number.isNaN(bnDanda.value), true, 'value must be NaN');
});
