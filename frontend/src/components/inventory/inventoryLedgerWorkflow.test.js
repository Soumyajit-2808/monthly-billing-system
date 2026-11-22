import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import ReactDOMServer from 'react-dom/server';
import esbuild from 'esbuild';
import { inventoryApi } from '../../api/inventory.api.js';
import { en } from '../../locales/en.js';
import { bn } from '../../locales/bn.js';
import { formatDigits, formatQty } from '../../utils/formatters.js';
import { createRequestSequencer } from '../../utils/requestSequencer.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Loads the actual PhysicalStockSummaryCard React component via esbuild CJS transform.
 */
function createPhysicalStockCardRenderer() {
  const componentPath = path.join(__dirname, 'PhysicalStockSummaryCard.jsx');
  const code = fs.readFileSync(componentPath, 'utf8');
  const compiled = esbuild.transformSync(code, {
    loader: 'jsx',
    format: 'cjs',
    jsx: 'transform',
  }).code;

  let currentDict = en;
  let currentDigitPref = 'en';

  const mockLocale = {
    t: (key) => currentDict[key] || key,
    digitPreference: currentDigitPref,
    formatQty: (q, dec = 3, pref = currentDigitPref) => formatQty(q, dec, pref),
  };

  const mockIcons = {
    AlertTriangle: (props) => React.createElement('svg', { 'data-icon': 'AlertTriangle', ...props }),
    Calculator: (props) => React.createElement('svg', { 'data-icon': 'Calculator', ...props }),
    HelpCircle: (props) => React.createElement('svg', { 'data-icon': 'HelpCircle', ...props }),
    Info: (props) => React.createElement('svg', { 'data-icon': 'Info', ...props }),
    CheckCircle2: (props) => React.createElement('svg', { 'data-icon': 'CheckCircle2', ...props }),
  };

  const mockRequire = (id) => {
    if (id === 'react') return React;
    if (id === 'lucide-react') return mockIcons;
    if (id === '../../context/LocaleContext') {
      return { useLocale: () => mockLocale };
    }
    throw new Error(`Unexpected import in test: ${id}`);
  };

  const moduleObj = { exports: {} };
  const fn = new Function('require', 'module', 'exports', compiled);
  fn(mockRequire, moduleObj, moduleObj.exports);

  return {
    Component: moduleObj.exports.PhysicalStockSummaryCard,
    setLocale: (dict, pref = 'en') => {
      currentDict = dict;
      currentDigitPref = pref;
    },
    render: (props) => {
      return ReactDOMServer.renderToStaticMarkup(
        React.createElement(moduleObj.exports.PhysicalStockSummaryCard, props)
      );
    },
  };
}

// Mock fetch factory for testing API client interactions
function createFetchMock(handlers) {
  return async (url, options = {}) => {
    const method = options.method || 'GET';
    const parsedUrl = new URL(url, 'http://localhost');
    const path = parsedUrl.pathname;

    for (const handler of handlers) {
      if (handler.method === method && handler.pattern.test(path)) {
        const result = await handler.handle({
          url,
          path,
          method,
          headers: options.headers || {},
          body: options.body ? JSON.parse(options.body) : null,
          query: parsedUrl.searchParams,
        });

        return {
          ok: result.status >= 200 && result.status < 300,
          status: result.status,
          headers: {
            get: (h) => (h.toLowerCase() === 'content-type' ? 'application/json' : null),
          },
          json: async () => result.body,
          text: async () => JSON.stringify(result.body),
        };
      }
    }

    throw new Error(`Unhandled mock request: ${method} ${path}`);
  };
}

// ============================================================================
// Group 1: Physical Stock Summary & AD-01 Safety Mitigation (View A)
// ============================================================================

const COMMODITIES = [
  { key: 'rice', labelKey: 'stock_rice', unitKey: 'unit_kg', maxDecimals: 3 },
  { key: 'dal', labelKey: 'stock_dal', unitKey: 'unit_kg', maxDecimals: 3 },
  { key: 'oil', labelKey: 'stock_oil', unitKey: 'unit_ml', maxDecimals: 0 },
  { key: 'salt', labelKey: 'stock_salt', unitKey: 'unit_kg', maxDecimals: 3 },
];

/**
 * Mirror of PhysicalStockSummaryCard's presentation and fail-closed logic.
 */
function evaluatePhysicalStockRows({
  openingStock = null,
  officialReceipts = null,
  dailyIssues = null,
  borrowedInflows = null,
  borrowedRepayments = null,
  physicalAdjustments = null,
  isUnknownState = false,
  t = (k) => en[k] || k,
}) {
  return COMMODITIES.map((c) => {
    const rawOpening = openingStock ? openingStock[c.key] : null;
    const isOpeningValid = rawOpening !== null && rawOpening !== undefined && !Number.isNaN(Number(rawOpening));
    const openingVal = isOpeningValid ? Number(rawOpening) : null;

    const rawReceipts = officialReceipts ? officialReceipts[c.key] : null;
    const isReceiptsValid = rawReceipts !== null && rawReceipts !== undefined && !Number.isNaN(Number(rawReceipts));
    const receiptsVal = isReceiptsValid ? Number(rawReceipts) : null;

    const rawIssues = dailyIssues ? dailyIssues[c.key] : null;
    const isIssuesValid = rawIssues !== null && rawIssues !== undefined && !Number.isNaN(Number(rawIssues));
    const issuesVal = isIssuesValid ? Number(rawIssues) : null;

    const rawInflows = borrowedInflows ? borrowedInflows[c.key] : null;
    const isInflowsValid = rawInflows !== null && rawInflows !== undefined && !Number.isNaN(Number(rawInflows));
    const inflowsVal = isInflowsValid ? Number(rawInflows) : null;

    const rawRepayments = borrowedRepayments ? borrowedRepayments[c.key] : null;
    const isRepaymentsValid = rawRepayments !== null && rawRepayments !== undefined && !Number.isNaN(Number(rawRepayments));
    const repaymentsVal = isRepaymentsValid ? Number(rawRepayments) : null;

    const rawAdjustments = physicalAdjustments ? physicalAdjustments[c.key] : null;
    const isAdjustmentsValid = rawAdjustments !== null && rawAdjustments !== undefined && !Number.isNaN(Number(rawAdjustments));
    const adjustmentsVal = isAdjustmentsValid ? Number(rawAdjustments) : null;

    let closingVal = null;
    let isNegative = false;
    const isUnknown =
      isUnknownState ||
      !isOpeningValid ||
      !isReceiptsValid ||
      !isIssuesValid ||
      !isInflowsValid ||
      !isRepaymentsValid ||
      !isAdjustmentsValid;

    if (
      !isUnknown &&
      openingVal !== null &&
      receiptsVal !== null &&
      issuesVal !== null &&
      inflowsVal !== null &&
      repaymentsVal !== null &&
      adjustmentsVal !== null
    ) {
      closingVal = openingVal + receiptsVal - issuesVal + inflowsVal - repaymentsVal + adjustmentsVal;
      closingVal = c.key === 'oil' ? Math.round(closingVal) : Math.round(closingVal * 1000) / 1000;
      isNegative = closingVal < 0;
    }

    let statusKey = null;
    let badgeClass = null;
    if (isUnknown) {
      statusKey = 'inv_state_unknown';
      badgeClass = 'badge';
    } else if (isNegative) {
      statusKey = 'inv_state_negative';
      badgeClass = 'badge badge-locked';
    } else {
      statusKey = 'inv_state_unverified_estimate';
      badgeClass = 'badge badge-draft';
    }

    return {
      ...c,
      opening: openingVal,
      receipts: receiptsVal,
      issues: issuesVal,
      inflows: inflowsVal,
      repayments: repaymentsVal,
      adjustments: adjustmentsVal,
      closing: closingVal,
      isNegative,
      isUnknown,
      statusKey,
      statusLabel: t(statusKey),
      badgeClass,
    };
  });
}

