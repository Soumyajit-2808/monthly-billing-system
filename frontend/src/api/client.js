const TOKEN_KEY = 'mbs_auth_token';
const USER_KEY = 'mbs_user_data';

// Module-level in-memory token cache to ensure resilience against localStorage failures
let inMemoryToken = undefined;

/**
 * Retrieves the current authentication token.
 * Prefers the active in-memory token if initialized, falling back to persistent localStorage.
 * Ensures the session token is preserved even if localStorage is restricted or throws.
 */
export const getAuthToken = () => {
  if (inMemoryToken !== undefined) {
    return inMemoryToken;
  }
  try {
    const stored = localStorage.getItem(TOKEN_KEY);
    inMemoryToken = stored || null;
    return inMemoryToken;
  } catch {
    inMemoryToken = null;
    return null;
  }
};

/**
 * Sets the active authentication token.
 * Updates the in-memory token cache immediately, then attempts to persist to localStorage.
 * Returns true if persisted to localStorage successfully, or false if localStorage threw.
 * This guarantees the active session is never lost when storage is full or restricted.
 */
export const setAuthToken = (token) => {
  inMemoryToken = token || null;
  try {
    if (token) {
      localStorage.setItem(TOKEN_KEY, token);
    } else {
      localStorage.removeItem(TOKEN_KEY);
    }
    return true;
  } catch (err) {
    console.warn('Failed to save auth token to localStorage:', err);
    return false;
  }
};

/**
 * Resets the in-memory token cache to uninitialized state (used for testing reload scenarios).
 */
export const _resetInMemoryTokenForTesting = () => {
  inMemoryToken = undefined;
};

export const getStoredUser = () => {
  try {
    const raw = localStorage.getItem(USER_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

export const setStoredUser = (user) => {
  try {
    if (user) {
      localStorage.setItem(USER_KEY, JSON.stringify(user));
    } else {
      localStorage.removeItem(USER_KEY);
    }
  } catch (err) {
    console.error('Failed to save user data:', err);
  }
};

export const clearAuthSession = () => {
  inMemoryToken = null;
  try {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
  } catch (err) {
    console.error('Failed to clear auth session:', err);
  }
};

/**
 * Resolves an API endpoint against VITE_API_URL if configured.
 * Defaults to relative paths (e.g. /api/...) during local development.
 * Automatically prevents duplicate /api prefixes and strips trailing slashes.
 */
export function resolveApiUrl(endpoint, customBaseUrl) {
  if (!endpoint) return '';
  if (/^https?:\/\//i.test(endpoint)) {
    return endpoint;
  }

  const rawBase = customBaseUrl !== undefined
    ? customBaseUrl
    : ((typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.VITE_API_URL) ? import.meta.env.VITE_API_URL : '');

  const base = String(rawBase || '').trim();
  if (!base) {
    return endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  }

  const baseWithoutTrailingSlash = base.replace(/\/+$/, '');
  const cleanEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;

  if (baseWithoutTrailingSlash.endsWith('/api') && cleanEndpoint.startsWith('/api/')) {
    return `${baseWithoutTrailingSlash}${cleanEndpoint.slice(4)}`;
  }
  if (baseWithoutTrailingSlash.endsWith('/api') && cleanEndpoint === '/api') {
    return baseWithoutTrailingSlash;
  }

  return `${baseWithoutTrailingSlash}${cleanEndpoint}`;
}

/**
 * Standardized API client using VITE_API_URL in production or the Vite dev proxy (/api).
 */
export async function apiClient(endpoint, options = {}) {
  const token = getAuthToken();
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };

  if (token && !headers.Authorization) {
    headers.Authorization = `Bearer ${token}`;
  }

  const config = {
    ...options,
    headers,
  };

  const url = resolveApiUrl(endpoint);

  let response;
  try {
    response = await fetch(url, config);
  } catch (networkError) {
    throw {
      status: 0,
      message: 'Network error or backend is not reachable. Please check your connection.',
      error: networkError,
    };
  }

  let data;
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    data = await response.json();
  } else {
    data = await response.text();
  }

  if (!response.ok) {
    if (response.status === 401) {
      // Notify application of session expiration for graceful logout
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
        window.dispatchEvent(
          new CustomEvent('auth:expired', {
            detail: { endpoint: url, message: data?.message || 'Session expired. Please log in again.' },
          })
        );
      }
    }

    const errorMessage =
      (typeof data === 'object' && data !== null ? data.message : null) ||
      `Request failed with status ${response.status}`;

    throw {
      status: response.status,
      message: errorMessage,
      data,
    };
  }

  return data;
}
