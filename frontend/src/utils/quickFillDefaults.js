/**
 * quickFillDefaults.js
 *
 * Per-user Attendance Quick Fill default helpers.
 * - Always starts completely blank when no user-saved defaults exist.
 * - Scopes saved preferences strictly by authenticated user ID.
 * - Guests never persist or share defaults.
 * - Never writes or saves actual daily attendance records.
 */

export const QUICK_FILL_FIELDS = Object.freeze([
  'pregnant_mothers',
  'lactating_mothers',
  'boys_6m_3y',
  'girls_6m_3y',
  'boys_3y_6y',
  'girls_3y_6y',
]);

export function createEmptyQuickFillCounts() {
  return {
    pregnant_mothers: '',
    lactating_mothers: '',
    boys_6m_3y: '',
    girls_6m_3y: '',
    boys_3y_6y: '',
    girls_3y_6y: '',
  };
}

export function getQuickFillStorageKey(user) {
  const rawId = user && (user.id ?? user.user_id);
  if (rawId === undefined || rawId === null || String(rawId).trim() === '') {
    return null;
  }
  return `mbs_quick_fill_defaults_u_${String(rawId).trim()}`;
}

function getDefaultStorage() {
  if (typeof localStorage !== 'undefined') {
    return localStorage;
  }
  return null;
}

function normalizeStoredFieldValue(raw) {
  if (raw === undefined || raw === null || raw === '') {
    return '';
  }
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 0) {
    return '';
  }
  return num;
}

export function loadQuickFillDefaults(user, storage = getDefaultStorage()) {
  const empty = createEmptyQuickFillCounts();
  const key = getQuickFillStorageKey(user);
  if (!key || !storage) {
    return { counts: empty, hasSaved: false };
  }

  try {
    const raw = storage.getItem(key);
    if (!raw) {
      return { counts: empty, hasSaved: false };
    }
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { counts: empty, hasSaved: false };
    }
    const counts = createEmptyQuickFillCounts();
    let hasAnyValue = false;
    for (const field of QUICK_FILL_FIELDS) {
      const normalized = normalizeStoredFieldValue(parsed[field]);
      counts[field] = normalized;
      if (normalized !== '') {
        hasAnyValue = true;
      }
    }
    return { counts, hasSaved: hasAnyValue };
  } catch {
    return { counts: empty, hasSaved: false };
  }
}

export function saveQuickFillDefaults(user, counts, storage = getDefaultStorage()) {
  const key = getQuickFillStorageKey(user);
  if (!key || !storage || !counts || typeof counts !== 'object') {
    return false;
  }

  const sanitized = createEmptyQuickFillCounts();
  let hasAnyValue = false;
  for (const field of QUICK_FILL_FIELDS) {
    const raw = counts[field];
    if (raw === undefined || raw === null || raw === '') {
      sanitized[field] = '';
    } else {
      const num = Number(raw);
      if (!Number.isInteger(num) || num < 0) {
        return false;
      }
      sanitized[field] = num;
      hasAnyValue = true;
    }
  }

  if (!hasAnyValue) {
    return false;
  }

  try {
    storage.setItem(key, JSON.stringify(sanitized));
    return true;
  } catch {
    return false;
  }
}

export function clearQuickFillDefaults(user, storage = getDefaultStorage()) {
  const key = getQuickFillStorageKey(user);
  if (!key || !storage) {
    return false;
  }
  try {
    storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

export function toNumericQuickFillCounts(counts) {
  const result = {};
  for (const field of QUICK_FILL_FIELDS) {
    const raw = counts && counts[field];
    if (raw === undefined || raw === null || raw === '') {
      result[field] = 0;
    } else {
      const num = Number(raw);
      result[field] = Number.isInteger(num) && num >= 0 ? num : 0;
    }
  }
  return result;
}