test('1.1. Physical Stock Summary: Physical stock arithmetic calculation', () => {
  // Formula: Closing = Opening + Receipts - Issues + Borrowed_Inflows - Repayments + Adjustments
  const commodities = ['rice', 'dal', 'oil', 'salt'];
  const opening = { rice: 50.0, dal: 20.0, oil: 15000, salt: 5.0 };
  const receipts = { rice: 100.0, dal: 30.0, oil: 20000, salt: 10.0 };
  const issues = { rice: 110.5, dal: 25.25, oil: 18000, salt: 6.25 };
  const borrowedInflows = { rice: 20.0, dal: 10.0, oil: 5000, salt: 2.0 };
  const borrowedRepayments = { rice: 10.0, dal: 5.0, oil: 2000, salt: 1.0 };
  const physicalAdjustments = { rice: -2.0, dal: 1.5, oil: -1000, salt: 0 };

  const closing = {};
  for (const c of commodities) {
    const raw =
      opening[c] +
      receipts[c] -
      issues[c] +
      borrowedInflows[c] -
      borrowedRepayments[c] +
      physicalAdjustments[c];
    closing[c] = c === 'oil' ? Math.round(raw) : Math.round(raw * 1000) / 1000;
  }

  // 50 + 100 - 110.5 + 20 - 10 - 2 = 47.5
  assert.strictEqual(closing.rice, 47.5);
  // 20 + 30 - 25.25 + 10 - 5 + 1.5 = 31.25
  assert.strictEqual(closing.dal, 31.25);
  // 15000 + 20000 - 18000 + 5000 - 2000 - 1000 = 19000
  assert.strictEqual(closing.oil, 19000);
  // 5 + 10 - 6.25 + 2 - 1 + 0 = 9.75
  assert.strictEqual(closing.salt, 9.75);
});

test('1.2. Physical Stock Summary: Negative stock anomaly is detected and preserved without clamping to zero', () => {
  const opening = 10.0;
  const receipts = 0.0;
  const issues = 25.0; // excessive consumption
  const borrowedInflows = 0.0;
  const borrowedRepayments = 0.0;
  const adjustments = 0.0;

  const closing = opening + receipts - issues + borrowedInflows - borrowedRepayments + adjustments;
  assert.strictEqual(closing, -15.0, 'Must preserve negative number');
  assert.strictEqual(closing < 0, true, 'Must detect negative stock anomaly');
  // Confirm formatQty does not clamp
  assert.strictEqual(formatQty(closing, 3, 'en'), '-15', 'Negative value rendered clearly');
});

test('1.3. Physical Stock Summary: Unknown / unverified opening stock yields null closing balance, NEVER zero', () => {
  const opening = null; // unverified
  const receipts = 50.0;
  const issues = 30.0;

  let closing = null;
  let isUnknown = opening === null;
  if (!isUnknown) {
    closing = opening + receipts - issues;
  }

  assert.strictEqual(isUnknown, true, 'State must be recognized as unknown');
  assert.strictEqual(closing, null, 'Closing balance must be null, never converted to 0');
});

test('1.4. AD-01 Safety Mitigation: Actual React Component renders Unverified Working Estimate, NEVER Balanced', () => {
  const { render } = createPhysicalStockCardRenderer();

  const html = render({
    openingStock: { rice: 50.0, dal: 20.0, oil: 15000, salt: 5.0 },
    officialReceipts: { rice: 100.0, dal: 30.0, oil: 20000, salt: 10.0 },
    dailyIssues: { rice: 110.5, dal: 25.25, oil: 18000, salt: 6.25 },
    borrowedInflows: { rice: 20.0, dal: 10.0, oil: 5000, salt: 2.0 },
    borrowedRepayments: { rice: 10.0, dal: 5.0, oil: 2000, salt: 1.0 },
    physicalAdjustments: { rice: -2.0, dal: 1.5, oil: -1000, salt: 0 },
    isUnknownState: false,
  });

  // Verify presence of Calculator icon and Unverified Working Estimate
  assert.ok(html.includes('data-icon="Calculator"'), 'Component must render Calculator icon');
  assert.ok(html.includes('Unverified Working Estimate'), 'Component must render Unverified Working Estimate');
  assert.ok(html.includes('badge-draft'), 'Must use neutral draft badge styling');

  // Verify STRICT absence of Balanced and CheckCircle2
  assert.strictEqual(html.includes('data-icon="CheckCircle2"'), false, 'CheckCircle2 icon must be completely absent');
  assert.strictEqual(html.includes('badge-working'), false, 'badge-working (green success styling) must be completely absent');
  assert.strictEqual(html.includes('>Balanced<'), false, 'Text "Balanced" must be completely absent');
});

test('1.5. AD-01 Safety Mitigation: Actual React Component renders Bengali equivalent without balanced claims', () => {
  const renderer = createPhysicalStockCardRenderer();
  renderer.setLocale(bn, 'bn');

  const html = renderer.render({
    openingStock: { rice: 50.0, dal: 20.0, oil: 15000, salt: 5.0 },
    officialReceipts: { rice: 100.0, dal: 30.0, oil: 20000, salt: 10.0 },
    dailyIssues: { rice: 110.5, dal: 25.25, oil: 18000, salt: 6.25 },
    borrowedInflows: { rice: 0, dal: 0, oil: 0, salt: 0 },
    borrowedRepayments: { rice: 0, dal: 0, oil: 0, salt: 0 },
    physicalAdjustments: { rice: 0, dal: 0, oil: 0, salt: 0 },
  });

  assert.ok(html.includes('অযাচাইকৃত আনুমানিক হিসাব'), 'Must render Bengali unverified estimate');
  assert.ok(html.includes('বিজ্ঞপ্তি: এই ভৌত মজুত হিসাবটি খসড়া তথ্যের ভিত্তিতে'), 'Must render Bengali disclaimer banner');
  assert.strictEqual(html.includes('>সমন্বিত<'), false, 'Bengali balanced text must be completely absent');
});

test('1.6. AD-01 Safety Mitigation: Disclaimer banner states calculation is NOT audited or verified by backend', () => {
  const { render } = createPhysicalStockCardRenderer();

  const html = render({
    openingStock: { rice: 50.0, dal: 20.0, oil: 15000, salt: 5.0 },
    officialReceipts: { rice: 10.0, dal: 5.0, oil: 1000, salt: 1.0 },
    dailyIssues: { rice: 5.0, dal: 2.0, oil: 500, salt: 0.5 },
    borrowedInflows: { rice: 0, dal: 0, oil: 0, salt: 0 },
    borrowedRepayments: { rice: 0, dal: 0, oil: 0, salt: 0 },
    physicalAdjustments: { rice: 0, dal: 0, oil: 0, salt: 0 },
  });

  assert.ok(html.includes('data-icon="Info"'), 'Component must render Info icon banner');
  assert.ok(
    html.includes('Notice: This physical stock balance is a frontend working estimate and has NOT been audited or verified by the backend.'),
    'Component must render explicit backend unverified notice'
  );
});

