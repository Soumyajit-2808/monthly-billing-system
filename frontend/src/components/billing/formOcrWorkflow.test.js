import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { validateFormOcrApplication, buildVegetableBillSections } from '../../utils/formOcrExtractor.js';

test('formOcrWorkflow - BillingWorkspace wires FormOcrReviewModal with isReadOnly protection and validation', () => {
  const src = readFileSync(resolve(process.cwd(), 'src/components/billing/BillingWorkspace.jsx'), 'utf8');
  assert.match(src, /\{!isReadOnly\s*&&\s*\(/);
  assert.match(src, /<FormOcrReviewModal/);
  assert.match(src, /isReadOnly=\{isReadOnly\}/);
  assert.match(src, /validateFormOcrApplication/);
  // Applying OCR values must not call saveMonth or submitMonth
  const applyBlock = src.slice(src.indexOf('onApplyForm1='), src.indexOf('</FormOcrReviewModal>') + 25);
  assert.doesNotMatch(applyBlock, /saveMonth|submitMonth|finalizeMonth/);
});

test('formOcrWorkflow - FormOcrReviewModal revokes object URLs on close/unmount and disables Apply when isReadOnly', () => {
  const src = readFileSync(resolve(process.cwd(), 'src/components/billing/FormOcrReviewModal.jsx'), 'utf8');
  assert.match(src, /URL\.revokeObjectURL/);
  assert.match(src, /if\s*\(isReadOnly\s*\|\|\s*!extracted\)\s*return/);
  assert.match(src, /disabled=\{!extracted\s*\|\|\s*isReadOnly\}/);
});

test('formOcrWorkflow - ocr.service.js terminates worker in finally block even on recognition failure', () => {
  const src = readFileSync(resolve(process.cwd(), 'src/services/ocr.service.js'), 'utf8');
  const fnStart = src.indexOf('export async function processFormDocumentsWithOcr');
  const fnBody = src.slice(fnStart);
  assert.match(fnBody, /finally\s*\{[\s\S]*worker\.terminate\(\)/);
});

test('formOcrWorkflow - invalid input is rejected without partial updates', () => {
  const invalidOpening = validateFormOcrApplication({
    openingStock: { rice: '10', dal: 'NaN' },
    dailyRows: [{ day: 2, pregnant_mothers: '5' }],
    month: 11,
    year: 2026,
  });
  assert.equal(invalidOpening.isValid, false);
  assert.ok(invalidOpening.errors.length > 0);
});

test('formOcrWorkflow - Form 2 comparison totals do not overwrite calculated subtotals/grand total', () => {
  const bill = buildVegetableBillSections(
    [
      { date: '2026-11-02', status: 'WORKING', amount: 100 },
      { date: '2026-11-03', status: 'WORKING', amount: 200 },
    ],
    { group1Total: 999, group2Total: 888, grandTotal: 777 },
  );
  assert.equal(bill.group1Subtotal, 100);
  assert.equal(bill.group2Subtotal, 200);
  assert.equal(bill.grandTotal, 300);
  assert.deepEqual(bill.discrepancies, ['group1Total', 'group2Total', 'grandTotal']);
});
