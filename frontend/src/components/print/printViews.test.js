import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import ReactDOMServer from 'react-dom/server';
import esbuild from 'esbuild';
import * as printCalculations from '../../utils/printCalculations.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function loadComponent(filePath) {
  const code = fs.readFileSync(filePath, 'utf8');
  const compiled = esbuild.transformSync(code, {
    loader: 'jsx',
    format: 'cjs',
    jsx: 'transform',
  }).code;

  const mockLocale = {
    t: (key) => key,
    getMonthName: (m) => `Month-${m}`,
    getDayShortName: (d) => `Day-${d}`,
    formatDigits: (n) => String(n),
    formatCurrency: (c) => `₹${Number(c).toFixed(2)}`,
    formatQty: (q, dec = 3) => Number(q).toFixed(dec),
    formatHeadcount: (h) => String(h),
  };

  const mockRequire = (id) => {
    if (id === 'react') return React;
    if (id === '../../context/LocaleContext') {
      return { useLocale: () => mockLocale };
    }
    if (id === '../../utils/printCalculations') {
      return printCalculations;
    }
    throw new Error(`Unexpected import in test: ${id}`);
  };

  const moduleObj = { exports: {} };
  const fn = new Function('require', 'module', 'exports', compiled);
  fn(mockRequire, moduleObj, moduleObj.exports);
  return moduleObj.exports;
}

const { Form1PrintView } = loadComponent(path.join(__dirname, 'Form1PrintView.jsx'));
const { Form2PrintView } = loadComponent(path.join(__dirname, 'Form2PrintView.jsx'));

// ============================================================================
// FORM 1 REGRESSION TESTS (Defect A)
// ============================================================================

test('Form1PrintView - 1. Footer cell count strictly matches effective 14-column table count', () => {
  const dailyRecords = [
    { date: '2026-07-01', status: 'WORKING', pregnant_mothers: 2, lactating_mothers: 1, boys_6m_3y: 5, girls_6m_3y: 5, boys_3y_6y: 3, girls_3y_6y: 2 },
    { date: '2026-07-02', status: 'WORKING', pregnant_mothers: 2, lactating_mothers: 1, boys_6m_3y: 5, girls_6m_3y: 5, boys_3y_6y: 3, girls_3y_6y: 2 },
  ];

  const form1Daily = [
    { date: '2026-07-01', riceOpening: 100, riceReceived: 0, riceUsed: 1.5, riceBalance: 98.5, dalOpening: 30, dalReceived: 0, dalUsed: 0.6, dalBalance: 29.4, oilOpening: 2000, oilReceived: 0, oilUsed: 40, oilBalance: 1960 },
    { date: '2026-07-02', riceOpening: 98.5, riceReceived: 0, riceUsed: 1.5, riceBalance: 97.0, dalOpening: 29.4, dalReceived: 0, dalUsed: 0.6, dalBalance: 28.8, oilOpening: 1960, oilReceived: 0, oilUsed: 40, oilBalance: 1920 },
  ];

  const html = ReactDOMServer.renderToStaticMarkup(
    React.createElement(Form1PrintView, {
      month: 7,
      year: 2026,
      openingStock: { rice: 100, dal: 30, oil: 2000 },
      dailyRecords,
      form1Daily,
      form1Summary: {
        rice: { opening: 100, received: 0, used: 3.0, remaining: 97.0 },
        dal: { opening: 30, received: 0, used: 1.2, remaining: 28.8 },
        oil: { opening: 2000, received: 0, used: 80, remaining: 1920 },
      },
      profile: { centre_name: 'Test Centre', centre_no: '101' },
      status: 'DRAFT',
    })
  );

  // Extract the totals row from tfoot
  const tfootMatch = html.match(/<tfoot[^>]*>[\s\S]*?<\/tfoot>/);
  assert.ok(tfootMatch, 'Table must contain a tfoot section');

  const totalRowMatch = tfootMatch[0].match(/<tr class="f1-total-row"[^>]*>([\s\S]*?)<\/tr>/);
  assert.ok(totalRowMatch, 'tfoot must contain tr.f1-total-row');

  // Count <th> or <td> cells in the total row
  const cellMatches = totalRowMatch[1].match(/<th\b[^>]*>[\s\S]*?<\/th>/g) || [];
  assert.strictEqual(cellMatches.length, 14, 'Footer total row must contain exactly 14 cells matching the 14-column header');
});