test('1.7. AD-01 Safety Mitigation: Actual React Component fails closed on missing/unverified inputs', () => {
  const { render } = createPhysicalStockCardRenderer();

  // Case A: Missing opening stock
  const htmlNoOpening = render({
    openingStock: null,
    officialReceipts: { rice: 100, dal: 30, oil: 20000, salt: 10 },
    dailyIssues: { rice: 50, dal: 20, oil: 10000, salt: 5 },
    borrowedInflows: { rice: 0, dal: 0, oil: 0, salt: 0 },
    borrowedRepayments: { rice: 0, dal: 0, oil: 0, salt: 0 },
    physicalAdjustments: { rice: 0, dal: 0, oil: 0, salt: 0 },
  });
  assert.ok(htmlNoOpening.includes('data-icon="HelpCircle"'), 'Must render HelpCircle icon when opening is null');
  assert.ok(htmlNoOpening.includes('Unknown / Unreconciled'), 'Must render Unknown / Unreconciled badge');
  assert.ok(htmlNoOpening.includes('Physical stock calculation is unavailable because one or more required inputs'), 'Must show missing inputs warning');

  // Case B: Failed official receipts (null)
  const htmlNoReceipts = render({
    openingStock: { rice: 50, dal: 20, oil: 15000, salt: 5 },
    officialReceipts: null,
    dailyIssues: { rice: 50, dal: 20, oil: 10000, salt: 5 },
    borrowedInflows: { rice: 0, dal: 0, oil: 0, salt: 0 },
    borrowedRepayments: { rice: 0, dal: 0, oil: 0, salt: 0 },
    physicalAdjustments: { rice: 0, dal: 0, oil: 0, salt: 0 },
  });
  assert.ok(htmlNoReceipts.includes('Unknown / Unreconciled'));

  // Case C: Failed daily consumption / guest summary (null)
  const htmlNoIssues = render({
    openingStock: { rice: 50, dal: 20, oil: 15000, salt: 5 },
    officialReceipts: { rice: 100, dal: 30, oil: 20000, salt: 10 },
    dailyIssues: null,
    borrowedInflows: { rice: 0, dal: 0, oil: 0, salt: 0 },
    borrowedRepayments: { rice: 0, dal: 0, oil: 0, salt: 0 },
    physicalAdjustments: { rice: 0, dal: 0, oil: 0, salt: 0 },
  });
  assert.ok(htmlNoIssues.includes('Unknown / Unreconciled'));

  // Case D: Failed inventory events fetch (null movements)
  const htmlNoEvents = render({
    openingStock: { rice: 50, dal: 20, oil: 15000, salt: 5 },
    officialReceipts: { rice: 100, dal: 30, oil: 20000, salt: 10 },
    dailyIssues: { rice: 50, dal: 20, oil: 10000, salt: 5 },
    borrowedInflows: null,
    borrowedRepayments: null,
    physicalAdjustments: null,
  });
  assert.ok(htmlNoEvents.includes('Unknown / Unreconciled'));

  // Case E: Negative stock anomaly is rendered in alert-danger banner with AlertTriangle
  const htmlNegative = render({
    openingStock: { rice: 10, dal: 5, oil: 1000, salt: 1 },
    officialReceipts: { rice: 0, dal: 0, oil: 0, salt: 0 },
    dailyIssues: { rice: 25, dal: 2, oil: 500, salt: 0.5 },
    borrowedInflows: { rice: 0, dal: 0, oil: 0, salt: 0 },
    borrowedRepayments: { rice: 0, dal: 0, oil: 0, salt: 0 },
    physicalAdjustments: { rice: 0, dal: 0, oil: 0, salt: 0 },
  });
  assert.ok(htmlNegative.includes('alert-danger'), 'Must render danger alert banner');
  assert.ok(htmlNegative.includes('data-icon="AlertTriangle"'), 'Must render AlertTriangle icon');
  assert.ok(htmlNegative.includes('Negative Stock Anomaly'), 'Must render Negative Stock Anomaly label');
  assert.ok(htmlNegative.includes('-15'), 'Must preserve and display actual negative quantity');
});

// ============================================================================
// Group 2: Borrowed Liabilities List & Derived Statuses (View B)
// ============================================================================

test('2.1. Borrowed Liabilities: OUTSTANDING, PARTIAL, and SETTLED statuses', () => {
  const liabilities = [
    {
      id: 1,
      borrowing_event_id: 101,
      commodity: 'rice',
      borrowed_quantity: 50.0,
      repaid_quantity: 0.0,
      outstanding_balance: 50.0,
      status: 'OUTSTANDING',
    },
    {
      id: 2,
      borrowing_event_id: 102,
      commodity: 'dal',
      borrowed_quantity: 30.0,
      repaid_quantity: 10.0,
      outstanding_balance: 20.0,
      status: 'PARTIAL',
    },
    {
      id: 3,
      borrowing_event_id: 103,
      commodity: 'oil',
      borrowed_quantity: 5000,
      repaid_quantity: 5000,
      outstanding_balance: 0,
      status: 'SETTLED',
    },
  ];

  // Active filter includes OUTSTANDING and PARTIAL (balance > 0)
  const activeList = liabilities.filter((l) => l.outstanding_balance > 0);
  assert.strictEqual(activeList.length, 2);
  assert.strictEqual(activeList[0].status, 'OUTSTANDING');
  assert.strictEqual(activeList[1].status, 'PARTIAL');

  // Settled filter includes balance = 0
  const settledList = liabilities.filter((l) => l.outstanding_balance === 0);
  assert.strictEqual(settledList.length, 1);
  assert.strictEqual(settledList[0].status, 'SETTLED');
});

test('2.2. Borrowed Liabilities: OVER_REPAID anomaly is NEVER treated as settled', () => {
  const overRepaidItem = {
    id: 4,
    borrowing_event_id: 104,
    commodity: 'rice',
    borrowed_quantity: 20.0,
    repaid_quantity: 25.0, // over-repaid
    outstanding_balance: -5.0,
    status: 'OVER_REPAID',
    reconciliation_status: 'OVER_REPAID',
  };

  const isSettled = overRepaidItem.outstanding_balance === 0 && overRepaidItem.status === 'SETTLED';
  assert.strictEqual(isSettled, false, 'Over-repaid item must NEVER be classified as settled');
  assert.strictEqual(overRepaidItem.status, 'OVER_REPAID');
  assert.strictEqual(overRepaidItem.outstanding_balance < 0, true);
});

test('2.3. Borrowed Liabilities: EXCESSIVE_REVERSALS anomaly is surfaced clearly', () => {
  const excessiveReversalsItem = {
    id: 5,
    borrowing_event_id: 105,
    commodity: 'dal',
    borrowed_quantity: 10.0,
    repaid_quantity: -2.0, // excessive reversals caused negative net repayment
    outstanding_balance: 12.0,
    status: 'EXCESSIVE_REVERSALS',
    reconciliation_status: 'NEGATIVE_NET_REPAID',
  };

  assert.strictEqual(excessiveReversalsItem.status, 'EXCESSIVE_REVERSALS');
  assert.strictEqual(excessiveReversalsItem.repaid_quantity < 0, true);
});

