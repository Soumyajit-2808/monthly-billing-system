import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { en } from '../locales/en.js';
import { bn } from '../locales/bn.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.resolve(__dirname, '..');

test('1. BillingWorkspace loadMonth does not depend on t (prevents data loss on language switch)', () => {
  const workspaceSource = fs.readFileSync(
    path.join(srcDir, 'components/billing/BillingWorkspace.jsx'),
    'utf8'
  );

  assert.match(workspaceSource, /const tRef = useRef\(t\);/);
  assert.match(workspaceSource, /tRef\.current = t;/);
  assert.match(workspaceSource, /t:\s*\(\.\.\.args\)\s*=>\s*tRef\.current\(\.\.\.args\)/);

  const loadMonthBlock = workspaceSource.slice(
    workspaceSource.indexOf('const loadMonth = useCallback('),
    workspaceSource.indexOf('useEffect(() => {\n    loadMonth();')
  );
  assert.ok(loadMonthBlock.length > 0, 'loadMonth block should exist');
  assert.doesNotMatch(
    loadMonthBlock,
    /\[month,\s*year,\s*isAuthenticated,\s*t,\s*sequencer\]/,
    'loadMonth must not include t in its useCallback dependency array'
  );
});

test('2. PrintModal does not trigger window.location.reload on language switch', () => {
  const printModalSource = fs.readFileSync(
    path.join(srcDir, 'components/print/PrintModal.jsx'),
    'utf8'
  );
  assert.doesNotMatch(printModalSource, /window\.location\.reload/);
  assert.match(printModalSource, /setLanguage\('bn'\)/);
  assert.match(printModalSource, /setLanguage\('en'\)/);
});

test('3. DailyEntryTable provides Desktop/Mobile toggle with localStorage persistence and defaults to desktop', () => {
  const tableSource = fs.readFileSync(
    path.join(srcDir, 'components/billing/DailyEntryTable.jsx'),
    'utf8'
  );

  assert.match(tableSource, /DAILY_VIEW_STORAGE_KEY = 'mb_daily_entry_view'/);
  assert.match(tableSource, /saved === 'mobile' \? 'mobile' : 'desktop'/);
  assert.match(tableSource, /localStorage\.setItem\(DAILY_VIEW_STORAGE_KEY, nextMode\)/);
  assert.match(tableSource, /t\('daily_view_desktop'\)/);
  assert.match(tableSource, /t\('daily_view_mobile'\)/);
  assert.doesNotMatch(tableSource, /className="[^"]*\bmobile-only\b/);
  assert.doesNotMatch(tableSource, /className="[^"]*\bdesktop-only\b/);
});

test('4. Print-preview viewport allows full horizontal scrolling without clipping left edge', () => {
  const cssSource = fs.readFileSync(path.join(srcDir, 'index.css'), 'utf8');

  const viewportMatch = cssSource.match(/\.print-preview-viewport\s*\{[^}]*\}/);
  assert.ok(viewportMatch, '.print-preview-viewport rule should exist');
  assert.match(viewportMatch[0], /justify-content:\s*flex-start;/);
  assert.doesNotMatch(viewportMatch[0], /justify-content:\s*center;/);

  const paperMatch = cssSource.match(/\.print-paper-wrapper\s*\{[^}]*\}/);
  assert.ok(paperMatch, '.print-paper-wrapper rule should exist');
  assert.match(paperMatch[0], /flex-shrink:\s*0;/);
  assert.match(paperMatch[0], /margin:\s*0 auto;/);
});

test('5. English and Bengali locales include daily_view_desktop and daily_view_mobile', () => {
  assert.equal(typeof en.daily_view_desktop, 'string');
  assert.equal(typeof en.daily_view_mobile, 'string');
  assert.equal(typeof bn.daily_view_desktop, 'string');
  assert.equal(typeof bn.daily_view_mobile, 'string');
});

test('6. PrintModal does not treat empty form1Daily/form2Daily arrays as loaded calculation data', () => {
  const printModalSource = fs.readFileSync(
    path.join(srcDir, 'components/print/PrintModal.jsx'),
    'utf8'
  );
  assert.match(printModalSource, /Array\.isArray\(initialForm1Daily\)\s*&&\s*initialForm1Daily\.length\s*>\s*0/);
  assert.match(printModalSource, /Array\.isArray\(initialForm2Daily\)\s*&&\s*initialForm2Daily\.length\s*>\s*0/);
  assert.match(printModalSource, /if\s*\(hasInitialDaily\)/);
});

test('7. Form1PrintView renders Salt (saltOpening, saltUsed, saltBalance, totalSaltUsed, finalSaltBalance)', () => {
  const form1Source = fs.readFileSync(
    path.join(srcDir, 'components/print/Form1PrintView.jsx'),
    'utf8'
  );
  assert.match(form1Source, /openingStock\?\.salt/);
  assert.match(form1Source, /row\.saltUsed/);
  assert.match(form1Source, /row\.saltBalance/);
  assert.match(form1Source, /totalSaltUsed/);
  assert.match(form1Source, /finalSaltBalance/);
});

