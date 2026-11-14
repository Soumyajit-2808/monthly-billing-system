import React from 'react';
import { MONTH_NAMES } from '../../utils/calendar';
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
  if (!isOpen) return null;

  const monthName = MONTH_NAMES[month - 1] || `Month ${month}`;

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="delete-modal-title">
      <div className="modal-content" style={{ maxWidth: '440px' }}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <AlertTriangle size={20} style={{ color: 'var(--color-danger)' }} />
            <h3 id="delete-modal-title" className="modal-title" style={{ color: 'var(--color-danger)', fontSize: '1.125rem' }}>
              Confirm Month Deletion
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
            Are you sure you want to permanently delete the billing records for:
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
              {monthName} {year}
            </strong>
            <span style={{ fontSize: '0.8125rem', color: '#991b1b' }}>
              {dailyRecordCount > 0 ? `${dailyRecordCount} daily records will be deleted` : 'All associated daily records will be deleted'}
            </span>
          </div>

          <p style={{ fontSize: '0.8125rem', color: 'var(--color-text-muted)' }}>
            <strong>Warning:</strong> This action cannot be undone. All headcounts, received stock entries, and billing summaries for this month will be removed from your database.
          </p>
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.75rem' }}>
          <button
            type="button"
            className="btn btn-outline"
            onClick={onClose}
            disabled={isDeleting}
          >
            Cancel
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
                <span>Deleting...</span>
              </>
            ) : (
              <>
                <Trash2 size={16} />
                <span>Delete Month</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