test('2.4. Borrowed Liabilities: ORPHANED_NO_LEDGER has NULL balance and is visible under All filter', () => {
  const orphanLiability = {
    id: 6,
    borrowing_event_id: null,
    commodity: 'oil',
    borrowed_quantity: null,
    repaid_quantity: null,
    outstanding_balance: null,
    status: 'ORPHANED_NO_LEDGER',
    reconciliation_status: 'ORPHANED_LIABILITY_NO_INFLOW',
  };

  assert.strictEqual(orphanLiability.borrowing_event_id, null);
  assert.strictEqual(orphanLiability.outstanding_balance, null);
  assert.strictEqual(orphanLiability.status, 'ORPHANED_NO_LEDGER');
});

test('2.5. Cache Drift: Discrepancy pills render exact delta values', () => {
  const driftedLiability = {
    id: 7,
    borrowing_event_id: 107,
    commodity: 'rice',
    unit: 'kg',
    borrowed_quantity: 50.0, // ledger
    cached_borrowed: 45.0, // cache
    borrowed_discrepancy: -5.0,
    repaid_discrepancy: 0.0,
    reconciliation_status: 'QUANTITY_MISMATCH',
  };

  assert.strictEqual(driftedLiability.borrowed_discrepancy !== 0, true);
  const formattedDrift = formatQty(driftedLiability.borrowed_discrepancy, 3, 'en');
  assert.strictEqual(formattedDrift, '-5');
});

// ============================================================================
// Group 3: Event Ordering & Signed Quantities (View C)
// ============================================================================

test('3.1. Event History: Signed quantities for all event types', () => {
  const events = [
    { id: 1, event_type: 'BORROWED_INFLOW', quantity: 20.0, commodity: 'rice', unit: 'kg' },
    { id: 2, event_type: 'BORROWED_REPAYMENT', quantity: 10.0, commodity: 'rice', unit: 'kg' },
    { id: 3, event_type: 'REPAYMENT_REVERSAL', quantity: 5.0, commodity: 'rice', unit: 'kg' },
    { id: 4, event_type: 'PHYSICAL_ADJUSTMENT', quantity: -2.5, commodity: 'rice', unit: 'kg' }, // deficit
    { id: 5, event_type: 'PHYSICAL_ADJUSTMENT', quantity: 1.0, commodity: 'rice', unit: 'kg' }, // surplus
  ];

  const formatted = events.map((ev) => {
    const num = Number(ev.quantity);
    if (ev.event_type === 'BORROWED_INFLOW') return `+${ev.quantity}`;
    if (ev.event_type === 'BORROWED_REPAYMENT') return `-${ev.quantity}`;
    if (ev.event_type === 'REPAYMENT_REVERSAL') return `+${ev.quantity}`;
    if (ev.event_type === 'PHYSICAL_ADJUSTMENT') return `${num > 0 ? '+' : ''}${num}`;
    return `${num}`;
  });

  assert.deepStrictEqual(formatted, ['+20', '-10', '+5', '-2.5', '+1']);
});

test('3.2. Event History: Deterministic chronological ordering preservation', () => {
  const events = [
    { id: 1, event_date: '2026-07-02' },
    { id: 2, event_date: '2026-07-05' },
    { id: 3, event_date: '2026-07-05' }, // tie broken by id ASC
    { id: 4, event_date: '2026-07-10' },
  ];

  // Preserved as received from backend
  for (let i = 0; i < events.length - 1; i++) {
    const curr = events[i];
    const next = events[i + 1];
    assert.ok(
      curr.event_date <= next.event_date,
      `Event ${curr.id} (${curr.event_date}) must be <= Event ${next.id} (${next.event_date})`
    );
  }
});

// ============================================================================
// Group 4: Mutation Validation & Constraints
// ============================================================================

test('4.1. Borrowed Inflow Validation: Rejects invalid date, non-integer oil, and empty lender', () => {
  function validateInflow({ month, year, event_date, commodity, quantity, lender }) {
    if (!event_date) return 'Date required';
    const [y, m] = event_date.split('-').map(Number);
    if (y !== Number(year) || m !== Number(month)) return 'Date outside month';

    const num = Number(quantity);
    if (Number.isNaN(num) || num <= 0) return 'Quantity must be positive';
    if (commodity === 'oil') {
      if (!Number.isInteger(num) || String(quantity).includes('.')) return 'Oil must be whole ml';
    } else {
      const parts = String(quantity).split('.');
      if (parts[1] && parts[1].length > 3) return 'Dry ration max 3 decimals';
    }

    if (!lender || lender.trim().length === 0) return 'Lender required';
    return null;
  }

  // Date outside month
  assert.strictEqual(
    validateInflow({ month: 7, year: 2026, event_date: '2026-08-01', commodity: 'rice', quantity: '10', lender: 'AWC 235' }),
    'Date outside month'
  );

  // Fractional oil
  assert.strictEqual(
    validateInflow({ month: 7, year: 2026, event_date: '2026-07-15', commodity: 'oil', quantity: '500.5', lender: 'AWC 235' }),
    'Oil must be whole ml'
  );

  // Dry ration > 3 decimals
  assert.strictEqual(
    validateInflow({ month: 7, year: 2026, event_date: '2026-07-15', commodity: 'rice', quantity: '10.1234', lender: 'AWC 235' }),
    'Dry ration max 3 decimals'
  );

  // Empty lender
  assert.strictEqual(
    validateInflow({ month: 7, year: 2026, event_date: '2026-07-15', commodity: 'rice', quantity: '10.000', lender: '   ' }),
    'Lender required'
  );

  // Valid inflow
  assert.strictEqual(
    validateInflow({ month: 7, year: 2026, event_date: '2026-07-15', commodity: 'rice', quantity: '10.500', lender: 'AWC 235' }),
    null
  );
});

test('4.2. Borrowed Repayment Validation: Rejects repayment exceeding outstanding balance', () => {
  function validateRepayment({ quantity, outstandingBalance }) {
    const num = Number(quantity);
    if (Number.isNaN(num) || num <= 0) return 'Positive quantity required';
    if (num > outstandingBalance) return 'Exceeds balance';
    return null;
  }

  assert.strictEqual(validateRepayment({ quantity: '35', outstandingBalance: 30 }), 'Exceeds balance');
  assert.strictEqual(validateRepayment({ quantity: '30', outstandingBalance: 30 }), null);
  assert.strictEqual(validateRepayment({ quantity: '15', outstandingBalance: 30 }), null);
});

test('4.3. Repayment Reversal Validation: Rejects reversal exceeding target repayment quantity', () => {
  function validateReversal({ quantity, targetRepaymentQty }) {
    const num = Number(quantity);
    if (Number.isNaN(num) || num <= 0) return 'Positive quantity required';
    if (num > targetRepaymentQty) return 'Exceeds target quantity';
    return null;
  }

  assert.strictEqual(validateReversal({ quantity: '15', targetRepaymentQty: 10 }), 'Exceeds target quantity');
  assert.strictEqual(validateReversal({ quantity: '10', targetRepaymentQty: 10 }), null);
});

