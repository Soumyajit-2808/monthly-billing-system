/**
 * Password validation utilities for authentication and profile workflows.
 */

/**
 * Validates inputs for the authenticated password change workflow.
 *
 * Enforces:
 * 1. Current password is required.
 * 2. New password must be at least 8 characters.
 * 3. New password and confirm password must match.
 * 4. New password must be different from current password.
 *
 * @param {string} currentPassword
 * @param {string} newPassword
 * @param {string} confirmPassword
 * @returns {{ isValid: boolean, errorKey: string | null }}
 */
export function validatePasswordChangeInputs(currentPassword, newPassword, confirmPassword) {
  if (!currentPassword) {
    return { isValid: false, errorKey: 'pwd_change_err_current_required' };
  }
  if (!newPassword || newPassword.length < 8) {
    return { isValid: false, errorKey: 'val_password_min_length' };
  }
  if (newPassword !== confirmPassword) {
    return { isValid: false, errorKey: 'val_passwords_not_match' };
  }
  if (currentPassword === newPassword) {
    return { isValid: false, errorKey: 'pwd_change_err_same' };
  }
  return { isValid: true, errorKey: null };
}

/**
 * Validates inputs for the public password reset confirmation workflow.
 *
 * Enforces:
 * 1. New password must be at least 8 characters.
 * 2. New password and confirm password must match.
 *
 * @param {string} newPassword
 * @param {string} confirmPassword
 * @returns {{ isValid: boolean, errorKey: string | null }}
 */
export function validatePasswordResetInputs(newPassword, confirmPassword) {
  if (!newPassword || newPassword.length < 8) {
    return { isValid: false, errorKey: 'val_password_min_length' };
  }
  if (newPassword !== confirmPassword) {
    return { isValid: false, errorKey: 'val_passwords_not_match' };
  }
  return { isValid: true, errorKey: null };
}
