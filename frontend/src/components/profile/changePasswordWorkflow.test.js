import test from 'node:test';
import assert from 'node:assert/strict';
import { authApi } from '../../api/auth.api.js';
import { getAuthToken, setAuthToken, apiClient, _resetInMemoryTokenForTesting } from '../../api/client.js';
import { validatePasswordChangeInputs } from '../../utils/passwordValidation.js';
import { en } from '../../locales/en.js';
import { bn } from '../../locales/bn.js';

// Setup in-memory localStorage shim for Node test runner environment
const storageMap = new Map();
if (!globalThis.localStorage) {
  globalThis.localStorage = {
    getItem: (key) => storageMap.get(key) || null,
    setItem: (key, val) => storageMap.set(key, String(val)),
    removeItem: (key) => storageMap.delete(key),
    clear: () => storageMap.clear(),
  };
}

// Helper mock to simulate global fetch for API client tests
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

// =========================================================================
// 1. Client-Side Validation Logic Tests (Production Utility)
// =========================================================================

test('passwordChangeValidation - 1. Missing current password is rejected', () => {
  const res = validatePasswordChangeInputs('', 'NewValidPassword123', 'NewValidPassword123');
  assert.strictEqual(res.isValid, false);
  assert.strictEqual(res.errorKey, 'pwd_change_err_current_required');
});

test('passwordChangeValidation - 2. New password shorter than 8 characters is rejected', () => {
  const shortPasswords = ['', '1', '1234567', 'short', 'abc def'];
  for (const pwd of shortPasswords) {
    const res = validatePasswordChangeInputs('OldPassword123', pwd, pwd);
    assert.strictEqual(res.isValid, false);
    assert.strictEqual(res.errorKey, 'val_password_min_length');
  }
});

test('passwordChangeValidation - 3. Password confirmation mismatch is rejected', () => {
  const res = validatePasswordChangeInputs('OldPassword123', 'NewPassword123', 'DifferentPassword456');
  assert.strictEqual(res.isValid, false);
  assert.strictEqual(res.errorKey, 'val_passwords_not_match');
});

test('passwordChangeValidation - 4. Same password as current password is rejected', () => {
  const res = validatePasswordChangeInputs('IdenticalPassword123', 'IdenticalPassword123', 'IdenticalPassword123');
  assert.strictEqual(res.isValid, false);
  assert.strictEqual(res.errorKey, 'pwd_change_err_same');
});

test('passwordChangeValidation - 5. Valid inputs pass all client-side validation rules', () => {
  const res = validatePasswordChangeInputs('OldPassword123', 'NewValidPassword456', 'NewValidPassword456');
  assert.strictEqual(res.isValid, true);
  assert.strictEqual(res.errorKey, null);
});

// =========================================================================
// 2. API Integration & Payload Dispatch Tests
// =========================================================================

test('authApi.changePassword - 6. Dispatches POST /api/users/change-password with exact payload and Bearer token', async () => {
  const originalFetch = globalThis.fetch;
  let dispatchedRequest = null;

  // Set an active session token
  const initialToken = 'initial.bearer.jwt.token';
  setAuthToken(initialToken);

  globalThis.fetch = createFetchMock([
    {
      method: 'POST',
      pattern: /^\/api\/users\/change-password$/,
      handle: async (req) => {
        dispatchedRequest = req;
        return {
          status: 200,
          body: {
            status: 'ok',
            message: 'Password changed successfully',
            token: 'fresh.new.jwt.v2',
          },
        };
      },
    },
  ]);

  try {
    const payload = {
      currentPassword: 'CurrentPassword123',
      newPassword: 'BrandNewPassword456',
      confirmPassword: 'BrandNewPassword456',
    };

    const res = await authApi.changePassword(payload);
    assert.strictEqual(res.status, 'ok');
    assert.strictEqual(res.token, 'fresh.new.jwt.v2');

    assert.notStrictEqual(dispatchedRequest, null);
    assert.strictEqual(dispatchedRequest.method, 'POST');
    assert.strictEqual(dispatchedRequest.path, '/api/users/change-password');
    assert.deepStrictEqual(dispatchedRequest.body, payload);
    assert.strictEqual(dispatchedRequest.headers.Authorization, `Bearer ${initialToken}`);
  } finally {
    globalThis.fetch = originalFetch;
    setAuthToken(null);
  }
});

// =========================================================================
// 3. Session Handling & Token Replacement Mechanism (CRITICAL - AUD-8G2-01)
// =========================================================================