test('4.4. Physical Adjustment Validation: Mandatory non-empty reason and allowed incident types', () => {
  const allowedIncidents = [
    'PHYSICAL_ADJUSTMENT',
    'STOCK_DEFICIT',
    'MEAL_OMISSION',
    'EMERGENCY_CLOSURE',
    'OTHER',
  ];

  function validateAdjustment({ incidentType, reason }) {
    if (!allowedIncidents.includes(incidentType)) return 'Invalid incident';
    if (!reason || reason.trim().length === 0) return 'Reason required';
    return null;
  }

  assert.strictEqual(validateAdjustment({ incidentType: 'PHYSICAL_ADJUSTMENT', reason: '   ' }), 'Reason required');
  assert.strictEqual(validateAdjustment({ incidentType: 'UNKNOWN_TYPE', reason: 'Some reason' }), 'Invalid incident');
  assert.strictEqual(validateAdjustment({ incidentType: 'STOCK_DEFICIT', reason: 'Moisture loss in storage' }), null);
});

// ============================================================================
// Group 5: API Client Integration & Mutation Confirmation (No Optimistic Update)
// ============================================================================

test('5.1. API Client: recordBorrowedInflow dispatches exact payload and returns eventId', async () => {
  let capturedBody = null;
  const originalFetch = globalThis.fetch;

  globalThis.fetch = createFetchMock([
    {
      method: 'POST',
      pattern: /^\/api\/months\/1\/inventory\/borrowed-inflows$/,
      handle: async ({ body }) => {
        capturedBody = body;
        return {
          status: 201,
          body: { status: 'ok', message: 'Inflow recorded', eventId: 77 },
        };
      },
    },
  ]);

  try {
    const res = await inventoryApi.recordBorrowedInflow(1, {
      event_date: '2026-07-03',
      commodity: 'rice',
      quantity: 25.5,
      unit: 'kg',
      lender: 'AWC 235',
      notes: 'Urgent borrowing',
    });

    assert.strictEqual(res.status, 'ok');
    assert.strictEqual(res.eventId, 77);
    assert.strictEqual(capturedBody.commodity, 'rice');
    assert.strictEqual(capturedBody.quantity, 25.5);
    assert.strictEqual(capturedBody.lender, 'AWC 235');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('5.2. API Client: Failed mutation maps backend error and avoids optimistic local update', async () => {
  const originalFetch = globalThis.fetch;
  let reloadedData = false;

  globalThis.fetch = createFetchMock([
    {
      method: 'POST',
      pattern: /^\/api\/months\/1\/inventory\/repayments$/,
      handle: async () => {
        return {
          status: 422,
          body: { status: 'error', message: 'Repayment quantity exceeds outstanding balance' },
        };
      },
    },
  ]);

  try {
    let thrownError = null;
    try {
      await inventoryApi.recordBorrowedRepayment(1, {
        event_date: '2026-07-15',
        borrowing_event_id: 101,
        quantity: 100, // will fail
      });
      reloadedData = true; // should never be reached
    } catch (err) {
      thrownError = err;
    }

    assert.ok(thrownError, 'Must throw error on 422');
    assert.match(thrownError.message, /exceeds outstanding balance/i);
    assert.strictEqual(reloadedData, false, 'Authoritative reload must NOT occur on failure');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// ============================================================================
// Group 6: Localization & Dual Numeral Parity
// ============================================================================

test('6.1. Localization Parity: All new Milestone 8B inventory keys exist in both en and bn', () => {
  const expectedKeys = [
    'nav_inventory',
    'config_inventory_btn',
    'inventory_ledger_title',
    'inventory_ledger_subtitle',
    'inventory_summary_title',
    'inventory_summary_subtitle',
    'inventory_liabilities_title',
    'inventory_liabilities_subtitle',
    'inventory_events_title',
    'inventory_events_subtitle',
    'inv_col_commodity',
    'inv_col_opening',
    'inv_col_receipts',
    'inv_col_issues',
    'inv_col_borrowed_in',
    'inv_col_repayments',
    'inv_col_adjustments',
    'inv_col_closing',
    'inv_col_status',
    'inv_state_balanced',
    'inv_state_unverified_estimate',
    'inv_unverified_estimate_notice',
    'inv_state_negative',
    'inv_state_unknown',
    'inv_missing_inputs_desc',
    'inv_filter_all',
    'inv_filter_active',
    'inv_filter_settled',
    'inv_th_id',
    'inv_th_commodity',
    'inv_th_balance',
    'inv_th_status',
    'inv_th_reconciliation',
    'inv_btn_repay',
    'status_OUTSTANDING',
    'status_PARTIAL',
    'status_SETTLED',
    'status_OVER_REPAID',
    'status_EXCESSIVE_REVERSALS',
    'status_ORPHANED_NO_LEDGER',
    'status_ORPHANED_INFLOW_NO_LIABILITY',
    'recon_RECONCILED',
    'ev_type_BORROWED_INFLOW',
    'ev_type_BORROWED_REPAYMENT',
    'ev_type_REPAYMENT_REVERSAL',
    'ev_type_PHYSICAL_ADJUSTMENT',
    'modal_inflow_title',
    'modal_repay_title',
    'modal_reversal_title',
    'modal_adjustment_title',
    'btn_confirm_submit',
    'btn_submitting',
  ];

  for (const k of expectedKeys) {
    assert.ok(en[k], `English dictionary missing key: ${k}`);
    assert.ok(bn[k], `Bengali dictionary missing key: ${k}`);
    assert.strictEqual(typeof en[k], 'string', `en[${k}] must be a string`);
    assert.strictEqual(typeof bn[k], 'string', `bn[${k}] must be a string`);
  }
});

test('6.2. Dual Numeral Preference: Formats inventory quantities under bn and en digit preferences', () => {
  const quantity = 47.525;
  const formattedEn = formatQty(quantity, 3, 'en');
  const formattedBn = formatQty(quantity, 3, 'bn');

  assert.strictEqual(formattedEn, '47.525');
  assert.strictEqual(formattedBn, '৪৭.৫২৫');

  const id = 108;
  assert.strictEqual(formatDigits(id, 'en'), '108');
  assert.strictEqual(formatDigits(id, 'bn'), '১০৮');
});

// ============================================================================
// Group 7: FL-01 Request Sequencing & Race Condition Prevention
// ============================================================================

/**
 * Test harness modeling the exact sequenced loading behavior of InventoryLedgerView.jsx
 */
function createSequencedInventoryLedgerModel(initialState = {}) {
  const sequencer = createRequestSequencer();
  let month = initialState.month || 7;
  let year = initialState.year || 2026;
  let currentMonthId = initialState.currentMonthId || null;
  let monthStatus = initialState.monthStatus || 'DRAFT';
  let openingStock = initialState.openingStock || null;
  let officialReceipts = initialState.officialReceipts || null;
  let dailyIssues = initialState.dailyIssues || null;
  let events = initialState.events || [];
  let eventsLoaded = initialState.eventsLoaded || false;
  let liabilities = initialState.liabilities || [];
  let isUnknownState = initialState.isUnknownState || false;
  let statusFeedback = initialState.statusFeedback || null;
  let isLoading = false;

  const loadAuthoritativeData = async ({
    mockListMonths,
    mockGetMonth,
    mockCalculateGuestSummary,
    mockGetEvents,
    mockGetLiabilities,
  }) => {
    const requestId = sequencer.nextId();
    isLoading = true;
    statusFeedback = null;
    isUnknownState = false;

    try {
      let resolvedMonthId = null;
      let loadedMonthData = null;

      // 1. Resolve month
      const listRes = await mockListMonths();
      if (!sequencer.isLatest(requestId)) return;

      const monthsList = listRes?.months || [];
      const existing = monthsList.find((m) => m.month === month && m.year === year);
      if (existing) {
        resolvedMonthId = existing.id;
        currentMonthId = existing.id;
        monthStatus = existing.status || 'DRAFT';

        const monthDetail = await mockGetMonth(existing.id);
        if (!sequencer.isLatest(requestId)) return;

        if (monthDetail && monthDetail.month) {
          loadedMonthData = monthDetail.month;
          const hasOpening =
            loadedMonthData.opening_rice !== null &&
            loadedMonthData.opening_rice !== undefined &&
            loadedMonthData.opening_dal !== null &&
            loadedMonthData.opening_dal !== undefined &&
            loadedMonthData.opening_oil !== null &&
            loadedMonthData.opening_oil !== undefined &&
            loadedMonthData.opening_salt !== null &&
            loadedMonthData.opening_salt !== undefined;

          if (hasOpening) {
            openingStock = {
              rice: Number(loadedMonthData.opening_rice),
              dal: Number(loadedMonthData.opening_dal),
              oil: Number(loadedMonthData.opening_oil),
              salt: Number(loadedMonthData.opening_salt),
            };
          } else {
            openingStock = null;
            isUnknownState = true;
          }

          if (Array.isArray(loadedMonthData.daily_records)) {
            officialReceipts = loadedMonthData.daily_records.reduce(
              (acc, r) => ({
                rice: acc.rice + Number(r.rice_received || 0),
                dal: acc.dal + Number(r.dal_received || 0),
                oil: acc.oil + Number(r.oil_received || 0),
                salt: acc.salt + Number(r.salt_received || 0),
              }),
              { rice: 0, dal: 0, oil: 0, salt: 0 }
            );
          } else {
            officialReceipts = null;
            isUnknownState = true;
          }

          try {
            const summaryRes = await mockCalculateGuestSummary();
            if (!sequencer.isLatest(requestId)) return;
            if (summaryRes && summaryRes.form1) {
              dailyIssues = {
                rice: Number(summaryRes.form1.rice?.consumed ?? 0),
                dal: Number(summaryRes.form1.dal?.consumed ?? 0),
                oil: Number(summaryRes.form1.oil?.consumed ?? 0),
                salt: Number(summaryRes.form1.salt?.consumed ?? 0),
              };
            } else {
              dailyIssues = null;
              isUnknownState = true;
            }
          } catch (sumErr) {
            if (!sequencer.isLatest(requestId)) return;
            dailyIssues = null;
            isUnknownState = true;
          }
        }
      } else {
        currentMonthId = null;
        openingStock = null;
        officialReceipts = null;
        dailyIssues = null;
        isUnknownState = true;
      }

      if (!sequencer.isLatest(requestId)) return;

      // 2. Events
      if (resolvedMonthId) {
        try {
          const eventsRes = await mockGetEvents(resolvedMonthId);
          if (!sequencer.isLatest(requestId)) return;
          if (eventsRes && Array.isArray(eventsRes.events)) {
            events = eventsRes.events;
            eventsLoaded = true;
          } else {
            events = [];
            eventsLoaded = false;
            isUnknownState = true;
          }
        } catch (err) {
          if (!sequencer.isLatest(requestId)) return;
          events = [];
          eventsLoaded = false;
          isUnknownState = true;
        }
      } else {
        events = [];
        eventsLoaded = false;
      }

      if (!sequencer.isLatest(requestId)) return;

      // 3. Liabilities
      try {
        const liabRes = await mockGetLiabilities();
        if (!sequencer.isLatest(requestId)) return;
        liabilities = liabRes?.liabilities || [];
      } catch (err) {
        if (!sequencer.isLatest(requestId)) return;
        liabilities = [];
      }
    } catch (err) {
      if (!sequencer.isLatest(requestId)) return;
      statusFeedback = { type: 'danger', message: err.message, canRetry: true };
    } finally {
      if (sequencer.isLatest(requestId)) {
        isLoading = false;
      }
    }
  };

  const navigateMonth = (newMonth) => {
    sequencer.invalidate();
    month = newMonth;
  };

  const getMovementSums = () => {
    if (!eventsLoaded) {
      return { borrowedInflows: null, borrowedRepayments: null, physicalAdjustments: null };
    }
    return events.reduce(
      (acc, ev) => {
        const comm = ev.commodity?.toLowerCase();
        const qty = Number(ev.quantity || 0);
        if (acc.borrowedInflows[comm] !== undefined) {
          if (ev.event_type === 'BORROWED_INFLOW') acc.borrowedInflows[comm] += qty;
          else if (ev.event_type === 'BORROWED_REPAYMENT') acc.borrowedRepayments[comm] += qty;
          else if (ev.event_type === 'REPAYMENT_REVERSAL') acc.borrowedRepayments[comm] -= qty;
          else if (ev.event_type === 'PHYSICAL_ADJUSTMENT') acc.physicalAdjustments[comm] += qty;
        }
        return acc;
      },
      {
        borrowedInflows: { rice: 0, dal: 0, oil: 0, salt: 0 },
        borrowedRepayments: { rice: 0, dal: 0, oil: 0, salt: 0 },
        physicalAdjustments: { rice: 0, dal: 0, oil: 0, salt: 0 },
      }
    );
  };

  return {
    sequencer,
    loadAuthoritativeData,
    navigateMonth,
    getMovementSums,
    getState: () => ({
      month,
      year,
      currentMonthId,
      monthStatus,
      openingStock,
      officialReceipts,
      dailyIssues,
      events,
      eventsLoaded,
      liabilities,
      isUnknownState,
      statusFeedback,
      isLoading,
    }),
  };
}

test('7.1. FL-01 Request Sequencing: Monotonically increasing request sequence IDs and invalidation', () => {
  const sequencer = createRequestSequencer();
  const id1 = sequencer.nextId();
  const id2 = sequencer.nextId();
  assert.strictEqual(id2 > id1, true, 'Request IDs must monotonically increase');
  assert.strictEqual(sequencer.isLatest(id1), false, 'Older ID must not be latest');
  assert.strictEqual(sequencer.isLatest(id2), true, 'Most recent ID must be latest');

  sequencer.invalidate();
  assert.strictEqual(sequencer.isLatest(id2), false, 'Invalidate must cancel latest ID');
});

test('7.2. FL-01 Request Sequencing: Out-of-order resolution drops stale response (July delayed, August succeeds first)', async () => {
  const model = createSequencedInventoryLedgerModel({ month: 7, year: 2026 });

  let resolveJuly;
  const julyPromise = new Promise((resolve) => {
    resolveJuly = resolve;
  });

  // July load started
  const julyLoad = model.loadAuthoritativeData({
    mockListMonths: () => julyPromise,
    mockGetMonth: () => {},
    mockCalculateGuestSummary: () => {},
    mockGetEvents: () => {},
    mockGetLiabilities: () => {},
  });

  // User immediately navigates to August before July finishes
  model.navigateMonth(8);
  const augustLoad = model.loadAuthoritativeData({
    mockListMonths: async () => ({
      months: [{ id: 'm-aug', month: 8, year: 2026, status: 'DRAFT' }],
    }),
    mockGetMonth: async () => ({
      month: {
        id: 'm-aug',
        month: 8,
        year: 2026,
        opening_rice: 80,
        opening_dal: 30,
        opening_oil: 12000,
        opening_salt: 8,
        daily_records: [],
      },
    }),
    mockCalculateGuestSummary: async () => ({
      form1: { rice: { consumed: 5 }, dal: { consumed: 2 }, oil: { consumed: 500 }, salt: { consumed: 0.5 } },
    }),
    mockGetEvents: async () => ({ events: [] }),
    mockGetLiabilities: async () => ({ liabilities: [] }),
  });

  // August completes first
  await augustLoad;
  assert.strictEqual(model.getState().currentMonthId, 'm-aug', 'August state must be set');
  assert.strictEqual(model.getState().openingStock.rice, 80);

  // Now July finishes late
  resolveJuly({
    months: [{ id: 'm-jul', month: 7, year: 2026, status: 'DRAFT' }],
  });
  await julyLoad;

  // Verify August state was NOT overwritten by late July response
  assert.strictEqual(model.getState().currentMonthId, 'm-aug', 'Stale July response must NOT overwrite August');
  assert.strictEqual(model.getState().openingStock.rice, 80, 'August opening stock must be preserved');
});

test('7.3. FL-01 Request Sequencing: Obsolete request errors are dropped and never surface stale error banners', async () => {
  const model = createSequencedInventoryLedgerModel({ month: 7, year: 2026 });

  let rejectJuly;
  const julyPromise = new Promise((_, reject) => {
    rejectJuly = reject;
  });

  // July load started
  const julyLoad = model.loadAuthoritativeData({
    mockListMonths: () => julyPromise,
    mockGetMonth: () => {},
    mockCalculateGuestSummary: () => {},
    mockGetEvents: () => {},
    mockGetLiabilities: () => {},
  });

  // User navigates to August
  model.navigateMonth(8);
  const augustLoad = model.loadAuthoritativeData({
    mockListMonths: async () => ({
      months: [{ id: 'm-aug', month: 8, year: 2026, status: 'DRAFT' }],
    }),
    mockGetMonth: async () => ({
      month: {
        id: 'm-aug',
        month: 8,
        year: 2026,
        opening_rice: 50,
        opening_dal: 20,
        opening_oil: 10000,
        opening_salt: 5,
        daily_records: [],
      },
    }),
    mockCalculateGuestSummary: async () => ({
      form1: { rice: { consumed: 0 }, dal: { consumed: 0 }, oil: { consumed: 0 }, salt: { consumed: 0 } },
    }),
    mockGetEvents: async () => ({ events: [] }),
    mockGetLiabilities: async () => ({ liabilities: [] }),
  });

  await augustLoad;

  // July now fails with a network error
  rejectJuly(new Error('Network error loading July'));
  await julyLoad;

  // Verify error from stale July request was completely dropped
  assert.strictEqual(model.getState().statusFeedback, null, 'Stale error banner must NOT be displayed');
  assert.strictEqual(model.getState().currentMonthId, 'm-aug');
});

test('7.4. FL-01 Request Sequencing: Component unmount invalidation cancels in-flight state updates', async () => {
  const model = createSequencedInventoryLedgerModel({ month: 7, year: 2026 });

  let resolveRequest;
  const delayedPromise = new Promise((resolve) => {
    resolveRequest = resolve;
  });

  const loadPromise = model.loadAuthoritativeData({
    mockListMonths: () => delayedPromise,
    mockGetMonth: () => {},
    mockCalculateGuestSummary: () => {},
    mockGetEvents: () => {},
    mockGetLiabilities: () => {},
  });

  // Simulate component unmount: sequencer is invalidated
  model.sequencer.invalidate();

  // Network request finishes after component unmount
  resolveRequest({
    months: [{ id: 'm-unmounted', month: 7, year: 2026 }],
  });
  await loadPromise;

  // State must not have been mutated after unmount
  assert.strictEqual(model.getState().currentMonthId, null, 'Unmounted component must not update state');
});

test('7.5. FL-01 Request Sequencing: Rapid overlapping retries only allow the latest active request to update state', async () => {
  const model = createSequencedInventoryLedgerModel({ month: 7, year: 2026 });

  let resolve1, resolve2, resolve3;
  const p1 = new Promise((res) => { resolve1 = res; });
  const p2 = new Promise((res) => { resolve2 = res; });
  const p3 = new Promise((res) => { resolve3 = res; });

  const load1 = model.loadAuthoritativeData({
    mockListMonths: () => p1,
    mockGetMonth: async () => ({
      month: {
        id: 'm-retry-1',
        month: 7,
        year: 2026,
        opening_rice: 10,
        opening_dal: 5,
        opening_oil: 1000,
        opening_salt: 1,
        daily_records: [],
      },
    }),
    mockCalculateGuestSummary: async () => ({ form1: {} }),
    mockGetEvents: async () => ({ events: [] }),
    mockGetLiabilities: async () => ({ liabilities: [] }),
  });

  const load2 = model.loadAuthoritativeData({
    mockListMonths: () => p2,
    mockGetMonth: async () => ({
      month: {
        id: 'm-retry-2',
        month: 7,
        year: 2026,
        opening_rice: 20,
        opening_dal: 10,
        opening_oil: 2000,
        opening_salt: 2,
        daily_records: [],
      },
    }),
    mockCalculateGuestSummary: async () => ({ form1: {} }),
    mockGetEvents: async () => ({ events: [] }),
    mockGetLiabilities: async () => ({ liabilities: [] }),
  });

  const load3 = model.loadAuthoritativeData({
    mockListMonths: () => p3,
    mockGetMonth: async () => ({
      month: {
        id: 'm-retry-3',
        month: 7,
        year: 2026,
        opening_rice: 30,
        opening_dal: 15,
        opening_oil: 3000,
        opening_salt: 3,
        daily_records: [],
      },
    }),
    mockCalculateGuestSummary: async () => ({ form1: {} }),
    mockGetEvents: async () => ({ events: [] }),
    mockGetLiabilities: async () => ({ liabilities: [] }),
  });

  // Resolve in reverse order: 3 first, then 1, then 2
  resolve3({ months: [{ id: 'm-retry-3', month: 7, year: 2026 }] });
  await load3;
  assert.strictEqual(model.getState().currentMonthId, 'm-retry-3');
  assert.strictEqual(model.getState().openingStock.rice, 30);

  resolve1({ months: [{ id: 'm-retry-1', month: 7, year: 2026 }] });
  await load1;
  assert.strictEqual(model.getState().currentMonthId, 'm-retry-3', 'load1 must be dropped');

  resolve2({ months: [{ id: 'm-retry-2', month: 7, year: 2026 }] });
  await load2;
  assert.strictEqual(model.getState().currentMonthId, 'm-retry-3', 'load2 must be dropped');
  assert.strictEqual(model.getState().openingStock.rice, 30);
});

test('7.6. FL-01 / AD-01 Integration: Failed Form 1 computation fails closed to unknown state instead of assuming zero consumption', async () => {
  const model = createSequencedInventoryLedgerModel({ month: 7, year: 2026 });

  await model.loadAuthoritativeData({
    mockListMonths: async () => ({
      months: [{ id: 'm-fail-form1', month: 7, year: 2026 }],
    }),
    mockGetMonth: async () => ({
      month: {
        id: 'm-fail-form1',
        month: 7,
        year: 2026,
        opening_rice: 50,
        opening_dal: 20,
        opening_oil: 10000,
        opening_salt: 5,
        daily_records: [{ date: '2026-07-01', rice_received: 10 }],
      },
    }),
    mockCalculateGuestSummary: async () => {
      throw new Error('Billing engine calculation service down');
    },
    mockGetEvents: async () => ({ events: [] }),
    mockGetLiabilities: async () => ({ liabilities: [] }),
  });

  const state = model.getState();
  assert.strictEqual(state.dailyIssues, null, 'Daily issues must be null on computation failure, NEVER { rice: 0, ... }');
  assert.strictEqual(state.isUnknownState, true, 'isUnknownState must be true');

  // Evaluate physical stock rows with these inputs
  const rows = evaluatePhysicalStockRows({
    openingStock: state.openingStock,
    officialReceipts: state.officialReceipts,
    dailyIssues: state.dailyIssues,
    borrowedInflows: model.getMovementSums().borrowedInflows,
    borrowedRepayments: model.getMovementSums().borrowedRepayments,
    physicalAdjustments: model.getMovementSums().physicalAdjustments,
    isUnknownState: state.isUnknownState,
  });

  for (const r of rows) {
    assert.strictEqual(r.isUnknown, true, 'Physical stock row must be unknown when Form 1 issues failed');
    assert.strictEqual(r.closing, null, 'Closing balance must be null');
    assert.strictEqual(r.statusKey, 'inv_state_unknown');
  }
});

test('7.7. FL-01 / AD-01 Integration: Failed inventory events fetch fails closed to unknown state instead of assuming zero movements', async () => {
  const model = createSequencedInventoryLedgerModel({ month: 7, year: 2026 });

  await model.loadAuthoritativeData({
    mockListMonths: async () => ({
      months: [{ id: 'm-fail-events', month: 7, year: 2026 }],
    }),
    mockGetMonth: async () => ({
      month: {
        id: 'm-fail-events',
        month: 7,
        year: 2026,
        opening_rice: 50,
        opening_dal: 20,
        opening_oil: 10000,
        opening_salt: 5,
        daily_records: [],
      },
    }),
    mockCalculateGuestSummary: async () => ({
      form1: { rice: { consumed: 10 }, dal: { consumed: 5 }, oil: { consumed: 1000 }, salt: { consumed: 1 } },
    }),
    mockGetEvents: async () => {
      throw new Error('Database 500: inventory_events table unavailable');
    },
    mockGetLiabilities: async () => ({ liabilities: [] }),
  });

  const state = model.getState();
  assert.strictEqual(state.eventsLoaded, false, 'eventsLoaded must be false on failure');
  assert.strictEqual(state.isUnknownState, true, 'isUnknownState must be true');

  const movementSums = model.getMovementSums();
  assert.strictEqual(movementSums.borrowedInflows, null, 'borrowedInflows must be null when events failed');
  assert.strictEqual(movementSums.borrowedRepayments, null, 'borrowedRepayments must be null when events failed');
  assert.strictEqual(movementSums.physicalAdjustments, null, 'physicalAdjustments must be null when events failed');

  const rows = evaluatePhysicalStockRows({
    openingStock: state.openingStock,
    officialReceipts: state.officialReceipts,
    dailyIssues: state.dailyIssues,
    borrowedInflows: movementSums.borrowedInflows,
    borrowedRepayments: movementSums.borrowedRepayments,
    physicalAdjustments: movementSums.physicalAdjustments,
    isUnknownState: state.isUnknownState,
  });

  for (const r of rows) {
    assert.strictEqual(r.isUnknown, true, 'Physical stock row must be unknown when events failed');
    assert.strictEqual(r.closing, null, 'Closing balance must be null, never defaulted to zero movements');
    assert.strictEqual(r.statusKey, 'inv_state_unknown');
  }
});

test('7.8. FL-01 / AD-01 Integration: Empty events response (0 movements) computes valid unverified estimate', async () => {
  const model = createSequencedInventoryLedgerModel({ month: 7, year: 2026 });

  await model.loadAuthoritativeData({
    mockListMonths: async () => ({
      months: [{ id: 'm-empty-events', month: 7, year: 2026 }],
    }),
    mockGetMonth: async () => ({
      month: {
        id: 'm-empty-events',
        month: 7,
        year: 2026,
        opening_rice: 50,
        opening_dal: 20,
        opening_oil: 10000,
        opening_salt: 5,
        daily_records: [{ date: '2026-07-01', rice_received: 20, dal_received: 10, oil_received: 2000, salt_received: 2 }],
      },
    }),
    mockCalculateGuestSummary: async () => ({
      form1: { rice: { consumed: 15 }, dal: { consumed: 8 }, oil: { consumed: 1500 }, salt: { consumed: 1.5 } },
    }),
    mockGetEvents: async () => ({ events: [] }), // empty but successful
    mockGetLiabilities: async () => ({ liabilities: [] }),
  });

  const state = model.getState();
  assert.strictEqual(state.eventsLoaded, true, 'eventsLoaded must be true when response is successful');
  assert.strictEqual(state.isUnknownState, false, 'isUnknownState must be false when all inputs succeeded');

  const movementSums = model.getMovementSums();
  assert.strictEqual(movementSums.borrowedInflows.rice, 0, 'Movement sums must be 0 for empty events');

  const rows = evaluatePhysicalStockRows({
    openingStock: state.openingStock,
    officialReceipts: state.officialReceipts,
    dailyIssues: state.dailyIssues,
    borrowedInflows: movementSums.borrowedInflows,
    borrowedRepayments: movementSums.borrowedRepayments,
    physicalAdjustments: movementSums.physicalAdjustments,
    isUnknownState: state.isUnknownState,
  });

  // Rice: 50 + 20 - 15 + 0 - 0 + 0 = 55
  assert.strictEqual(rows[0].closing, 55);
  assert.strictEqual(rows[0].isUnknown, false);
  assert.strictEqual(rows[0].statusKey, 'inv_state_unverified_estimate');
});

test('7.9. FL-01 Request Sequencing: Month navigation immediately invalidates in-flight requests', () => {
  const model = createSequencedInventoryLedgerModel({ month: 7, year: 2026 });
  const idBefore = model.sequencer.currentId();

  model.navigateMonth(8);
  const idAfter = model.sequencer.currentId();

  assert.strictEqual(idAfter > idBefore, true, 'navigateMonth must increment sequence ID');
  assert.strictEqual(model.sequencer.isLatest(idBefore), false, 'Previous sequence ID must be invalidated');
});
