import React, { useState, useEffect } from 'react';
import { useAuth } from '../../context/AuthContext';
import { useLocale } from '../../context/LocaleContext';
import { authApi } from '../../api/auth.api';
import { AlertBanner } from '../layout/AlertBanner';
import { toEnglishDigits } from '../../utils/formatters';
import { X, Eye, EyeOff, Mail, KeyRound, RotateCw } from 'lucide-react';

export const AuthModal = ({ isOpen, onClose, initialMode = 'login' }) => {
  const { login } = useAuth();
  const { t, formatDigits } = useLocale();
  const [mode, setMode] = useState(initialMode); // 'login' | 'register' | 'verify_otp'

  // Form Fields
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [otp, setOtp] = useState('');

  // UI States
  const [showPassword, setShowPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [successMessage, setSuccessMessage] = useState('');
  const [resendCooldown, setResendCooldown] = useState(0);
  const [otpWasSent, setOtpWasSent] = useState(false);
  const [unverifiedEmailPrompt, setUnverifiedEmailPrompt] = useState(false);

  // Reset state when modal opens or initialMode changes
  useEffect(() => {
    if (isOpen) {
      setMode(initialMode);
      setErrorMessage('');
      setSuccessMessage('');
      setShowPassword(false);
      setOtpWasSent(false);
      setUnverifiedEmailPrompt(false);
    }
  }, [isOpen, initialMode]);

  // Resend cooldown timer
  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = setInterval(() => {
      setResendCooldown((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [resendCooldown]);

  if (!isOpen) return null;

  const handleClose = () => {
    setErrorMessage('');
    setSuccessMessage('');
    onClose();
  };

  // Switch tabs
  const handleTabSwitch = (newMode) => {
    setMode(newMode);
    setErrorMessage('');
    setSuccessMessage('');
    if (newMode !== 'verify_otp') {
      setOtpWasSent(false);
    }
    setUnverifiedEmailPrompt(false);
  };

  // 1. Handle Login
  const handleLogin = async (e) => {
    e.preventDefault();
    setErrorMessage('');
    setSuccessMessage('');

    if (!email.trim() || !password) {
      setErrorMessage(t('val_required'));
      return;
    }

    setIsLoading(true);
    try {
      const res = await authApi.login({
        email: email.trim(),
        password,
      });

      if (res && res.token && res.user) {
        login(res.token, res.user);
        handleClose();
      } else {
        setErrorMessage(res.message || 'Login failed.');
      }
    } catch (err) {
      if (err.status === 403 && (err.data?.code === 'EMAIL_NOT_VERIFIED' || err.message?.toLowerCase().includes('verify'))) {
        setUnverifiedEmailPrompt(true);
        setErrorMessage(
          t('auth_unverified_login_prompt')
        );
      } else {
        setUnverifiedEmailPrompt(false);
        setErrorMessage(err.message || 'Invalid email or password.');
      }
    } finally {
      setIsLoading(false);
    }
  };

  // 2. Handle Registration
  const handleRegister = async (e) => {
    e.preventDefault();
    setErrorMessage('');
    setSuccessMessage('');

    if (!name.trim()) {
      setErrorMessage(t('val_required'));
      return;
    }
    const cleanEmail = email.trim();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setErrorMessage(t('val_email_invalid'));
      return;
    }
    if (password.length < 8) {
      setErrorMessage(t('val_password_min_length'));
      return;
    }
    if (password !== confirmPassword) {
      setErrorMessage(t('val_passwords_not_match'));
      return;
    }

    setIsLoading(true);
    try {
      const res = await authApi.register({
        name: name.trim(),
        email: cleanEmail,
        password,
      });

      setSuccessMessage(
        res.message || 'Registration successful! Enter the 6-digit OTP to verify your email.'
      );
      setOtpWasSent(true);
      setUnverifiedEmailPrompt(false);
      setMode('verify_otp');
      setResendCooldown(60);
    } catch (err) {
      if (err.status === 409 && err.data?.code === 'EMAIL_UNVERIFIED') {
        setUnverifiedEmailPrompt(true);
        setErrorMessage(err.message || t('auth_unverified_register_prompt'));
      } else {
        setUnverifiedEmailPrompt(false);
        setErrorMessage(err.message || 'Registration failed. Email may already be in use.');
      }
    } finally {
      setIsLoading(false);
    }
  };

  // 3. Handle OTP Verification
  const handleVerifyOtp = async (e) => {
    e.preventDefault();
    setErrorMessage('');
    setSuccessMessage('');

    const cleanOtp = toEnglishDigits(otp).trim();
    if (!cleanOtp || cleanOtp.length !== 6 || !/^\d{6}$/.test(cleanOtp)) {
      setErrorMessage(t('val_otp_invalid_format'));
      return;
    }

    setIsLoading(true);
    try {
      const res = await authApi.verifyEmail({
        email: email.trim(),
        otp: cleanOtp,
      });

      setSuccessMessage(res.message || 'Email verified successfully! You can now log in.');
      setMode('login');
      setOtp('');
    } catch (err) {
      setErrorMessage(err.message || 'OTP verification failed. Check the code and try again.');
    } finally {
      setIsLoading(false);
    }
  };

  // 4. Handle Resend OTP
  const handleResendOtp = async () => {
    if (resendCooldown > 0 || isLoading) return;
    setErrorMessage('');
    setSuccessMessage('');

    const cleanEmail = email.trim();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setErrorMessage(t('val_email_invalid'));
      return;
    }

    setIsLoading(true);
    try {
      const res = await authApi.resendVerification({ email: cleanEmail });
      setSuccessMessage(res.message || 'A new verification OTP has been sent.');
      setOtpWasSent(true);
      setResendCooldown(60);
    } catch (err) {
      if (err.status === 429 && err.data?.remainingSeconds) {
        setResendCooldown(err.data.remainingSeconds);
        setErrorMessage(
          t('val_otp_cooldown', { seconds: formatDigits(err.data.remainingSeconds) })
        );
      } else {
        setErrorMessage(err.message || 'Failed to resend OTP.');
      }
    } finally {
      setIsLoading(false);
    }
  };

  const handleOtpChange = (e) => {
    const raw = e.target.value;
    const normalized = toEnglishDigits(raw).replace(/\D/g, '').slice(0, 6);
    setOtp(normalized);
  };

  return (
    <div className="modal-backdrop" onClick={handleClose}>
      <div className="modal-content" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2 className="modal-title">
            {mode === 'login' && t('auth_login_title')}
            {mode === 'register' && t('auth_register_title')}
            {mode === 'verify_otp' && t('auth_otp_title')}
          </h2>
          <button
            type="button"
            className="modal-close-btn"
            onClick={handleClose}
            aria-label="Close dialog"
          >
            <X size={20} />
          </button>
        </div>

        {mode !== 'verify_otp' && (
          <div className="auth-tabs">
            <button
              type="button"
              className={`auth-tab-btn ${mode === 'login' ? 'active' : ''}`}
              onClick={() => handleTabSwitch('login')}
            >
              {t('nav_login')}
            </button>
            <button
              type="button"
              className={`auth-tab-btn ${mode === 'register' ? 'active' : ''}`}
              onClick={() => handleTabSwitch('register')}
            >
              {t('auth_btn_register')}
            </button>
          </div>
        )}

        {errorMessage && (
          <AlertBanner type="danger" message={errorMessage} onDismiss={() => setErrorMessage('')} />
        )}

        {successMessage && (
          <AlertBanner type="info" message={successMessage} onDismiss={() => setSuccessMessage('')} />
        )}

        {/* LOGIN FORM */}
        {mode === 'login' && (
          <form onSubmit={handleLogin}>
            <div className="form-group">
              <label className="form-label" htmlFor="login-email">
                {t('auth_email')}
              </label>
              <div className="input-with-button">
                <input
                  id="login-email"
                  type="email"
                  className="form-input"
                  placeholder="worker@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  disabled={isLoading}
                  required
                />
              </div>
            </div>

            <div className="form-group">
              <label className="form-label" htmlFor="login-password">
                {t('auth_password')}
              </label>
              <div className="input-with-button">
                <input
                  id="login-password"
                  type={showPassword ? 'text' : 'password'}
                  className="form-input"
                  placeholder="••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={isLoading}
                  required
                />
                <button
                  type="button"
                  className="input-addon-btn"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? t('auth_password_hide') : t('auth_password_show')}
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>

            {unverifiedEmailPrompt && (
              <div style={{ marginBottom: '1rem' }}>
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  style={{ width: '100%' }}
                  onClick={() => handleTabSwitch('verify_otp')}
                >
                  <KeyRound size={14} />
                  <span>{t('auth_btn_go_to_verify')}</span>
                </button>
              </div>
            )}

            <button
              type="submit"
              className="btn btn-primary"
              style={{ width: '100%', marginTop: '0.5rem' }}
              disabled={isLoading}
            >
              {isLoading ? t('loading') : t('auth_btn_login')}
            </button>

            <div style={{ textAlign: 'center', marginTop: '1rem', fontSize: '0.875rem' }}>
              <button
                type="button"
                style={{ background: 'none', border: 'none', color: 'var(--color-primary)', fontWeight: 600, cursor: 'pointer' }}
                onClick={() => handleTabSwitch('register')}
              >
                {t('auth_switch_to_register')}
              </button>
            </div>
          </form>
        )}

        {/* REGISTER FORM */}
        {mode === 'register' && (
          <form onSubmit={handleRegister}>
            <div className="form-group">
              <label className="form-label" htmlFor="register-name">
                {t('auth_name')}
              </label>
              <input
                id="register-name"
                type="text"
                className="form-input"
                placeholder="e.g. Synthetic Worker"
                value={name}
                onChange={(e) => setName(e.target.value)}
                disabled={isLoading}
                required
              />
            </div>

            <div className="form-group">
              <label className="form-label" htmlFor="register-email">
                {t('auth_email')}
              </label>
              <input
                id="register-email"
                type="email"
                className="form-input"
                placeholder="worker@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                disabled={isLoading}
                required
              />
            </div>

            <div className="form-group">
              <label className="form-label" htmlFor="register-password">
                {t('auth_password')}
              </label>
              <div className="input-with-button">
                <input
                  id="register-password"
                  type={showPassword ? 'text' : 'password'}
                  className="form-input"
                  placeholder="Minimum 8 characters"
                  minLength={8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={isLoading}
                  required
                />
                <button
                  type="button"
                  className="input-addon-btn"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? t('auth_password_hide') : t('auth_password_show')}
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>

            <div className="form-group">
              <label className="form-label" htmlFor="register-confirm-password">
                {t('auth_password')}
              </label>
              <div className="input-with-button">
                <input
                  id="register-confirm-password"
                  type={showPassword ? 'text' : 'password'}
                  className="form-input"
                  placeholder="Re-enter password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  disabled={isLoading}
                  required
                />
              </div>
            </div>

            {unverifiedEmailPrompt && (
              <div style={{ marginBottom: '1rem' }}>
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  style={{ width: '100%' }}
                  onClick={() => handleTabSwitch('verify_otp')}
                >
                  <KeyRound size={14} />
                  <span>{t('auth_btn_go_to_verify')}</span>
                </button>
              </div>
            )}

            <button
              type="submit"
              className="btn btn-primary"
              style={{ width: '100%', marginTop: '0.5rem' }}
              disabled={isLoading}
            >
              {isLoading ? t('loading') : t('auth_btn_register')}
            </button>

            <div style={{ textAlign: 'center', marginTop: '1rem', fontSize: '0.875rem' }}>
              <button
                type="button"
                style={{ background: 'none', border: 'none', color: 'var(--color-primary)', fontWeight: 600, cursor: 'pointer' }}
                onClick={() => handleTabSwitch('login')}
              >
                {t('auth_switch_to_login')}
              </button>
            </div>
          </form>
        )}

        {/* VERIFY OTP FORM */}
        {mode === 'verify_otp' && (
          <form onSubmit={handleVerifyOtp}>
            <div style={{ textAlign: 'center', marginBottom: '1.25rem' }}>
              <div style={{
                width: 48,
                height: 48,
                borderRadius: '50%',
                backgroundColor: 'var(--color-primary-light)',
                color: 'var(--color-primary)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                margin: '0 auto 0.75rem auto'
              }}>
                <Mail size={24} />
              </div>
              <p style={{ fontSize: '0.875rem', color: 'var(--color-text-muted)' }}>
                {otpWasSent
                  ? t('auth_otp_sent_to', { email: email || 'your email' })
                  : t('auth_otp_enter_or_resend', { email: email || 'your email' })}
              </p>
            </div>

            <div className="form-group">
              <label className="form-label" htmlFor="otp-email">
                {t('auth_email')}
              </label>
              <input
                id="otp-email"
                type="email"
                className="form-input"
                placeholder="worker@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                disabled={isLoading}
                required
              />
            </div>

            <div className="form-group">
              <label className="form-label" htmlFor="otp-code" style={{ justifyContent: 'center' }}>
                {t('auth_otp_code')}
              </label>
              <input
                id="otp-code"
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={6}
                className="form-input otp-input"
                placeholder={formatDigits('000000')}
                value={formatDigits(otp)}
                onChange={handleOtpChange}
                disabled={isLoading}
                autoFocus
                required
              />
            </div>

            <button
              type="submit"
              className="btn btn-primary"
              style={{ width: '100%', marginTop: '0.5rem' }}
              disabled={isLoading || otp.length !== 6}
            >
              {isLoading ? t('loading') : t('auth_btn_verify')}
            </button>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '1.25rem', fontSize: '0.875rem' }}>
              <button
                type="button"
                style={{ background: 'none', border: 'none', color: 'var(--color-text-muted)', cursor: 'pointer' }}
                onClick={() => handleTabSwitch('login')}
              >
                {t('auth_switch_to_login')}
              </button>

              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={handleResendOtp}
                disabled={isLoading || resendCooldown > 0}
              >
                <RotateCw size={13} />
                <span>
                  {resendCooldown > 0 ? `${t('auth_btn_resend_otp')} (${formatDigits(resendCooldown)}s)` : t('auth_btn_resend_otp')}
                </span>
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
