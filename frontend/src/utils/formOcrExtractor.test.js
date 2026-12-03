import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EXTRACTION_STATUS,
  normalizeNumerals,
  classifyNumericToken,
  extractForm1Fields,
  extractForm2Fields,
  parseDateToken,
  sortAndFlagDateEntries,
  buildVegetableBillSections,
  validateFormOcrApplication,
} from './formOcrExtractor.js';
import { en } from '../locales/en.js';
import { bn } from '../locales/bn.js';

test('normalizeNumerals converts Bengali digits to English ASCII digits', () => {
  assert.equal(normalizeNumerals('১২৩.৪৫'), '123.45');
  assert.equal(normalizeNumerals('০৯/১১/২০২৬'), '09/11/2026');
});

test('classifyNumericToken detects recognized, low_confidence, not_found, ambiguous, and possibly_crossed_out', () => {
  assert.equal(classifyNumericToken('25', 90).status, EXTRACTION_STATUS.RECOGNIZED);
  assert.equal(classifyNumericToken('২৫', 45).status, EXTRACTION_STATUS.LOW_CONFIDENCE);
  assert.equal(classifyNumericToken('', 90).status, EXTRACTION_STATUS.NOT_FOUND);
  assert.equal(classifyNumericToken('12/15', 90).status, EXTRACTION_STATUS.AMBIGUOUS);
  assert.equal(classifyNumericToken('~~25~~', 90).status, EXTRACTION_STATUS.POSSIBLY_CROSSED_OUT);
});

test('extractForm1Fields maps opening stock, receipts, and daily rows in Bengali & English without inventing missing values', () => {
  const sampleText = [
    'Opening Rice: ২৫.৫',
    'Opening Dal: 10.2',
    'Rice Received: ৫০',
    '1 Working ১০ ১২ ১৫ ১৪ ১৮ ১৬',
    '2 Holiday',
  ].join('\n');

  const res = extractForm1Fields({ text: sampleText, confidence: 88 });
  assert.equal(res.formType, 'FORM_1');
  assert.equal(res.openingStock.rice.value, '25.5');
  assert.equal(res.openingStock.dal.value, '10.2');
  assert.equal(res.openingStock.oil.status, EXTRACTION_STATUS.NOT_FOUND);
  assert.equal(res.monthlyReceipts.rice_received.value, '50');
  assert.equal(res.dailyRows.length, 2);
  assert.equal(res.dailyRows[0].pregnant_mothers.value, '10');
  assert.equal(res.dailyRows[0].girls_3y_6y.value, '16');
  assert.equal(res.dailyRows[1].status, 'HOLIDAY');
  assert.equal(res.dailyRows[1].pregnant_mothers.status, EXTRACTION_STATUS.NOT_FOUND);
});

test('extractForm2Fields maps Group 1, Group 2, and comparison totals', () => {
  const sampleText = [
    'G1 Chatu: 12 4.50 54.00',
    'G2 Vegetable: ২০ ৫.০০ ১০০.০০',
    'Group 1 Total: 54.00',
    'Grand Total: 154.00',
  ].join('\n');

  const res = extractForm2Fields({ text: sampleText, confidence: 90 });
  assert.equal(res.formType, 'FORM_2');
  assert.equal(res.group1.chatu.quantity.value, '12');
  assert.equal(res.group1.chatu.rate.value, '4.5');
  assert.equal(res.group2.vegetable.amount.value, '100');
  assert.equal(res.comparisonTotals.group1Total.value, '54');
  assert.equal(res.comparisonTotals.grandTotal.value, '154');
  assert.equal(res.comparisonTotals.group2Total.status, EXTRACTION_STATUS.NOT_FOUND);
});

test('English and Bengali locales maintain key parity for all form_ocr_* keys', () => {
  const enKeys = Object.keys(en).filter((k) => k.startsWith('form_ocr_')).sort();
  const bnKeys = Object.keys(bn).filter((k) => k.startsWith('form_ocr_')).sort();
  assert.deepEqual(enKeys, bnKeys);
  assert.ok(enKeys.length >= 15);
});

test('parseDateToken normalizes Bengali/English dates and detects out-of-month or ambiguous dates', () => {
  const bnDate = parseDateToken('০৩/১১/২০২৬', { month: 11, year: 2026 });
  assert.equal(bnDate.date, '2026-11-03');
  assert.equal(bnDate.isOutOfMonth, false);

  const outOfMonth = parseDateToken('2026-12-03', { month: 11, year: 2026 });
  assert.equal(outOfMonth.isOutOfMonth, true);
  assert.equal(outOfMonth.status, EXTRACTION_STATUS.AMBIGUOUS);
});

test('sortAndFlagDateEntries sorts out-of-order rows chronologically and flags duplicates', () => {
  const entries = [
    { date: '2026-11-06', status: 'WORKING' }, // Fri G1
    { date: '2026-11-02', status: 'WORKING' }, // Mon G1
    { date: '2026-11-02', status: 'WORKING' }, // duplicate
    { date: '2026-11-08', status: 'WORKING' }, // Working Sun G2
    { date: '2026-11-15', status: 'HOLIDAY' }, // Holiday Sun
  ];
  const sorted = sortAndFlagDateEntries(entries, { month: 11, year: 2026 });
  assert.equal(sorted[0].date, '2026-11-02');
  assert.equal(sorted[0].group, 'GROUP_1');
  assert.equal(sorted[1].isDuplicate, true);
  assert.equal(sorted[2].date, '2026-11-06');
  assert.equal(sorted[3].date, '2026-11-08');
  assert.equal(sorted[3].group, 'GROUP_2');
  assert.equal(sorted[4].group, null);
});