test('Form1PrintView - 2. Opening-stock footer cells do not display monthly receipt totals', () => {
  const dailyRecords = [
    { date: '2026-07-01', status: 'WORKING', pregnant_mothers: 2, lactating_mothers: 0, boys_6m_3y: 7, girls_6m_3y: 3, boys_3y_6y: 5, girls_3y_6y: 3, rice_received: 50, dal_received: 25, oil_received: 1000 },
  ];

  const form1Daily = [
    { date: '2026-07-01', riceReceived: 50, riceUsed: 1.5, riceBalance: 148.5, dalReceived: 25, dalUsed: 0.6, dalBalance: 54.4, oilReceived: 1000, oilUsed: 40, oilBalance: 2960 },
  ];

  const html = ReactDOMServer.renderToStaticMarkup(
    React.createElement(Form1PrintView, {
      month: 7,
      year: 2026,
      openingStock: { rice: 100, dal: 30, oil: 2000 },
      dailyRecords,
      form1Daily,
      form1Summary: {
        rice: { used: 1.5, remaining: 148.5 },
        dal: { used: 0.6, remaining: 54.4 },
        oil: { used: 40, remaining: 2960 },
      },
      profile: {},
      status: 'DRAFT',
    })
  );

  const totalRowMatch = html.match(/<tr class="f1-total-row"[^>]*>([\s\S]*?)<\/tr>/);
  assert.ok(totalRowMatch);

  const totalRowHtml = totalRowMatch[1];
  const cells = totalRowHtml.match(/<th\b[^>]*>[\s\S]*?<\/th>/g) || [];

  // Index 5 = Rice Opening (Col 6), Index 8 = Dal Opening (Col 9), Index 11 = Oil Opening (Col 12)
  assert.ok(cells[5].includes('—'), 'Rice opening footer cell must be — and never show receipt sum');
  assert.ok(!cells[5].includes('50'), 'Rice opening footer cell must NOT contain receipt quantity');

  assert.ok(cells[8].includes('—'), 'Dal opening footer cell must be — and never show receipt sum');
  assert.ok(!cells[8].includes('25'), 'Dal opening footer cell must NOT contain receipt quantity');

  assert.ok(cells[11].includes('—'), 'Oil opening footer cell must be — and never show receipt sum');
  assert.ok(!cells[11].includes('1000'), 'Oil opening footer cell must NOT contain receipt quantity');
});

test('Form1PrintView - 3. Receipt totals remain correctly labelled in dedicated summary with proper Bengali units', () => {
  const dailyRecords = [
    { date: '2026-07-15', status: 'WORKING', pregnant_mothers: 2, lactating_mothers: 0, boys_6m_3y: 7, girls_6m_3y: 3, boys_3y_6y: 5, girls_3y_6y: 3, rice_received: 50, dal_received: 25, oil_received: 1000 },
  ];

  const form1Daily = [
    { date: '2026-07-15', riceReceived: 50, riceUsed: 1.5, riceBalance: 120, dalReceived: 25, dalUsed: 0.6, dalBalance: 45, oilReceived: 1000, oilUsed: 40, oilBalance: 2500 },
  ];

  const html = ReactDOMServer.renderToStaticMarkup(
    React.createElement(Form1PrintView, {
      month: 7,
      year: 2026,
      openingStock: { rice: 71.5, dal: 20.6, oil: 1540 },
      dailyRecords,
      form1Daily,
      profile: {},
      status: 'DRAFT',
    })
  );

  // Dedicated receipt summary section must be present with explicit label
  assert.ok(html.includes('f1-receipts-summary'), 'Must render dedicated f1-receipts-summary container');
  assert.ok(html.includes('মাসে মোট প্রাপ্তি (Total Receipts):'), 'Must have explicit Bengali/English receipt title');

  // Verify correct Bengali units appear in receipt summary
  assert.ok(html.includes('+50.000 কেজি'), 'Rice receipts must display +50.000 কেজি');
  assert.ok(html.includes('+25.000 কেজি'), 'Dal receipts must display +25.000 কেজি');
  assert.ok(html.includes('+1000 মিলি'), 'Mustard oil receipts must display +1000 মিলি');

  // Assert untranslated translation keys never leak into rendered HTML
  assert.strictEqual(html.includes('unit_kg'), false, 'Rendered Form 1 HTML must NEVER contain untranslated "unit_kg"');
  assert.strictEqual(html.includes('unit_ml'), false, 'Rendered Form 1 HTML must NEVER contain untranslated "unit_ml"');
});

