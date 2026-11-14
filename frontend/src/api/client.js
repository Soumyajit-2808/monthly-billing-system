const TOKEN_KEY = 'mbs_auth_token';
const USER_KEY = 'mbs_user_data';

export const getAuthToken = () => {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
};

export const setAuthToken = (token) => {
  try {
    if (token) {
      localStorage.setItem(TOKEN_KEY, token);
    } else {
      localStorage.removeItem(TOKEN_KEY);
    }
  } catch (err) {
    console.error('Failed to save auth token:', err);
  }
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
  try {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
  } catch (err) {
    console.error('Failed to clear auth session:', err);
  }
};

/**
 * Standardized API client using the Vite dev proxy (/api).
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

  let response;
  try {
    response = await fetch(endpoint, config);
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
      window.dispatchEvent(
        new CustomEvent('auth:expired', {
          detail: { endpoint, message: data?.message || 'Session expired. Please log in again.' },
        })
      );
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
