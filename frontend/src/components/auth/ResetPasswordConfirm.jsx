import React, { useState } from 'react';
import { useLocale } from '../../context/LocaleContext';
import { authApi } from '../../api/auth.api';
import { AlertBanner } from '../layout/AlertBanner';
import { KeyRound, Eye, EyeOff, CheckCircle2, AlertTriangle, RotateCw, LogIn, ArrowLeft } from 'lucide-react';

/**
 * ResetPasswordConfirm Component
 *
 * Public interface for confirming password reset using a raw token extracted from an email link.
 * Consumes: POST /api/users/reset-password/confirm
 */
export const ResetPasswordConfirm = ({ token, onSuccess, onNavigateHome }) => {
  const { t } = useLocale();

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [isSuccess, setIsSuccess] = useState(false);
  const [successMessage, setSuccessMessage] = useState('');

  // Handle missing or invalid token on mount
  if (!token || typeof token !== 'string' || token.trim().length === 0) {
    return (
      <div className="card" style={{ maxWidth: '480px', margin: '2.5rem auto', textAlign: 'center', padding: '2rem' }}>
        <div
          style={{
            display: 'inline-flex',
            padding: '0.875rem',
            borderRadius: '50%',
            backgroundColor: 'var(--color-warning-bg)',
            color: 'var(--color-warning)',
            marginBottom: '1rem',
          }}
        >
          <AlertTriangle size={36} />
        </div>
        <h2 className="card-title" style={{ fontSize: '1.25rem', marginBottom: '0.5rem' }}>
          {t('reset_invalid_link_title')}
        </h2>
        <p className="card-subtitle" style={{ marginBottom: '1.5rem', lineHeight: '1.6' }}>
          {t('reset_invalid_link_desc')}
        </p>
        <button
          type="button"
          className="btn btn-primary btn-full"
          onClick={onNavigateHome}
        >
          <ArrowLeft size={16} />
          <span>{t('reset_btn_back_home')}</span>
        </button>
      </div>
    );
  }

  // Handle successful password reset view
  if (isSuccess) {
    return (
      <div className="card" style={{ maxWidth: '480px', margin: '2.5rem auto', textAlign: 'center', padding: '2rem' }}>
        <div
          style={{
            display: 'inline-flex',
            padding: '0.875rem',
            borderRadius: '50%',
            backgroundColor: 'var(--color-success-bg)',
            color: 'var(--color-success)',
            marginBottom: '1rem',
          }}
        >
          <CheckCircle2 size={36} />
        </div>
        <h2 className="card-title" style={{ fontSize: '1.25rem', marginBottom: '0.5rem', color: 'var(--color-success)' }}>
          {t('reset_success_title')}
        </h2>
        <p className="card-subtitle" style={{ marginBottom: '1.5rem', lineHeight: '1.6' }}>
          {successMessage || t('reset_success_desc')}
        </p>
        <button
          type="button"
          className="btn btn-primary btn-full"
          onClick={onSuccess}
        >
          <LogIn size={16} />
          <span>{t('reset_btn_login')}</span>
        </button>
      </div>
    );
  }

  // Handle form submission
  const handleSubmit = async (e) => {
    e.preventDefault();
    if (isSubmitting) return;

    setErrorMessage('');

    // Client-side minimum 8 characters validation
    if (!newPassword || newPassword.length < 8) {
      setErrorMessage(t('val_password_min_length'));
      return;
    }

    // Client-side password confirmation match
    if (newPassword !== confirmPassword) {
      setErrorMessage(t('val_passwords_not_match'));
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await authApi.confirmPasswordReset({
        token: token.trim(),
        newPassword,
        confirmPassword,
      });

      setIsSuccess(true);
      setSuccessMessage(res?.message || t('reset_success_desc'));
      setNewPassword('');
      setConfirmPassword('');
    } catch (err) {
      if (err.status === 400) {
        setErrorMessage(err.message || t('reset_invalid_link_desc'));
      } else if (err.status === 403) {
        setErrorMessage(t('reset_account_inactive'));
      } else if (err.status === 429) {
        setErrorMessage(t('reset_rate_limit_error'));
      } else {
        setErrorMessage(err.message || t('toast_save_error'));
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="card" style={{ maxWidth: '480px', margin: '2.5rem auto', padding: '2rem' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.875rem', marginBottom: '1.25rem' }}>
        <div
          style={{
            padding: '0.625rem',
            borderRadius: 'var(--radius-md)',
            backgroundColor: 'var(--color-primary-light)',
            color: 'var(--color-primary)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <KeyRound size={26} />
        </div>
        <div>
          <h2 className="card-title" style={{ marginBottom: '0.125rem' }}>{t('reset_title')}</h2>
          <p className="card-subtitle" style={{ marginBottom: 0 }}>{t('reset_subtitle')}</p>
        </div>
      </div>

      {errorMessage && (
        <AlertBanner
          type="danger"
          message={errorMessage}
          onDismiss={() => setErrorMessage('')}
        />
      )}

      <form onSubmit={handleSubmit} noValidate>
        {/* New Password */}
        <div className="form-group">
          <label className="form-label" htmlFor="new-password">
            <span>{t('reset_new_password')}</span>
          </label>
          <div className="input-with-button">
            <input
              id="new-password"
              type={showNewPassword ? 'text' : 'password'}
              className={`form-input ${errorMessage && newPassword.length > 0 && newPassword.length < 8 ? 'form-input-error' : ''}`}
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
          <label className="form-label" htmlFor="confirm-password">
            <span>{t('reset_confirm_password')}</span>
          </label>
          <div className="input-with-button">
            <input
              id="confirm-password"
              type={showConfirmPassword ? 'text' : 'password'}
              className={`form-input ${errorMessage && confirmPassword.length > 0 && newPassword !== confirmPassword ? 'form-input-error' : ''}`}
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

        {/* Submit & Cancel Buttons */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem', marginTop: '1.75rem' }}>
          <button
            type="submit"
            className="btn btn-primary btn-full"
            disabled={isSubmitting || !newPassword || !confirmPassword}
          >
            {isSubmitting ? (
              <>
                <RotateCw size={16} />
                <span>{t('reset_submitting')}</span>
              </>
            ) : (
              <span>{t('reset_btn_submit')}</span>
            )}
          </button>

          <button
            type="button"
            className="btn btn-outline btn-full"
            onClick={onNavigateHome}
            disabled={isSubmitting}
          >
            <span>{t('reset_btn_back_home')}</span>
          </button>
        </div>
      </form>
    </div>
  );
};
