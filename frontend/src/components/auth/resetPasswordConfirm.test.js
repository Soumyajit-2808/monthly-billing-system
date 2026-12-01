import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseResetPasswordUrl, cleanResetUrlFromHistory, navigateToRoot } from '../../utils/urlRouting.js';
import { authApi } from '../../api/auth.api.js';
import { en } from '../../locales/en.js';
import { bn } from '../../locales/bn.js';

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
// 1. URL Detection & Token Extraction Tests
// =========================================================================

test('urlRouting - 1. Canonical Reset URL with fragment Token extraction', () => {
  const mockLocation = {
    pathname: '/reset-password',
    hash: '#token=69c5e2d6b38c207b1d9bfcf7e72d242637ebc0b029272370caab7e57c6b4129b',
  };

  const { isResetUrl, token } = parseResetPasswordUrl(mockLocation);
  assert.strictEqual(isResetUrl, true);
  assert.strictEqual(token, '69c5e2d6b38c207b1d9bfcf7e72d242637ebc0b029272370caab7e57c6b4129b');
});

test('urlRouting - 2. Trailing slash normalization in pathname', () => {
  const mockLocation = {
    pathname: '/reset-password/',
    hash: '#token=token_with_trailing_slash_path',
  };

  const { isResetUrl, token } = parseResetPasswordUrl(mockLocation);
  assert.strictEqual(isResetUrl, true);
  assert.strictEqual(token, 'token_with_trailing_slash_path');
});

test('urlRouting - 3. Extraction when multiple fragment parameters exist', () => {
  const mockLocation = {
    pathname: '/reset-password',
    hash: '#utm_source=email&token=extracted_middle_token&ref=icds236',
  };

  const { isResetUrl, token } = parseResetPasswordUrl(mockLocation);
  assert.strictEqual(isResetUrl, true);
  assert.strictEqual(token, 'extracted_middle_token');
});

test('urlRouting - 4. Missing fragment returns isResetUrl true with token null', () => {
  const mockLocation = {
    pathname: '/reset-password',
    hash: '',
  };

  const { isResetUrl, token } = parseResetPasswordUrl(mockLocation);
  assert.strictEqual(isResetUrl, true);
  assert.strictEqual(token, null);
});

test('urlRouting - 5. Empty or whitespace-only token fragment parameter returns token null', () => {
  const emptyTokenLocation = {
    pathname: '/reset-password',
    hash: '#token=',
  };
  assert.deepStrictEqual(parseResetPasswordUrl(emptyTokenLocation), {
    isResetUrl: true,
    token: null,
  });

  const whitespaceTokenLocation = {
    pathname: '/reset-password',
    hash: '#token=%20%20%20',
  };
  assert.deepStrictEqual(parseResetPasswordUrl(whitespaceTokenLocation), {
    isResetUrl: true,
    token: null,
  });
});

test('urlRouting - 5b. Query-string token (?token=...) is rejected and ignored', () => {
  const queryOnlyLocation = {
    pathname: '/reset-password',
    search: '?token=leaked_query_string_token',
    hash: '',
  };
  assert.deepStrictEqual(parseResetPasswordUrl(queryOnlyLocation), {
    isResetUrl: true,
    token: null,
  });
});

test('urlRouting - 5c. Duplicate token parameters in fragment are rejected (token: null)', () => {
  const dupTokens = {
    pathname: '/reset-password',
    hash: '#token=first_token&token=second_token',
  };
  assert.deepStrictEqual(parseResetPasswordUrl(dupTokens), {
    isResetUrl: true,
    token: null,
  });

  const dupWithEmpty = {
    pathname: '/reset-password',
    hash: '#token=valid_token&token=',
  };
  assert.deepStrictEqual(parseResetPasswordUrl(dupWithEmpty), {
    isResetUrl: true,
    token: null,
  });
});

test('urlRouting - 6. Non-reset paths return isResetUrl false', () => {
  assert.strictEqual(parseResetPasswordUrl({ pathname: '/', hash: '' }).isResetUrl, false);
  assert.strictEqual(parseResetPasswordUrl({ pathname: '/billing', hash: '#token=123' }).isResetUrl, false);
  assert.strictEqual(parseResetPasswordUrl({ pathname: '/inventory', hash: '' }).isResetUrl, false);
  assert.strictEqual(parseResetPasswordUrl({ pathname: '/profile', hash: '' }).isResetUrl, false);
});

test('urlRouting - 7. Null, undefined, or malformed location safely returns isResetUrl false', () => {
  assert.deepStrictEqual(parseResetPasswordUrl(null), { isResetUrl: false, token: null });
  assert.deepStrictEqual(parseResetPasswordUrl(undefined), { isResetUrl: false, token: null });
  assert.deepStrictEqual(parseResetPasswordUrl({}), { isResetUrl: false, token: null });
});

// =========================================================================
// 2. History Cleansing & Navigation Tests
// =========================================================================

