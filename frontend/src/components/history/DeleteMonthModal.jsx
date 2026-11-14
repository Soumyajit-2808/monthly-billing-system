import React from 'react';
import { useLocale } from '../../context/LocaleContext';
import { AlertTriangle, Trash2, X, Loader2 } from 'lucide-react';

export const DeleteMonthModal = ({
  isOpen,
  onClose,
  month,
  year,
  dailyRecordCount = 0,
  onConfirmDelete,
  isDeleting = false,
}) => {
  const { t, formatDigits, getMonthName } = useLocale();

  if (!isOpen) return null;

  const monthName = getMonthName(month);

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="delete-modal-title">
      <div className="modal-content" style={{ maxWidth: '440px' }}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <AlertTriangle size={20} style={{ color: 'var(--color-danger)' }} />
            <h3 id="delete-modal-title" className="modal-title" style={{ color: 'var(--color-danger)', fontSize: '1.125rem' }}>
              {t('delete_modal_title')}
            </h3>
          </div>
          <button
            type="button"
            className="modal-close-btn"
            onClick={onClose}
            disabled={isDeleting}
            aria-label="Close dialog"
          >
            <X size={18} />
          </button>
        </div>

        <div style={{ marginBottom: '1.25rem' }}>
          <p style={{ fontSize: '0.9375rem', marginBottom: '0.75rem', color: 'var(--color-text-main)' }}>
            {t('delete_modal_desc', { month: monthName, year: formatDigits(year) })}
          </p>
          <div
            style={{
              padding: '0.75rem 1rem',
              backgroundColor: 'var(--color-danger-bg)',
              border: '1px solid var(--color-danger-border)',
              borderRadius: 'var(--radius-md)',
              marginBottom: '1rem',
            }}
          >
            <strong style={{ fontSize: '1.125rem', color: '#991b1b', display: 'block' }}>
              {monthName} {formatDigits(year)}
            </strong>
            <span style={{ fontSize: '0.8125rem', color: '#991b1b' }}>
              {dailyRecordCount > 0
                ? `${formatDigits(dailyRecordCount)} ${t('table_working_days')}`
                : t('delete_modal_warning')}
            </span>
          </div>

          <p style={{ fontSize: '0.8125rem', color: 'var(--color-text-muted)' }}>
            <strong>{t('delete_modal_warning')}</strong>
          </p>
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.75rem' }}>
          <button
            type="button"
            className="btn btn-outline"
            onClick={onClose}
            disabled={isDeleting}
          >
            {t('delete_modal_btn_cancel')}
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={onConfirmDelete}
            disabled={isDeleting}
            style={{ minWidth: '130px' }}
          >
            {isDeleting ? (
              <>
                <Loader2 size={16} className="animate-spin" />
                <span>{t('delete_modal_deleting')}</span>
              </>
            ) : (
              <>
                <Trash2 size={16} />
                <span>{t('delete_modal_btn_confirm')}</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