test('Form1PrintView - 4. Daily stock calculations and closing balances remain unchanged', () => {
  const dailyRecords = [
    { date: '2026-07-01', status: 'WORKING', pregnant_mothers: 2, lactating_mothers: 0, boys_6m_3y: 7, girls_6m_3y: 4, boys_3y_6y: 5, girls_3y_6y: 2 },
  ];

  const form1Daily = [
    { date: '2026-07-01', riceUsed: 1.5, riceReceived: 0, riceBalance: 98.5, dalUsed: 0.6, dalReceived: 0, dalBalance: 29.4, oilUsed: 40, oilReceived: 0, oilBalance: 1960 },
  ];

  const html = ReactDOMServer.renderToStaticMarkup(
    React.createElement(Form1PrintView, {
      month: 7,
      year: 2026,
      openingStock: { rice: 100, dal: 30, oil: 2000 },
      dailyRecords,
      form1Daily,
      form1Summary: {
        rice: { remaining: 98.5 },
        dal: { remaining: 29.4 },
        oil: { remaining: 1960 },
      },
      profile: {},
      status: 'DRAFT',
    })
  );

  // Closing summary check
  assert.ok(html.includes('98.500'), 'Must render exact closing rice balance 98.500');
  assert.ok(html.includes('29.400'), 'Must render exact closing dal balance 29.400');
  assert.ok(html.includes('1960'), 'Must render exact closing oil balance 1960');
});

// ============================================================================
// FORM 2 REGRESSION TESTS (Defects B & C)
// ============================================================================

test('Form2PrintView - 5. Empty profile renders neutral placeholders without hardcoded fallbacks', () => {
  const html = ReactDOMServer.renderToStaticMarkup(
    React.createElement(Form2PrintView, {
      month: 7,
      year: 2026,
      dailyRecords: [],
      profile: {},
      status: 'DRAFT',
    })
  );

  // Forbidden hardcoded values
  const forbiddenPatterns = [
    'Balagarh',
    'Jirat',
    'Hooghly',
    'জিরোট',
    'হুগলী',
    'Miradanga',
  ];

  for (const forbidden of forbiddenPatterns) {
    assert.strictEqual(
      html.includes(forbidden),
      false,
      `Form 2 with empty profile must NOT contain "${forbidden}"`
    );
  }

  // Centre number must not default to 236
  assert.ok(!html.includes('আঃ কেন্দ্র নং- 236'), 'Centre number must not default to 236');
  assert.ok(!html.includes('আঃ কেন্দ্র নং- ২৩৬'), 'Centre number must not default to ২৩৬');
  assert.ok(html.includes('আঃ কেন্দ্র নং- ________'), 'Centre number must render neutral blank ________');

  // Header and CDPO blocks must render neutral underline placeholders
  assert.ok(html.includes('________________, ________________'), 'Subtitle must render neutral placeholders');
  assert.ok(html.includes('Child Development Project Officer,'), 'CDPO title must be preserved');
});

