import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ratesConfigApi } from '../../api/ratesConfig.api.js';
import { resolveCalculationSummary } from '../billing/billingCalculation.js';
import { en as enLocale } from '../../locales/en.js';
import { bn as bnLocale } from '../../locales/bn.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC_ROOT = path.resolve(__dirname, '../..');

test('ratesConfigApi calls /api/rates-config with GET and PUT', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];

  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, options });
    return {
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      json: async () => ({
        status: 'ok',
        config: { version: 2, form1: { rice_mother: 0.12 }, form2: [] },
        history: [],
      }),
    };
  };

  try {
    const fetched = await ratesConfigApi.getRatesConfig();
    assert.equal(fetched.status, 'ok');
    assert.equal(calls[0].url, '/api/rates-config');
    assert.equal(calls[0].options.method, undefined);

    const saved = await ratesConfigApi.saveRatesConfig({
      expected_version: 1,
      form1: { rice_mother: 0.12 },
      form2: [],
    });
    assert.equal(saved.config.version, 2);
    assert.equal(calls[1].url, '/api/rates-config');
    assert.equal(calls[1].options.method, 'PUT');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Routine billing UI removes CURRENT/PREVIOUS rate selector while App and Header wire Rates & Weights tab', () => {
  const monthConfigSource = fs.readFileSync(
    path.join(SRC_ROOT, 'components/billing/MonthConfigBar.jsx'),
    'utf8'
  );
  assert.doesNotMatch(monthConfigSource, /config-rate-status/);
  assert.doesNotMatch(monthConfigSource, /<select[^>]*rateStatus/i);

  const headerSource = fs.readFileSync(
    path.join(SRC_ROOT, 'components/layout/Header.jsx'),
    'utf8'
  );
  assert.match(headerSource, /onViewChange\('rates'\)/);
  assert.match(headerSource, /nav_rates/);

  const appSource = fs.readFileSync(
    path.join(SRC_ROOT, 'App.jsx'),
    'utf8'
  );
  assert.match(appSource, /currentView === 'rates'/);
  assert.match(appSource, /RatesWeightsView/);
});

test('English and Bengali locales maintain key parity for all Rates & Weights keys', () => {
  const requiredKeys = [
    'nav_rates',
    'config_rate_active_badge',
    'rates_title',
    'rates_subtitle',
    'rates_guest_notice',
    'rates_version_label',
    'rates_form1_rice_mother',
    'rates_form1_rice_child',
    'rates_form1_dal',
    'rates_form1_oil',
    'rates_form1_salt',
    'rates_save_btn',
    'rates_stale_conflict',
    'rates_history_heading',
  ];

  for (const key of requiredKeys) {
    assert.ok(key in enLocale, `Missing English locale key: ${key}`);
    assert.ok(key in bnLocale, `Missing Bengali locale key: ${key}`);
    assert.ok(String(enLocale[key]).trim().length > 0);
    assert.ok(String(bnLocale[key]).trim().length > 0);
  }

  const enKeys = Object.keys(enLocale).sort();
  const bnKeys = Object.keys(bnLocale).sort();
  assert.deepEqual(enKeys, bnKeys);
});

test('BillingWorkspace calculation routing preserves immutable summaries for SUBMITTED and LOCKED months', async () => {
  const sampleRecords = [{ date: '2026-07-01', status: 'WORKING', pregnant_mothers: 10 }];
  const sampleStock = { rice: 50, dal: 20, oil: 1000, salt: 5 };
  let activeRateTotal = 1000;

  const calls = [];
  const mockBillingApi = {
    async calculateMonthSummary(monthId) {
      calls.push({ fn: 'calculateMonthSummary', monthId });
      return {
        status: 'ok',
        snapshotBacked: true,
        form1: { rice_consumed: 1.1 },
        form2: { total: 500 },
      };
    },
    async calculateGuestSummary(payload) {
      calls.push({ fn: 'calculateGuestSummary', payload });
      return {
        status: 'ok',
        snapshotBacked: false,
        form1: { rice_consumed: 2.5 },
        form2: { total: activeRateTotal },
      };
    },
  };

  // 1. SUBMITTED month uses calculateMonthSummary and never calculateGuestSummary
  const submittedRes = await resolveCalculationSummary({
    billingApi: mockBillingApi,
    month: 7,
    year: 2026,
    currentMonthId: 42,
    monthStatus: 'SUBMITTED',
    rateStatus: 'CURRENT',
    openingStock: sampleStock,
    dailyRecords: sampleRecords,
  });
  assert.equal(submittedRes.form2.total, 500);
  assert.deepEqual(calls.at(-1), { fn: 'calculateMonthSummary', monthId: 42 });

  // 2. LOCKED month uses calculateMonthSummary and never calculateGuestSummary
  const lockedRes = await resolveCalculationSummary({
    billingApi: mockBillingApi,
    month: 6,
    year: 2026,
    currentMonthId: 43,
    monthStatus: 'LOCKED',
    rateStatus: 'CURRENT',
    openingStock: sampleStock,
    dailyRecords: sampleRecords,
  });
  assert.equal(lockedRes.form2.total, 500);
  assert.deepEqual(calls.at(-1), { fn: 'calculateMonthSummary', monthId: 43 });

  // 3. Saved DRAFT month uses calculateGuestSummary for live editable calculations
  const draftRes = await resolveCalculationSummary({
    billingApi: mockBillingApi,
    month: 8,
    year: 2026,
    currentMonthId: 44,
    monthStatus: 'DRAFT',
    rateStatus: 'CURRENT',
    openingStock: sampleStock,
    dailyRecords: sampleRecords,
  });
  assert.equal(draftRes.form2.total, 1000);
  assert.equal(calls.at(-1).fn, 'calculateGuestSummary');

  // 4. Unsaved guest calculation uses calculateGuestSummary
  const guestRes = await resolveCalculationSummary({
    billingApi: mockBillingApi,
    month: 8,
    year: 2026,
    currentMonthId: null,
    monthStatus: 'DRAFT',
    rateStatus: 'CURRENT',
    openingStock: sampleStock,
    dailyRecords: sampleRecords,
  });
  assert.equal(guestRes.form2.total, 1000);
  assert.equal(calls.at(-1).fn, 'calculateGuestSummary');

  // 5. Changing active rates updates DRAFT/guest results but leaves reopened SUBMITTED/LOCKED results untouched
  activeRateTotal = 2500;
  const updatedDraftRes = await resolveCalculationSummary({
    billingApi: mockBillingApi,
    month: 8,
    year: 2026,
    currentMonthId: 44,
    monthStatus: 'DRAFT',
    rateStatus: 'CURRENT',
    openingStock: sampleStock,
    dailyRecords: sampleRecords,
  });
  assert.equal(updatedDraftRes.form2.total, 2500);

  const reopenedLockedRes = await resolveCalculationSummary({
    billingApi: mockBillingApi,
    month: 6,
    year: 2026,
    currentMonthId: 43,
    monthStatus: 'LOCKED',
    rateStatus: 'CURRENT',
    openingStock: sampleStock,
    dailyRecords: sampleRecords,
  });
  assert.equal(reopenedLockedRes.form2.total, 500);

  // Verify BillingWorkspace.jsx wires resolveCalculationSummary with currentMonthId & monthStatus
  const workspaceSource = fs.readFileSync(
    path.join(SRC_ROOT, 'components/billing/BillingWorkspace.jsx'),
    'utf8'
  );
  assert.match(workspaceSource, /resolveCalculationSummary/);
  assert.match(workspaceSource, /\[month, year, currentMonthId, monthStatus\]/);
});