test('8. Form1PrintView 17-column widths fit within 277mm A4 landscape content width', () => {
  const form1Source = fs.readFileSync(
    path.join(srcDir, 'components/print/Form1PrintView.jsx'),
    'utf8'
  );
  const lvl1Match = form1Source.match(/<tr className="f1-thead-lvl1">([\s\S]*?)<\/tr>/);
  assert.ok(lvl1Match, 'f1-thead-lvl1 row should exist');
  const widths = [...lvl1Match[1].matchAll(/width:\s*'(\d+)mm'/g)].map((m) => Number(m[1]));
  assert.equal(widths.length, 6, 'Level 1 header should have 6 grouped width cells');
  const totalWidthMm = widths.reduce((sum, w) => sum + w, 0);
  assert.ok(totalWidthMm <= 277, `Total table width ${totalWidthMm}mm must fit within 277mm A4 content width`);
});

import { mergeForm1DailyRows } from './printCalculations.js';

test('9. mergeForm1DailyRows sets Day 1 saltOpening from initialStock and carries forward saltBalance', () => {
  const records = [
    { date: '2026-12-01', status: 'WORKING', salt_received: 1 },
    { date: '2026-12-02', status: 'WORKING', salt_received: 0 },
  ];
  const form1Daily = [
    { date: '2026-12-01', saltReceived: 1, saltUsed: 0.042, saltBalance: 10.958 },
    { date: '2026-12-02', saltReceived: 0, saltUsed: 0, saltBalance: 10.958 },
  ];
  const rows = mergeForm1DailyRows(records, form1Daily, { rice: 100, dal: 10, oil: 1000, salt: 10 });
  assert.equal(rows[0].saltOpening, 10);
  assert.equal(rows[0].saltReceived, 1);
  assert.equal(rows[0].saltUsed, 0.042);
  assert.equal(rows[0].saltBalance, 10.958);
  assert.equal(rows[1].saltOpening, 10.958);
});

test('10. Form1PrintView includes Salt in closing balance and formats receipts summary with flex gap', () => {
  const form1Source = fs.readFileSync(
    path.join(srcDir, 'components/print/Form1PrintView.jsx'),
    'utf8'
  );
  assert.match(form1Source, /className="f1-closing-grid"[\s\S]*finalSaltBalance/);
  assert.match(form1Source, /className="f1-receipts-summary"[\s\S]*gap:\s*'6mm'/);
});

test('11. Form1PrintView renders Salt opening, dash expenditure, and balance on Sunday and other holiday rows', () => {
  const form1Source = fs.readFileSync(
    path.join(srcDir, 'components/print/Form1PrintView.jsx'),
    'utf8'
  );
  const sundayBlock = form1Source.slice(
    form1Source.indexOf('if (isHoliday && isSunday)'),
    form1Source.indexOf('if (isHoliday) {')
  );
  const holidayBlock = form1Source.slice(
    form1Source.indexOf('if (isHoliday) {'),
    form1Source.indexOf('<tr key={row.date} className={isSunday')
  );
  assert.match(sundayBlock, /row\.saltBalance/);
  assert.match(sundayBlock, /—/);
  assert.match(holidayBlock, /row\.saltBalance/);
  assert.match(holidayBlock, /—/);
});

test('12. Form1PrintView uses 13-column 2-col-per-product layout without প্রারম্ভিক in daily headings', () => {
  const form1Source = fs.readFileSync(
    path.join(srcDir, 'components/print/Form1PrintView.jsx'),
    'utf8'
  );
  const theadMatch = form1Source.match(/<thead>([\s\S]*?)<\/thead>/);
  assert.ok(theadMatch, 'thead should exist');
  assert.doesNotMatch(theadMatch[1], /প্রারম্ভিক/);
  assert.match(theadMatch[1], /মজুত \(সেদিনের প্রাপ্তিসহ\)/);
  assert.match(theadMatch[1], /ব্যয় \(অন্য AWC-তে ঋণসহ\)/);
});

test('13. mergeForm1DailyRows includes outgoing loans in totalUsed and reconciles daily stock', () => {
  const records = [
    { date: '2026-12-01', status: 'WORKING', rice_received: 1, rice_loan: 2, salt_received: 1, salt_loan: 0.5 },
  ];
  const form1Daily = [
    { date: '2026-12-01', riceReceived: 1, riceUsed: 15.75, riceBalance: 85.25, saltReceived: 1, saltUsed: 0.042, saltBalance: 10.958 },
  ];
  const rows = mergeForm1DailyRows(records, form1Daily, { rice: 100, dal: 10, oil: 1000, salt: 10 });
  assert.equal(rows[0].riceTotalUsed, 17.75);
  assert.equal(rows[0].riceBalance, 83.25);
  assert.equal(rows[0].saltTotalUsed, 0.542);
  assert.equal(rows[0].saltBalance, 10.458);
});