test('buildVegetableBillSections separates Group 1 and Group 2 chronologically with subtotals, grand total, and discrepancies', () => {
  const entries = [
    { date: '2026-11-04', status: 'WORKING', amount: 120 }, // Wed G1
    { date: '2026-11-02', status: 'WORKING', amount: 100 }, // Mon G1
    { date: '2026-11-08', status: 'WORKING', amount: 250 }, // Working Sun G2
    { date: '2026-11-03', status: 'WORKING', amount: 200 }, // Tue G2
    { date: '2026-11-15', status: 'HOLIDAY', amount: 999 }, // Holiday Sun excluded
  ];
  const bill = buildVegetableBillSections(entries, { group1Total: 220, grandTotal: 700 });
  assert.deepEqual(bill.group1.map((r) => r.date), ['2026-11-02', '2026-11-04']);
  assert.deepEqual(bill.group2.map((r) => r.date), ['2026-11-03', '2026-11-08']);
  assert.equal(bill.group1Subtotal, 220);
  assert.equal(bill.group2Subtotal, 450);
  assert.equal(bill.grandTotal, 670);
  assert.deepEqual(bill.discrepancies, ['grandTotal']);
});

test('validateFormOcrApplication rejects NaN, Infinity, negative numbers, and out-of-month days', () => {
  assert.equal(validateFormOcrApplication({ openingStock: { rice: 'NaN' }, dailyRows: [], month: 11, year: 2026 }).isValid, false);
  assert.equal(validateFormOcrApplication({ openingStock: { rice: -5 }, dailyRows: [], month: 11, year: 2026 }).isValid, false);
  assert.equal(validateFormOcrApplication({ openingStock: { rice: 10 }, dailyRows: [{ day: 31, pregnant_mothers: '5' }], month: 11, year: 2026 }).isValid, false);
  assert.equal(validateFormOcrApplication({ openingStock: { rice: 10 }, dailyRows: [{ day: 30, pregnant_mothers: '5' }], month: 11, year: 2026 }).isValid, true);
});

test('TSV coordinate-aware mapping prevents sparse rows from shifting values into earlier columns', () => {
  const header = 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext';
  const row = (b, l, words) =>
    words.map(([left, conf, text], idx) => `5\t1\t${b}\t1\t${l}\t${idx + 1}\t${left}\t10\t20\t15\t${conf}\t${text}`).join('\n');

  const tsv = [
    header,
    // Row 1 (complete): day 1, 6 headcount columns at x = 100, 200, 300, 400, 500, 600
    row(1, 1, [[20, 90, '1'], [100, 90, '10'], [200, 90, '12'], [300, 90, '15'], [400, 90, '14'], [500, 90, '18'], [600, 90, '16']]),
    // Row 2 (missing middle cell at x=300 boys_6m_3y): Bengali numerals, must NOT shift 14 into boys_6m_3y
    row(1, 2, [[20, 90, '২'], [100, 90, '১১'], [200, 90, '১৩'], [400, 90, '১৪'], [500, 45, '১৯'], [600, 90, '১৭']]),
    // Row 3 (missing first cell x=100 and last cell x=600)
    row(1, 3, [[20, 90, '3'], [200, 90, '8'], [300, 90, '9'], [400, 90, '7'], [500, 90, '6']]),
    // Row 4 (photo 2, overlapping coordinates at x=100)
    row(2, 1, [[20, 90, '4'], [98, 88, '5'], [104, 85, '6']]),
  ].join('\n');

  const res = extractForm1Fields({ tsv });
  assert.equal(res.dailyRows.length, 4);

  // Row 2: missing middle cell
  assert.equal(res.dailyRows[1].pregnant_mothers.value, '11');
  assert.equal(res.dailyRows[1].boys_6m_3y.status, EXTRACTION_STATUS.NOT_FOUND);
  assert.equal(res.dailyRows[1].girls_6m_3y.value, '14');
  assert.equal(res.dailyRows[1].boys_3y_6y.status, EXTRACTION_STATUS.LOW_CONFIDENCE);
  assert.equal(res.dailyRows[1].boys_3y_6y.value, '19');

  // Row 3: missing first and last cell
  assert.equal(res.dailyRows[2].pregnant_mothers.status, EXTRACTION_STATUS.NOT_FOUND);
  assert.equal(res.dailyRows[2].lactating_mothers.value, '8');
  assert.equal(res.dailyRows[2].girls_3y_6y.status, EXTRACTION_STATUS.NOT_FOUND);

  // Row 4: overlapping coordinates -> ambiguous
  assert.equal(res.dailyRows[3].pregnant_mothers.status, EXTRACTION_STATUS.AMBIGUOUS);
});
