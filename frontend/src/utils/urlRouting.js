/**
 * urlRouting.js
 *
 * Lightweight URL routing and fragment parameter extraction helpers for public deep links
 * in the Monthly Billing System (such as password reset confirmation links).
 *
 * Operates independently of the application's primary state-based tab navigation.
 */

/**
 * Detects whether the current URL targets the password reset confirmation route
 * and safely extracts the raw token from the URL fragment (#token=...).
 * Query-string tokens (?token=...) are intentionally ignored to prevent leakage
 * via CDN/proxy logs and Referer headers.
 *
 * Supported formats:
 * - /reset-password#token=<raw-token>
 * - /reset-password/#token=<raw-token>
 * - Any subpath ending with /reset-password
 *
 * @param {Location|Object|null} location - Location object (defaults to window.location)
 * @returns {{ isResetUrl: boolean, token: string|null }}
 */
export function parseResetPasswordUrl(location = typeof window !== 'undefined' ? window.location : null) {
  if (!location) {
    return { isResetUrl: false, token: null };
  }

  const rawPath = String(location.pathname || '').trim();
  // Strip trailing slashes for clean matching (e.g., /reset-password/ -> /reset-password)
  const normalizedPath = rawPath.length > 1 ? rawPath.replace(/\/+$/, '') : rawPath;

  const isResetUrl = normalizedPath === '/reset-password' || normalizedPath.endsWith('/reset-password');
  if (!isResetUrl) {
    return { isResetUrl: false, token: null };
  }

  let token = null;
  if (location.hash) {
    try {
      const rawHash = String(location.hash).replace(/^#/, '');
      const params = new URLSearchParams(rawHash);
      const allTokens = params.getAll('token');
      if (allTokens.length === 1) {
        const rawToken = allTokens[0];
        if (rawToken && typeof rawToken === 'string') {
          const trimmed = rawToken.trim();
          if (trimmed.length > 0) {
            token = trimmed;
          }
        }
      }
    } catch {
      token = null;
    }
  }

  return { isResetUrl: true, token };
}

/**
 * Removes the sensitive token fragment (and any query string) from browser history
 * and the address bar after safe extraction, preventing token leakage through
 * browser history, referrers, or shoulder-surfing.
 *
 * @param {History|Object|null} history - Browser History object (defaults to window.history)
 * @param {Location|Object|null} location - Browser Location object (defaults to window.location)
 */
export function cleanResetUrlFromHistory(
  history = typeof window !== 'undefined' ? window.history : null,
  location = typeof window !== 'undefined' ? window.location : null
) {
  if (history && typeof history.replaceState === 'function' && location) {
    const cleanPath = location.pathname || '/reset-password';
    try {
      const title = typeof document !== 'undefined' ? document.title : '';
      history.replaceState({}, title, cleanPath);
    } catch {
      // In restricted test environments or security contexts, ignore history errors
    }
  }
}

/**
 * Resets the browser location to root '/' without page reload when leaving
 * the password reset workflow.
 *
 * @param {History|Object|null} history - Browser History object (defaults to window.history)
 */
export function navigateToRoot(history = typeof window !== 'undefined' ? window.history : null) {
  if (history && typeof history.replaceState === 'function') {
    try {
      const title = typeof document !== 'undefined' ? document.title : '';
      history.replaceState({}, title, '/');
    } catch {
      // Ignore history errors in non-browser or test environments
    }
  }
}