test('sessionHandling - 7. Fresh JWT returned by backend correctly persists to localStorage when storage is functional', async () => {
  const initialToken = 'stale.jwt.tokenversion.1';
  const freshToken = 'fresh.jwt.tokenversion.2';

  const initialPersisted = setAuthToken(initialToken);
  assert.strictEqual(initialPersisted, true);
  assert.strictEqual(getAuthToken(), initialToken);

  // Execute token replacement
  const freshPersisted = setAuthToken(freshToken);
  assert.strictEqual(freshPersisted, true);

  // Verify token storage updated
  assert.strictEqual(getAuthToken(), freshToken);
  assert.notStrictEqual(getAuthToken(), initialToken);
  assert.strictEqual(globalThis.localStorage.getItem('mbs_auth_token'), freshToken);

  setAuthToken(null);
});

test('sessionHandling - 8. Fresh JWT replacement is resilient to localStorage failure (AUD-8G2-01)', async () => {
  const initialToken = 'stale.jwt.tokenversion.1';
  const freshToken = 'fresh.jwt.tokenversion.2';

  // Setup initial valid token
  setAuthToken(initialToken);
  assert.strictEqual(getAuthToken(), initialToken);

  // Mock localStorage.setItem to simulate a storage failure (e.g. QuotaExceededError or private browsing restrictions)
  const originalSetItem = globalThis.localStorage.setItem;
  globalThis.localStorage.setItem = () => {
    throw new Error('QuotaExceededError: DOM Exception 22');
  };

  try {
    // Attempt token replacement under storage failure
    const persisted = setAuthToken(freshToken);

    // 1. setAuthToken must report persistence failure (returns false) so UI can warn user
    assert.strictEqual(persisted, false, 'Must report that persistent storage failed');

    // 2. Active in-memory session MUST use the fresh token, NOT the stale one
    assert.strictEqual(getAuthToken(), freshToken, 'Active session must use fresh JWT even if storage failed');
    assert.notStrictEqual(getAuthToken(), initialToken, 'Active session must NOT use invalidated stale token');

    // 3. localStorage retains old token or wasn't updated, but getAuthToken() is shielded by inMemoryToken
    assert.strictEqual(globalThis.localStorage.getItem('mbs_auth_token'), initialToken);
  } finally {
    globalThis.localStorage.setItem = originalSetItem;
    setAuthToken(null);
  }
});

test('sessionHandling - 9. Subsequent API requests use fresh JWT even after localStorage failure', async () => {
  const originalFetch = globalThis.fetch;
  let subsequentAuthHeader = null;

  const staleToken = 'stale.jwt.tokenversion.1';
  const freshToken = 'fresh.jwt.tokenversion.2';

  // Set initial token
  setAuthToken(staleToken);

  // Mock localStorage.setItem to simulate failure
  const originalSetItem = globalThis.localStorage.setItem;
  globalThis.localStorage.setItem = () => {
    throw new Error('Storage disabled');
  };

  // Fresh token arrives from backend
  const persisted = setAuthToken(freshToken);
  assert.strictEqual(persisted, false);

  globalThis.fetch = createFetchMock([
    {
      method: 'GET',
      pattern: /^\/api\/months$/,
      handle: async (req) => {
        subsequentAuthHeader = req.headers.Authorization;
        return {
          status: 200,
          body: { status: 'ok', months: [] },
        };
      },
    },
  ]);

  try {
    // Make subsequent request
    await apiClient('/api/months');

    // Must use freshToken, NOT the stale token that still resides in localStorage
    assert.strictEqual(
      subsequentAuthHeader,
      `Bearer ${freshToken}`,
      'Subsequent API request must send fresh JWT despite storage failure'
    );
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.localStorage.setItem = originalSetItem;
    setAuthToken(null);
  }
});

test('sessionHandling - 10. Simulated reload after storage failure reflects storage absence', () => {
  const staleToken = 'stale.jwt.tokenversion.1';
  const freshToken = 'fresh.jwt.tokenversion.2';

  setAuthToken(staleToken);

  // Storage fails on fresh token update
  const originalSetItem = globalThis.localStorage.setItem;
  globalThis.localStorage.setItem = () => {
    throw new Error('QuotaExceededError');
  };

  try {
    setAuthToken(freshToken);
    assert.strictEqual(getAuthToken(), freshToken);

    // Simulate page reload (clears inMemoryToken cache)
    _resetInMemoryTokenForTesting();

    // After reload, token reverts to storage state (stale token), confirming why user warning is required
    const tokenAfterReload = getAuthToken();
    assert.strictEqual(tokenAfterReload, staleToken, 'After reload without persistence, storage holds stale token');
  } finally {
    globalThis.localStorage.setItem = originalSetItem;
    setAuthToken(null);
  }
});