test('Form2PrintView - 6. Whitespace-only profile fields are treated as missing', () => {
  const whitespaceProfile = {
    project_name: '   ',
    district: '  \t  ',
    centre_no: '   ',
    gram_panchayat: ' \n ',
    worker_name: '   ',
  };

  const html = ReactDOMServer.renderToStaticMarkup(
    React.createElement(Form2PrintView, {
      month: 7,
      year: 2026,
      dailyRecords: [],
      profile: whitespaceProfile,
      status: 'DRAFT',
    })
  );

  assert.ok(!html.includes('Balagarh'));
  assert.ok(!html.includes('Jirat'));
  assert.ok(!html.includes('Hooghly'));
  assert.ok(!html.includes('জিরোট'));
  assert.ok(!html.includes('হুগলী'));

  assert.ok(html.includes('আঃ কেন্দ্র নং- ________'), 'Whitespace centre_no must render neutral blank');
  assert.ok(html.includes('গ্রাম পঞ্চায়েতঃ ________________'), 'Whitespace GP must render neutral blank');
  assert.ok(html.includes('অঙ্গনওয়াড়ী কর্মীঃ ________________'), 'Whitespace worker must render neutral blank');
});

test('Form2PrintView - 7. Populated profile preserves configured values and does not use placeholders', () => {
  const configuredProfile = {
    project_name: 'Purba Medinipur ICDS Project',
    district: 'Tamluk, Purba Medinipur',
    centre_no: '999',
    gram_panchayat: 'Sahid Matangini GP',
    worker_name: 'Aparna Sen',
  };

  const html = ReactDOMServer.renderToStaticMarkup(
    React.createElement(Form2PrintView, {
      month: 7,
      year: 2026,
      dailyRecords: [],
      profile: configuredProfile,
      status: 'DRAFT',
    })
  );

  // Verify configured values appear
  assert.ok(html.includes('Purba Medinipur ICDS Project, '), 'Configured project name must appear in header');
  assert.ok(html.includes('Tamluk, Purba Medinipur'), 'Configured district must appear');
  assert.ok(html.includes('999'), 'Configured centre_no must appear');
  assert.ok(html.includes('Sahid Matangini GP'), 'Configured GP must appear');
  assert.ok(html.includes('Aparna Sen'), 'Configured worker name must appear');

  // Verify placeholders were NOT used for populated fields
  assert.ok(!html.includes('আঃ কেন্দ্র নং- ________'), 'Populated centre_no must NOT use placeholder');
  assert.ok(!html.includes('গ্রাম পঞ্চায়েতঃ ________________'), 'Populated GP must NOT use placeholder');
});

test('Form2PrintView - 8. Unverified statutory designation is absent and descriptive title is present', () => {
  const html = ReactDOMServer.renderToStaticMarkup(
    React.createElement(Form2PrintView, {
      month: 7,
      year: 2026,
      dailyRecords: [],
      profile: {},
      status: 'DRAFT',
    })
  );

  // Unverified government designations must be completely absent
  assert.strictEqual(html.includes('West Bengal Form No. 1297'), false, 'Must not claim West Bengal Form No. 1297');
  assert.strictEqual(html.includes('1297'), false, 'Number 1297 must be absent');
  assert.strictEqual(html.includes('T.R. Form No. 27'), false, 'T.R. Form No. 27 must be absent');

  // Descriptive title must be present
  assert.ok(
    html.includes('মাসিক প্রাত্যহিক খরচের ভাউচার (ফরম ২)'),
    'Must include descriptive Bengali title'
  );
  assert.ok(
    html.includes('MONTHLY CONTINGENT VOUCHER (FORM 2)'),
    'Must include descriptive English subtitle'
  );

  // Administrative heading must be preserved
  assert.ok(
    html.includes('মাননীয় শিশু বিকাশ প্রকল্প আধিকারিক সমীপেষু'),
    'Must preserve CDPO submission heading'
  );
  assert.ok(
    html.includes('বিষয়-সব্জী, ডিম খরচ প্রাপ্তির আবেদন'),
    'Must preserve subject line'
  );
});
