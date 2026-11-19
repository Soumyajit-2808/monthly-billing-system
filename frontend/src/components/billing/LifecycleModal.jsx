import React, { useState, useEffect } from 'react';
import { useLocale } from '../../context/LocaleContext';
import { CheckCircle2, RotateCcw, Lock, AlertTriangle, X, Loader2 } from 'lucide-react';

export const LifecycleModal = ({
  isOpen,
  type, // 'submit' | 'retract' | 'finalize'
  onClose,
  onConfirm,
  isProcessing = false,
  month,
  year,
}) => {
  const { t, getMonthName, formatDigits } = useLocale();
  const [reason, setReason] = useState('');
  const [validationError, setValidationError] = useState(null);

  // Reset reason and validation error when modal opens or closes
  useEffect(() => {
    if (isOpen) {
      setReason('');
      setValidationError(null);
    }
  }, [isOpen, type]);

  if (!isOpen) return null;

  const monthName = getMonthName(month);

  const handleSubmit = (e) => {
    e.preventDefault();
    if (isProcessing) return;

    if (type === 'retract') {
      const trimmed = reason.trim();
      if (!trimmed) {
        setValidationError(t('error_retract_reason_required'));
        return;
      }
      onConfirm({ reason: trimmed });
    } else {
      onConfirm({});
    }
  };

  const getTitle = () => {
    if (type === 'submit') return t('lifecycle_submit_title');
    if (type === 'retract') return t('lifecycle_retract_title');
    return t('lifecycle_finalize_title');
  };

  const getIcon = () => {
    if (type === 'submit') {
      return <CheckCircle2 size={22} style={{ color: 'var(--color-primary)' }} />;
    }
    if (type === 'retract') {
      return <RotateCcw size={22} style={{ color: '#d97706' }} />;
    }
    return <Lock size={22} style={{ color: 'var(--color-danger)' }} />;
  };

  const getConfirmButtonClass = () => {
    if (type === 'submit') return 'btn btn-primary';
    if (type === 'retract') return 'btn btn-primary';
    return 'btn btn-danger';
  };

  const getConfirmButtonText = () => {
    if (isProcessing) {
      if (type === 'submit') return t('config_submitting');
      if (type === 'retract') return t('config_retracting');
      return t('config_finalizing');
    }
    if (type === 'submit') return t('lifecycle_btn_confirm_submit');
    if (type === 'retract') return t('lifecycle_btn_confirm_retract');
    return t('lifecycle_btn_confirm_finalize');
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="lifecycle-modal-title"
    >
      <div className="modal-content" style={{ maxWidth: '480px' }}>
        {/* Modal Header */}
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.625rem' }}>
            {getIcon()}
            <h3
              id="lifecycle-modal-title"
              className="modal-title"
              style={{
                fontSize: '1.125rem',
                color: type === 'finalize' ? 'var(--color-danger)' : 'var(--color-text-main)',
              }}
            >
              {getTitle()}
            </h3>
          </div>
          <button
            type="button"
            className="modal-close-btn"
            onClick={onClose}
            disabled={isProcessing}
            aria-label="Close dialog"
          >
            <X size={18} />
          </button>
        </div>

        {/* Modal Body Form */}
        <form onSubmit={handleSubmit}>
          <div style={{ marginBottom: '1.25rem' }}>
            {/* Target Month Pill */}
            <div
              style={{
                padding: '0.625rem 0.875rem',
                backgroundColor: '#f8fafc',
                border: '1px solid var(--color-card-border)',
                borderRadius: 'var(--radius-md)',
                marginBottom: '1rem',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
              }}
            >
              <span style={{ fontSize: '0.875rem', fontWeight: 600, color: 'var(--color-text-muted)' }}>
                {t('config_month')}:
              </span>
              <strong style={{ fontSize: '1rem', color: 'var(--color-text-main)' }}>
                {monthName} {formatDigits(year)}
              </strong>
            </div>

            {/* Description & Specific Controls per Lifecycle State */}
            {type === 'submit' && (
              <p style={{ fontSize: '0.9375rem', color: 'var(--color-text-main)', lineHeight: '1.5' }}>
                {t('lifecycle_submit_desc', { month: monthName, year: formatDigits(year) })}
              </p>
            )}

            {type === 'retract' && (
              <div>
                <p style={{ fontSize: '0.9375rem', color: 'var(--color-text-main)', marginBottom: '0.875rem', lineHeight: '1.5' }}>
                  {t('lifecycle_retract_desc')}
                </p>

                <label
                  htmlFor="retract-reason-input"
                  style={{
                    display: 'block',
                    fontSize: '0.8125rem',
                    fontWeight: 600,
                    color: 'var(--color-text-main)',
                    marginBottom: '0.375rem',
                  }}
                >
                  {t('lifecycle_retract_reason_label')}
                </label>
                <textarea
                  id="retract-reason-input"
                  rows={3}
                  className="select-input"
                  style={{
                    width: '100%',
                    padding: '0.5rem 0.75rem',
                    fontFamily: 'inherit',
                    fontSize: '0.875rem',
                    resize: 'vertical',
                    borderColor: validationError ? 'var(--color-danger)' : undefined,
                  }}
                  placeholder={t('lifecycle_retract_reason_placeholder')}
                  value={reason}
                  onChange={(e) => {
                    setReason(e.target.value);
                    if (validationError) setValidationError(null);
                  }}
                  disabled={isProcessing}
                  autoFocus
                />
                {validationError && (
                  <p style={{ fontSize: '0.75rem', color: 'var(--color-danger)', marginTop: '0.25rem' }}>
                    {validationError}
                  </p>
                )}
              </div>
            )}

            {type === 'finalize' && (
              <div>
                <div
                  style={{
                    padding: '0.75rem 1rem',
                    backgroundColor: 'var(--color-danger-bg)',
                    border: '1px solid var(--color-danger-border)',
                    borderRadius: 'var(--radius-md)',
                    marginBottom: '0.875rem',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.5rem',
                  }}
                >
                  <AlertTriangle size={18} style={{ color: 'var(--color-danger)', flexShrink: 0 }} />
                  <strong style={{ fontSize: '0.875rem', color: '#991b1b' }}>
                    {t('lifecycle_finalize_warning')}
                  </strong>
                </div>
                <p style={{ fontSize: '0.9375rem', color: 'var(--color-text-main)', lineHeight: '1.5' }}>
                  {t('lifecycle_finalize_desc', { month: monthName, year: formatDigits(year) })}
                </p>
              </div>
            )}
          </div>

          {/* Modal Footer Actions */}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.75rem' }}>
            <button
              type="button"
              className="btn btn-outline"
              onClick={onClose}
              disabled={isProcessing}
            >
              {t('lifecycle_btn_cancel')}
            </button>
            <button
              type="submit"
              className={getConfirmButtonClass()}
              disabled={isProcessing}
            >
              {isProcessing && <Loader2 size={15} className="animate-spin" />}
              <span>{getConfirmButtonText()}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