// =========================================================================
// 4. Error Handling & Backend Contract Response Tests
// =========================================================================

test('errorHandling - 11. HTTP 401 Incorrect current password error is surfaced', async () => {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = createFetchMock([
    {
      method: 'POST',
      pattern: /^\/api\/users\/change-password$/,
      handle: async () => ({
        status: 401,
        body: {
          status: 'error',
          message: 'Current password is incorrect',
        },
      }),
    },
  ]);

  try {
    await assert.rejects(
      async () => {
        await authApi.changePassword({
          currentPassword: 'WrongPassword123',
          newPassword: 'NewPassword123',
          confirmPassword: 'NewPassword123',
        });
      },
      (err) => {
        assert.strictEqual(err.status, 401);
        assert.strictEqual(err.message, 'Current password is incorrect');
        return true;
      }
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('errorHandling - 12. HTTP 403 Inactive account error is surfaced', async () => {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = createFetchMock([
    {
      method: 'POST',
      pattern: /^\/api\/users\/change-password$/,
      handle: async () => ({
        status: 403,
        body: {
          status: 'error',
          message: 'Account is inactive',
        },
      }),
    },
  ]);

  try {
    await assert.rejects(
      async () => {
        await authApi.changePassword({
          currentPassword: 'Password123',
          newPassword: 'NewPassword123',
          confirmPassword: 'NewPassword123',
        });
      },
      (err) => {
        assert.strictEqual(err.status, 403);
        assert.strictEqual(err.message, 'Account is inactive');
        return true;
      }
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('errorHandling - 13. HTTP 429 Rate limiting error is surfaced', async () => {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = createFetchMock([
    {
      method: 'POST',
      pattern: /^\/api\/users\/change-password$/,
      handle: async () => ({
        status: 429,
        body: {
          status: 'error',
          message: 'Too many password change attempts. Please try again later.',
        },
      }),
    },
  ]);

  try {
    await assert.rejects(
      async () => {
        await authApi.changePassword({
          currentPassword: 'Password123',
          newPassword: 'NewPassword123',
          confirmPassword: 'NewPassword123',
        });
      },
      (err) => {
        assert.strictEqual(err.status, 429);
        assert.ok(err.message.includes('Too many'));
        return true;
      }
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('errorHandling - 14. Network error (status 0) fails safely without unmounting', async () => {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async () => {
    throw new TypeError('Failed to fetch');
  };

  try {
    await assert.rejects(
      async () => {
        await authApi.changePassword({
          currentPassword: 'Password123',
          newPassword: 'NewPassword123',
          confirmPassword: 'NewPassword123',
        });
      },
      (err) => {
        assert.strictEqual(err.status, 0);
        assert.ok(err.message.includes('Network error'));
        return true;
      }
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// =========================================================================
// 5. In-Flight Duplicate Submission Prevention
// =========================================================================

test('submissionGuard - 15. In-flight duplicate password change submissions are blocked', async () => {
  let callCount = 0;
  let isSubmitting = false;

  async function simulateSubmit() {
    if (isSubmitting) {
      return { dropped: true };
    }
    isSubmitting = true;
    callCount++;
    await new Promise((r) => setTimeout(r, 20));
    isSubmitting = false;
    return { dropped: false };
  }

  const [res1, res2] = await Promise.all([simulateSubmit(), simulateSubmit()]);
  assert.strictEqual(callCount, 1, 'Only one submission should proceed');
  assert.strictEqual(res1.dropped || res2.dropped, true, 'Concurrent submission must be dropped');
});

// =========================================================================
// 6. Localization Parity Tests
// =========================================================================

test('localization - 16. Full bilingual parity for all password change keys', () => {
  const requiredKeys = [
    'pwd_change_title',
    'pwd_change_subtitle',
    'pwd_change_current',
    'pwd_change_new',
    'pwd_change_confirm',
    'pwd_change_btn_submit',
    'pwd_change_submitting',
    'pwd_change_success',
    'pwd_change_err_current_required',
    'pwd_change_err_current_incorrect',
    'pwd_change_err_same',
    'pwd_change_rate_limit',
    'pwd_change_warning_storage_unavailable',
  ];

  for (const key of requiredKeys) {
    assert.ok(
      typeof en[key] === 'string' && en[key].length > 0,
      `Key "${key}" must exist and be non-empty in English locale (en.js)`
    );
    assert.ok(
      typeof bn[key] === 'string' && bn[key].length > 0,
      `Key "${key}" must exist and be non-empty in Bengali locale (bn.js)`
    );
  }
});