test('14. Group 2 rice norm is 0.075 kg/person while Group 1 remains 0.110/0.050', () => {
  const ratesViewSource = fs.readFileSync(
    path.join(srcDir, 'components/rates/RatesWeightsView.jsx'),
    'utf8'
  );
  assert.match(ratesViewSource, /rice_mother:\s*'0\.110'/);
  assert.match(ratesViewSource, /rice_child:\s*'0\.050'/);
  assert.match(ratesViewSource, /rice_g2_mother:\s*'0\.075'/);
  assert.match(ratesViewSource, /rice_g2_child:\s*'0\.075'/);
});

test('15. Form1PrintView stock column shows only final available stock without +receipt tag', () => {
  const form1Source = fs.readFileSync(
    path.join(srcDir, 'components/print/Form1PrintView.jsx'),
    'utf8'
  );
  assert.doesNotMatch(form1Source, /f1-receipt-tag/);
});

test('16. Stock Received / Loaned supports positive, negative, and zero signed adjustments', () => {
  assert.equal(en.table_received_header, 'Stock Received / Loaned');
  assert.match(bn.table_received_header, /Stock Received \/ Loaned/);

  const tableSource = fs.readFileSync(
    path.join(srcDir, 'components/billing/DailyEntryTable.jsx'),
    'utf8'
  );
  assert.match(tableSource, /field\.endsWith\('_received'\)/);
  assert.match(tableSource, /min=\{null\}/);

  const safeInputSource = fs.readFileSync(
    path.join(srcDir, 'components/common/SafeNumberInput.jsx'),
    'utf8'
  );
  assert.match(safeInputSource, /min !== undefined && min !== null && parsed\.value < min/);

  // Positive, negative, and zero signed adjustments in mergeForm1DailyRows
  const records = [
    { date: '2026-12-01', status: 'WORKING', rice_received: 5 },
    { date: '2026-12-02', status: 'WORKING', rice_received: -2 },
    { date: '2026-12-03', status: 'WORKING', rice_received: 0 },
  ];
  const form1Daily = [
    { date: '2026-12-01', riceReceived: 5, riceUsed: 10, riceBalance: 95 },
    { date: '2026-12-02', riceReceived: -2, riceUsed: 10, riceBalance: 83 },
    { date: '2026-12-03', riceReceived: 0, riceUsed: 10, riceBalance: 73 },
  ];
  const rows = mergeForm1DailyRows(records, form1Daily, { rice: 100, dal: 0, oil: 0, salt: 0 });
  assert.equal(rows[0].riceBalance, 95);
  assert.equal(rows[1].riceBalance, 83);
  assert.equal(rows[2].riceBalance, 73);
});

test('17. Negative Stock Received/Loaned includes abs(loan) in expenditure column and reconciles closing stock', () => {
  const records = [
    { date: '2026-12-01', status: 'WORKING', rice_received: 10, dal_received: 10, oil_received: 1000, salt_received: 10 },
    { date: '2026-12-02', status: 'WORKING', rice_received: -10, dal_received: -10, oil_received: -1000, salt_received: -10 },
  ];
  const form1Daily = [
    {
      date: '2026-12-01',
      riceReceived: 10, riceUsed: 1.575, riceBalance: 18.425,
      dalReceived: 10, dalUsed: 0.63, dalBalance: 19.37,
      oilReceived: 1000, oilUsed: 42, oilBalance: 1958,
      saltReceived: 10, saltUsed: 0.042, saltBalance: 10.958,
    },
    {
      date: '2026-12-02',
      riceReceived: -10, riceUsed: 1.23, riceBalance: 7.195,
      dalReceived: -10, dalUsed: 0, dalBalance: 9.37,
      oilReceived: -1000, oilUsed: 42, oilBalance: 916,
      saltReceived: -10, saltUsed: 0.042, saltBalance: 0.916,
    },
  ];
  const rows = mergeForm1DailyRows(records, form1Daily, { rice: 10, dal: 10, oil: 1000, salt: 1 });
  assert.equal(rows[1].riceOpening, 18.425);
  assert.equal(rows[1].riceUsed, 1.23);
  assert.equal(rows[1].riceTotalUsed, 11.23);
  assert.equal(rows[1].riceBalance, 7.195);

  assert.equal(rows[1].dalUsed, 0);
  assert.equal(rows[1].dalTotalUsed, 10);
  assert.equal(rows[1].dalBalance, 9.37);

  assert.equal(rows[1].oilUsed, 42);
  assert.equal(rows[1].oilTotalUsed, 1042);
  assert.equal(rows[1].oilBalance, 916);

  assert.equal(rows[1].saltUsed, 0.042);
  assert.equal(rows[1].saltTotalUsed, 10.042);
  assert.equal(rows[1].saltBalance, 0.916);
});

test('18. FormOcrReviewModal wires Run Local OCR button with progress feedback and error handling', () => {
  const modalSource = fs.readFileSync(
    path.join(srcDir, 'components/billing/FormOcrReviewModal.jsx'),
    'utf8'
  );
  assert.match(modalSource, /onClick=\{handleRunOcr\}/);
  assert.match(modalSource, /processFormDocumentsWithOcr\(files,\s*formType,\s*\(p\)\s*=>/);
  assert.match(modalSource, /setOcrProgress\(null\)/);
  assert.match(modalSource, /setErrorMsg\(t\(msg\)\s*\|\|\s*msg\)/);
});