test('urlRouting - 8. cleanResetUrlFromHistory strips fragment and query string from address bar and history', () => {
  let replacedUrl = null;
  const mockHistory = {
    replaceState: (_state, _title, url) => {
      replacedUrl = url;
    },
  };
  const mockLocation = {
    pathname: '/reset-password',
    search: '?utm=email',
    hash: '#token=super_sensitive_token_that_must_not_leak',
  };

  cleanResetUrlFromHistory(mockHistory, mockLocation);
  assert.strictEqual(replacedUrl, '/reset-password', 'Must replace URL with pathname only, stripping sensitive token');
});

test('urlRouting - 8b. StrictMode double-init + post-mount effect cleanup preserves extracted token', () => {
  const mockLocation = {
    pathname: '/reset-password',
    search: '',
    hash: '#token=strictmode_token_123',
  };
  const replaceCalls = [];
  const mockHistory = {
    replaceState: (_state, _title, url) => {
      replaceCalls.push(url);
      mockLocation.hash = '';
      mockLocation.search = '';
    },
  };

  // Pure initializer called twice by React StrictMode
  const init1 = parseResetPasswordUrl(mockLocation);
  const init2 = parseResetPasswordUrl(mockLocation);
  assert.strictEqual(init1.token, 'strictmode_token_123');
  assert.strictEqual(init2.token, 'strictmode_token_123');
  assert.strictEqual(replaceCalls.length, 0, 'Initializer must not mutate history before mount effect');

  // Post-mount useEffect + StrictMode effect replay
  cleanResetUrlFromHistory(mockHistory, mockLocation);
  cleanResetUrlFromHistory(mockHistory, mockLocation);
  assert.deepStrictEqual(replaceCalls, ['/reset-password', '/reset-password']);
  assert.strictEqual(mockLocation.hash, '');
  assert.strictEqual(init2.token, 'strictmode_token_123');

  // Verify App.jsx runs cleanResetUrlFromHistory inside useEffect, not inside useState
  const here = path.dirname(fileURLToPath(import.meta.url));
  const appSrc = fs.readFileSync(path.resolve(here, '../../App.jsx'), 'utf8');
  const useStateMatch = appSrc.match(/useState\(\(\)\s*=>\s*\{[\s\S]*?\}\);/);
  assert.ok(useStateMatch, 'Expected resetToken useState initializer in App.jsx');
  assert.doesNotMatch(useStateMatch[0], /cleanResetUrlFromHistory/);
  assert.match(appSrc, /useEffect\(\(\)\s*=>\s*\{[\s\S]*?cleanResetUrlFromHistory\(window\.history,\s*window\.location\)/);
});

test('urlRouting - 9. navigateToRoot replaces browser address bar with root /', () => {
  let replacedUrl = null;
  const mockHistory = {
    replaceState: (_state, _title, url) => {
      replacedUrl = url;
    },
  };

  navigateToRoot(mockHistory);
  assert.strictEqual(replacedUrl, '/', 'Must reset URL to root path');
});

test('urlRouting - 10. History functions fail safely when history or location is missing', () => {
  assert.doesNotThrow(() => cleanResetUrlFromHistory(null, null));
  assert.doesNotThrow(() => cleanResetUrlFromHistory({}, {}));
  assert.doesNotThrow(() => navigateToRoot(null));
  assert.doesNotThrow(() => navigateToRoot({}));
});

// =========================================================================
// 3. Client-Side Password Validation Logic Tests
// =========================================================================

function validatePasswordInputs(newPassword, confirmPassword) {
  if (!newPassword || newPassword.length < 8) {
    return { isValid: false, errorKey: 'val_password_min_length' };
  }
  if (newPassword !== confirmPassword) {
    return { isValid: false, errorKey: 'val_passwords_not_match' };
  }
  return { isValid: true, errorKey: null };
}

test('passwordValidation - 11. Rejects passwords shorter than 8 characters', () => {
  const shortPasswords = ['', '1', '1234567', 'short', 'a b c'];
  for (const pwd of shortPasswords) {
    const res = validatePasswordInputs(pwd, pwd);
    assert.strictEqual(res.isValid, false);
    assert.strictEqual(res.errorKey, 'val_password_min_length');
  }
});

test('passwordValidation - 12. Rejects password confirmation mismatch', () => {
  const res = validatePasswordInputs('SecretPassword123', 'SecretPassword456');
  assert.strictEqual(res.isValid, false);
  assert.strictEqual(res.errorKey, 'val_passwords_not_match');
});

test('passwordValidation - 13. Accepts valid matching passwords with 8 or more characters', () => {
  const res = validatePasswordInputs('CorrectPassword89!', 'CorrectPassword89!');
  assert.strictEqual(res.isValid, true);
  assert.strictEqual(res.errorKey, null);
});

// =========================================================================
// 4. API Client Integration & Error Mapping Tests
// =========================================================================

test('authApi - 14. confirmPasswordReset dispatches POST to /api/users/reset-password/confirm with exact payload', async () => {
  const originalFetch = globalThis.fetch;
  let dispatchedRequest = null;

  globalThis.fetch = createFetchMock([
    {
      method: 'POST',
      pattern: /^\/api\/users\/reset-password\/confirm$/,
      handle: async (req) => {
        dispatchedRequest = req;
        return {
          status: 200,
          body: {
            status: 'ok',
            message: 'Password has been reset successfully. Please log in with your new password.',
          },
        };
      },
    },
  ]);

  try {
    const payload = {
      token: '69c5e2d6b38c207b1d9bfcf7e72d242637ebc0b029272370caab7e57c6b4129b',
      newPassword: 'BrandNewSecurePassword123',
      confirmPassword: 'BrandNewSecurePassword123',
    };

    const res = await authApi.confirmPasswordReset(payload);
    assert.strictEqual(res.status, 'ok');
    assert.ok(res.message.includes('successfully'));

    assert.notStrictEqual(dispatchedRequest, null);
    assert.strictEqual(dispatchedRequest.method, 'POST');
    assert.strictEqual(dispatchedRequest.path, '/api/users/reset-password/confirm');
    assert.deepStrictEqual(dispatchedRequest.body, payload);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('authApi - 15. Successful confirmation does NOT issue or store a JWT or user session', async () => {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = createFetchMock([
    {
      method: 'POST',
      pattern: /^\/api\/users\/reset-password\/confirm$/,
      handle: async () => ({
        status: 200,
        body: {
          status: 'ok',
          message: 'Password has been reset successfully. Please log in with your new password.',
        },
      }),
    },
  ]);

  try {
    const res = await authApi.confirmPasswordReset({
      token: 'dummy_token',
      newPassword: 'NewPassword123',
      confirmPassword: 'NewPassword123',
    });

    // Verify response has no token claim
    assert.strictEqual(res.token, undefined);
    assert.strictEqual(res.user, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('authApi - 16. HTTP 400 Invalid or Expired Token is caught and message preserved', async () => {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = createFetchMock([
    {
      method: 'POST',
      pattern: /^\/api\/users\/reset-password\/confirm$/,
      handle: async () => ({
        status: 400,
        body: {
          status: 'error',
          message: 'Invalid or expired password reset link',
        },
      }),
    },
  ]);

  try {
    await assert.rejects(
      async () => {
        await authApi.confirmPasswordReset({
          token: 'expired_or_already_used_token',
          newPassword: 'Password123',
          confirmPassword: 'Password123',
        });
      },
      (err) => {
        assert.strictEqual(err.status, 400);
        assert.strictEqual(err.message, 'Invalid or expired password reset link');
        return true;
      }
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('authApi - 17. HTTP 403 Inactive Account error surfaces appropriately', async () => {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = createFetchMock([
    {
      method: 'POST',
      pattern: /^\/api\/users\/reset-password\/confirm$/,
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
        await authApi.confirmPasswordReset({
          token: 'token_for_inactive_account',
          newPassword: 'Password123',
          confirmPassword: 'Password123',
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

test('authApi - 18. HTTP 429 Rate Limiting error is captured', async () => {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = createFetchMock([
    {
      method: 'POST',
      pattern: /^\/api\/users\/reset-password\/confirm$/,
      handle: async () => ({
        status: 429,
        body: {
          status: 'error',
          message: 'Too many password reset confirmation attempts. Please try again later.',
        },
      }),
    },
  ]);

  try {
    await assert.rejects(
      async () => {
        await authApi.confirmPasswordReset({
          token: 'rate_limited_token',
          newPassword: 'Password123',
          confirmPassword: 'Password123',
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

test('authApi - 19. Network Error (Status 0) is handled gracefully', async () => {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async () => {
    throw new TypeError('Failed to fetch');
  };

  try {
    await assert.rejects(
      async () => {
        await authApi.confirmPasswordReset({
          token: 'network_fail_token',
          newPassword: 'Password123',
          confirmPassword: 'Password123',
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

test('submissionGuard - 20. In-flight duplicate submission is prevented', async () => {
  let submissionCount = 0;
  let isSubmitting = false;

  async function mockSubmit() {
    if (isSubmitting) {
      return { skipped: true };
    }
    isSubmitting = true;
    submissionCount++;
    // Simulate delay
    await new Promise((r) => setTimeout(r, 20));
    isSubmitting = false;
    return { skipped: false };
  }

  // Execute two concurrent submissions
  const [res1, res2] = await Promise.all([mockSubmit(), mockSubmit()]);
  assert.strictEqual(submissionCount, 1, 'Only one submission should proceed');
  assert.strictEqual(res1.skipped || res2.skipped, true, 'One of the concurrent submissions must be skipped');
});

// =========================================================================
// 6. Localization Parity Tests
// =========================================================================

test('localization - 21. Full bilingual parity for all password-reset keys', () => {
  const requiredKeys = [
    'reset_title',
    'reset_subtitle',
    'reset_new_password',
    'reset_confirm_password',
    'reset_btn_submit',
    'reset_submitting',
    'reset_success_title',
    'reset_success_desc',
    'reset_btn_login',
    'reset_btn_back_home',
    'reset_invalid_link_title',
    'reset_invalid_link_desc',
    'reset_account_inactive',
    'reset_rate_limit_error',
    'reset_token_missing_error',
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
