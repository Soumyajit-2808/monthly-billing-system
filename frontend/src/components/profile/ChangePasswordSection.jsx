import React, { useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { useLocale } from '../../context/LocaleContext';
import { authApi } from '../../api/auth.api';
import { AlertBanner } from '../layout/AlertBanner';
import { validatePasswordChangeInputs } from '../../utils/passwordValidation.js';
import { KeyRound, Eye, EyeOff, RotateCw, CheckCircle2 } from 'lucide-react';

/**
 * ChangePasswordSection Component
 *
 * Authenticated self-service interface for updating worker credentials.
 * Consumes: POST /api/users/change-password
 *
 * Automatically updates the user's active session with the fresh JWT returned
 * by the backend, ensuring subsequent requests remain authenticated without
 * requiring the user to log in again.
 */
export const ChangePasswordSection = () => {
  const { updateToken } = useAuth();
  const { t } = useLocale();

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [successMessage, setSuccessMessage] = useState('');
  const [warningMessage, setWarningMessage] = useState('');

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (isSubmitting) return;

    setErrorMessage('');
    setSuccessMessage('');
    setWarningMessage('');

    // Client-side validation using shared pure production utility
    const validation = validatePasswordChangeInputs(currentPassword, newPassword, confirmPassword);
    if (!validation.isValid) {
      setErrorMessage(t(validation.errorKey));
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await authApi.changePassword({
        currentPassword,
        newPassword,
        confirmPassword,
      });

      // Update the authenticated session with the fresh JWT token
      let persisted = true;
      if (res && res.token && typeof updateToken === 'function') {
        persisted = updateToken(res.token);
      }

      setSuccessMessage(res?.message || t('pwd_change_success'));
      if (persisted === false) {
        setWarningMessage(t('pwd_change_warning_storage_unavailable'));
      }
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setShowCurrentPassword(false);
      setShowNewPassword(false);
      setShowConfirmPassword(false);
    } catch (err) {
      if (err.status === 401) {
        setErrorMessage(err.message || t('pwd_change_err_current_incorrect'));
      } else if (err.status === 403) {
        setErrorMessage(t('reset_account_inactive'));
      } else if (err.status === 429) {
        setErrorMessage(t('pwd_change_rate_limit'));
      } else {
        setErrorMessage(err.message || t('toast_save_error'));
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="card" style={{ maxWidth: '800px', margin: '1.5rem auto 0 auto' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '1.25rem' }}>
        <div
          style={{
            padding: '0.5rem',
            borderRadius: 'var(--radius-md)',
            backgroundColor: 'var(--color-primary-light)',
            color: 'var(--color-primary)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <KeyRound size={22} />
        </div>
        <div>
          <h3 className="card-title" style={{ fontSize: '1.125rem', marginBottom: '0.125rem' }}>
            {t('pwd_change_title')}
          </h3>
          <p className="card-subtitle" style={{ marginBottom: 0 }}>
            {t('pwd_change_subtitle')}
          </p>
        </div>
      </div>

      {errorMessage && (
        <AlertBanner
          type="danger"
          message={errorMessage}
          onDismiss={() => setErrorMessage('')}
        />
      )}

      {successMessage && (
        <AlertBanner
          type="info"
          onDismiss={() => setSuccessMessage('')}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: 'var(--color-success)', fontWeight: 600 }}>
            <CheckCircle2 size={16} />
            <span>{successMessage}</span>
          </div>
        </AlertBanner>
      )}

      {warningMessage && (
        <AlertBanner
          type="warning"
          message={warningMessage}
          onDismiss={() => setWarningMessage('')}
        />
      )}

      <form onSubmit={handleSubmit} noValidate>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '1rem' }}>
          {/* Current Password */}
          <div className="form-group">
            <label className="form-label" htmlFor="current-password">
              <span>{t('pwd_change_current')}</span>
            </label>
            <div className="input-with-button">
              <input
                id="current-password"
                type={showCurrentPassword ? 'text' : 'password'}
                className="form-input"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="••••••••"
                disabled={isSubmitting}
                autoComplete="current-password"
                required
              />
              <button
                type="button"
                className="input-addon-btn"
                onClick={() => setShowCurrentPassword(!showCurrentPassword)}
                aria-label={showCurrentPassword ? t('auth_password_hide') : t('auth_password_show')}
                tabIndex={-1}
              >
                {showCurrentPassword ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
          </div>

          {/* New Password */}
          <div className="form-group">
            <label className="form-label" htmlFor="profile-new-password">
              <span>{t('pwd_change_new')}</span>
            </label>
            <div className="input-with-button">
              <input
                id="profile-new-password"
                type={showNewPassword ? 'text' : 'password'}
                className="form-input"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="••••••••"
                disabled={isSubmitting}
                autoComplete="new-password"
                required
                minLength={8}
              />
              <button
                type="button"
                className="input-addon-btn"
                onClick={() => setShowNewPassword(!showNewPassword)}
                aria-label={showNewPassword ? t('auth_password_hide') : t('auth_password_show')}
                tabIndex={-1}
              >
                {showNewPassword ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
            <span className="form-hint">{t('val_password_min_length')}</span>
          </div>

          {/* Confirm Password */}
          <div className="form-group">
            <label className="form-label" htmlFor="profile-confirm-password">
              <span>{t('pwd_change_confirm')}</span>
            </label>
            <div className="input-with-button">
              <input
                id="profile-confirm-password"
                type={showConfirmPassword ? 'text' : 'password'}
                className="form-input"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="••••••••"
                disabled={isSubmitting}
                autoComplete="new-password"
                required
                minLength={8}
              />
              <button
                type="button"
                className="input-addon-btn"
                onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                aria-label={showConfirmPassword ? t('auth_password_hide') : t('auth_password_show')}
                tabIndex={-1}
              >
                {showConfirmPassword ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '1.25rem' }}>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={isSubmitting || !currentPassword || !newPassword || !confirmPassword}
          >
            {isSubmitting ? (
              <>
                <RotateCw size={15} />
                <span>{t('pwd_change_submitting')}</span>
              </>
            ) : (
              <span>{t('pwd_change_btn_submit')}</span>
            )}
          </button>
        </div>
      </form>
    </div>
  );
};
