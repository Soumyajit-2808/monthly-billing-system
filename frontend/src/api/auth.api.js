import { apiClient } from './client.js';

export const authApi = {
  /**
   * Register a new user. The backend sends a 6-digit OTP to the email.
   */
  async register({ name, email, password }) {
    return apiClient('/api/users/register', {
      method: 'POST',
      body: JSON.stringify({ name, email, password }),
    });
  },

  /**
   * Log in with verified email and password. Returns JWT token and user info.
   */
  async login({ email, password }) {
    return apiClient('/api/users/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
  },

  /**
   * Verify email using the 6-digit OTP.
   */
  async verifyEmail({ email, otp }) {
    return apiClient('/api/users/verify-email', {
      method: 'POST',
      body: JSON.stringify({ email, otp }),
    });
  },

  /**
   * Request a new 6-digit verification OTP.
   */
  async resendVerification({ email }) {
    return apiClient('/api/users/resend-verification', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
  },

  /**
   * Request password reset OTP.
   */
  async forgotPassword({ email }) {
    return apiClient('/api/users/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
  },

  /**
   * Reset password with OTP and new password.
   */
  async resetPassword({ email, otp, newPassword }) {
    return apiClient('/api/users/reset-password', {
      method: 'POST',
      body: JSON.stringify({ email, otp, newPassword }),
    });
  },

  /**
   * Confirm password reset using the token from the email link.
   * Public endpoint: POST /api/users/reset-password/confirm
   */
  async confirmPasswordReset({ token, newPassword, confirmPassword }) {
    return apiClient('/api/users/reset-password/confirm', {
      method: 'POST',
      body: JSON.stringify({ token, newPassword, confirmPassword }),
    });
  },

  /**
   * Change password for the currently authenticated user.
   * Authenticated endpoint: POST /api/users/change-password
   */
  async changePassword({ currentPassword, newPassword, confirmPassword }) {
    return apiClient('/api/users/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword, confirmPassword }),
    });
  },

  /**
   * Fetch authenticated user's account-level Quick Fill defaults.
   */
  async getQuickFillDefaults() {
    return apiClient('/api/users/quick-fill-defaults', {
      method: 'GET',
    });
  },

  /**
   * Save authenticated user's account-level Quick Fill defaults.
   */
  async saveQuickFillDefaults(counts) {
    return apiClient('/api/users/quick-fill-defaults', {
      method: 'PUT',
      body: JSON.stringify(counts),
    });
  },

  /**
   * Clear authenticated user's account-level Quick Fill defaults.
   */
  async clearQuickFillDefaults() {
    return apiClient('/api/users/quick-fill-defaults', {
      method: 'DELETE',
    });
  },
};
