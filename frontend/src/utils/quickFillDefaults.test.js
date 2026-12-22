import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createEmptyQuickFillCounts,
  loadQuickFillDefaults,
  saveQuickFillDefaults,
  clearQuickFillDefaults,
  toNumericQuickFillCounts,
} from './quickFillDefaults.js';
import { en } from '../locales/en.js';
import { bn } from '../locales/bn.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

test('QuickFill defaults start completely blank for fresh users and guests', () => {
  const storage = createMemoryStorage();
  const empty = createEmptyQuickFillCounts();
  assert.deepEqual(empty, {
    pregnant_mothers: '',
    lactating_mothers: '',
    boys_6m_3y: '',
    girls_6m_3y: '',
    boys_3y_6y: '',
    girls_3y_6y: '',
  });

  const freshUser = loadQuickFillDefaults({ id: 10 }, storage);
  assert.equal(freshUser.hasSaved, false);
  assert.deepEqual(freshUser.counts, empty);

  const guest = loadQuickFillDefaults(null, storage);
  assert.equal(guest.hasSaved, false);
  assert.deepEqual(guest.counts, empty);
});

test('QuickFill defaults save, reload, edit, clear, and isolate strictly per user', () => {
  const storage = createMemoryStorage();
  const userA = { id: 101 };
  const userB = { id: 202 };

  // Guests cannot save defaults
  assert.equal(saveQuickFillDefaults(null, { pregnant_mothers: 3 }, storage), false);

  // User A saves defaults
  assert.equal(
    saveQuickFillDefaults(userA, {
      pregnant_mothers: 2,
      lactating_mothers: 3,
      boys_6m_3y: 5,
      girls_6m_3y: 4,
      boys_3y_6y: 6,
      girls_3y_6y: 7,
    }, storage),
    true
  );

  // User A sees saved defaults; User B still sees blank
  const loadedA = loadQuickFillDefaults(userA, storage);
  assert.equal(loadedA.hasSaved, true);
  assert.equal(loadedA.counts.pregnant_mothers, 2);
  assert.equal(loadedA.counts.girls_3y_6y, 7);

  const loadedB = loadQuickFillDefaults(userB, storage);
  assert.equal(loadedB.hasSaved, false);
  assert.deepEqual(loadedB.counts, createEmptyQuickFillCounts());

  // Editing updates only User A
  saveQuickFillDefaults(userA, { ...loadedA.counts, pregnant_mothers: 4 }, storage);
  assert.equal(loadQuickFillDefaults(userA, storage).counts.pregnant_mothers, 4);

  // Clearing removes only User A
  clearQuickFillDefaults(userA, storage);
  assert.equal(loadQuickFillDefaults(userA, storage).hasSaved, false);
  assert.deepEqual(loadQuickFillDefaults(userA, storage).counts, createEmptyQuickFillCounts());

  // Blank fields convert to 0 only on apply
  assert.deepEqual(toNumericQuickFillCounts({ pregnant_mothers: '', lactating_mothers: 3 }), {
    pregnant_mothers: 0,
    lactating_mothers: 3,
    boys_6m_3y: 0,
    girls_6m_3y: 0,
    boys_3y_6y: 0,
    girls_3y_6y: 0,
  });
});

test('QuickFillBar contains no hardcoded sample attendance numbers', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../components/billing/QuickFillBar.jsx'), 'utf8');
  assert.doesNotMatch(src, /boys_6m_3y:\s*7/);
  assert.doesNotMatch(src, /girls_6m_3y:\s*4/);
  assert.doesNotMatch(src, /pregnant_mothers:\s*2/);
});

test('Attendance headings use standardized Boys/Girls labels in both EN and BN and DailyEntryTable has no broken keys', () => {
  assert.equal(en.hc_children_normal, 'Children 6 months–3 years — Boys');
  assert.equal(en.hc_children_severe, 'Children 6 months–3 years — Girls');
  assert.equal(en.hc_children_3to6_normal, 'Children 3 years–6 years — Boys');
  assert.equal(en.hc_children_3to6_severe, 'Children 3 years–6 years — Girls');

  assert.equal(bn.hc_children_normal, 'শিশু ৬ মাস–৩ বছর — ছেলে');
  assert.equal(bn.hc_children_severe, 'শিশু ৬ মাস–৩ বছর — মেয়ে');
  assert.equal(bn.hc_children_3to6_normal, 'শিশু ৩ বছর–৬ বছর — ছেলে');
  assert.equal(bn.hc_children_3to6_severe, 'শিশু ৩ বছর–৬ বছর — মেয়ে');

  // Verify bilingual parity for new auth/OTP and Quick Fill keys
  const newKeys = [
    'quick_fill_save_default',
    'quick_fill_clear_defaults',
    'auth_otp_enter_or_resend',
    'auth_unverified_login_prompt',
    'auth_unverified_register_prompt',
    'auth_btn_go_to_verify',
  ];
  for (const k of newKeys) {
    assert.ok(typeof en[k] === 'string' && en[k].length > 0, `Missing en.${k}`);
    assert.ok(typeof bn[k] === 'string' && bn[k].length > 0, `Missing bn.${k}`);
  }

  const dailySrc = fs.readFileSync(path.resolve(__dirname, '../components/billing/DailyEntryTable.jsx'), 'utf8');
  assert.doesNotMatch(dailySrc, /hc_boys_6m3y|hc_girls_6m3y|hc_boys_3y6y|hc_girls_3y6y/);
});
