import React, { useState, useEffect } from 'react';
import { useLocale } from '../../context/LocaleContext';
import { X, RotateCcw, AlertCircle, Check } from 'lucide-react';

export const RecordReversalModal = ({
  isOpen,
  onClose,
  onSubmit,
  repaymentEvents = [],
  preselectedEvent = null,
  month,
  year,
  isSubmitting = false,
}) => {
  const { t, digitPreference, formatDigits, formatQty } = useLocale();

  const defaultDate = `${year}-${String(month).padStart(2, '0')}-01`;
  const [targetId, setTargetId] = useState(preselectedEvent ? preselectedEvent.id : '');
  const [quantity, setQuantity] = useState(preselectedEvent ? String(preselectedEvent.quantity) : '');
  const [eventDate, setEventDate] = useState(defaultDate);
  const [notes, setNotes] = useState('');
  const [error, setError] = useState(null);
  const [isConfirming, setIsConfirming] = useState(false);

  useEffect(() => {
    if (preselectedEvent) {
      setTargetId(preselectedEvent.id);
      setQuantity(String(preselectedEvent.quantity));
    } else if (repaymentEvents.length > 0 && !targetId) {
      setTargetId(repaymentEvents[0].id);
      setQuantity(String(repaymentEvents[0].quantity));
    }
  }, [preselectedEvent, repaymentEvents, targetId]);

  if (!isOpen) return null;

  const currentRepayment = repaymentEvents.find((e) => Number(e.id) === Number(targetId));
  const unit = currentRepayment?.unit || 'kg';
  const commodity = currentRepayment?.commodity || 'rice';
  const maxDecimals = unit === 'ml' ? 0 : 3;
  const originalQty = currentRepayment?.quantity || 0;

  const handleValidate = () => {
    setError(null);

    // 1. Target ID
    if (!targetId) {
      setError(t('val_required'));
      return false;
    }

    // 2. Date
    if (!eventDate || !/^\d{4}-\d{2}-\d{2}$/.test(eventDate)) {
      setError(t('val_required'));
      return false;
    }
    const [y, m] = eventDate.split('-').map(Number);
    if (y !== Number(year) || m !== Number(month)) {
      setError(
        t('val_date_in_month', {
          month: formatDigits(month, digitPreference),
          year: formatDigits(year, digitPreference),
        })
      );
      return false;
    }

    // 3. Quantity
    const cleanQtyStr = String(quantity).trim();
    if (!cleanQtyStr) {
      setError(t('val_required'));
      return false;
    }
    const num = Number(cleanQtyStr);
    if (Number.isNaN(num) || num <= 0) {
      setError(t('val_positive_qty'));
      return false;
    }
    if (commodity === 'oil') {
      if (!Number.isInteger(num) || cleanQtyStr.includes('.')) {
        setError(t('val_oil_whole_ml'));
        return false;
      }
    } else {
      const parts = cleanQtyStr.split('.');
      if (parts[1] && parts[1].length > 3) {
        setError(t('val_dry_ration_decimals'));
        return false;
      }
    }

    if (num > originalQty) {
      setError(
        t('val_reversal_exceeds_target', {
          quantity: formatQty(originalQty, maxDecimals, digitPreference),
          unit,
        })
      );
      return false;
    }

    return true;
  };

  const handleProceedToConfirm = (e) => {
    e.preventDefault();
    if (handleValidate()) {
      setIsConfirming(true);
    }
  };

  const handleFinalSubmit = async () => {
    if (!handleValidate()) {
      setIsConfirming(false);
      return;
    }
    const payload = {
      event_date: eventDate,
      target_repayment_id: Number(targetId),
      quantity: Number(quantity),
      notes: notes.trim() || undefined,
    };
    try {
      await onSubmit(payload);
      onClose();
    } catch (err) {
      setError(err.message || 'Failed to record repayment reversal');
      setIsConfirming(false);
    }
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="reversal-modal-title">
      <div className="modal-content" style={{ maxWidth: '500px' }}>
        <div className="modal-header">
          <h3 id="reversal-modal-title" className="modal-title" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <RotateCcw size={20} style={{ color: '#b91c1c' }} />
            <span>{t('modal_reversal_title')}</span>
          </h3>
          <button type="button" className="modal-close-btn" onClick={onClose} disabled={isSubmitting}>
            <X size={18} />
          </button>
        </div>

        <p className="card-subtitle" style={{ marginBottom: '1.25rem' }}>
          {t('modal_reversal_desc')}
        </p>

        {error && (
          <div className="alert-banner alert-danger" style={{ marginBottom: '1rem' }}>
            <AlertCircle size={16} />
            <span>{error}</span>
          </div>
        )}

        {!isConfirming ? (
          <form onSubmit={handleProceedToConfirm}>
            {/* Target Repayment Event */}
            <div className="form-group">
              <label htmlFor="reversal-target-select" className="form-label">
                {t('form_target_repayment')}
              </label>
              <select
                id="reversal-target-select"
                className="select-input form-input"
                value={targetId}
                onChange={(e) => {
                  setTargetId(e.target.value);
                  const selected = repaymentEvents.find((ev) => Number(ev.id) === Number(e.target.value));
                  if (selected) {
                    setQuantity(String(selected.quantity));
                  }
                }}
                disabled={isSubmitting}
                required
              >
                {repaymentEvents.length === 0 ? (
                  <option value="">{t('inv_no_events')}</option>
                ) : (
                  repaymentEvents.map((ev) => (
                    <option key={ev.id} value={ev.id}>
                      #{ev.id} — {ev.event_date}: {t(`stock_${ev.commodity}`) || ev.commodity}{' '}
                      ({formatQty(ev.quantity, ev.unit === 'ml' ? 0 : 3, digitPreference)} {ev.unit}){' '}
                      to {ev.lender_or_recipient || '—'}
                    </option>
                  ))
                )}
              </select>
            </div>

            {currentRepayment && (
              <div
                style={{
                  backgroundColor: '#f8fafc',
                  padding: '0.6rem 0.75rem',
                  borderRadius: 'var(--radius-sm)',
                  border: '1px solid var(--color-card-border)',
                  marginBottom: '1rem',
                  fontSize: '0.8rem',
                  display: 'flex',
                  justifyContent: 'space-between',
                }}
              >
                <span>
                  <strong>Original Repayment:</strong>{' '}
                  {formatQty(originalQty, maxDecimals, digitPreference)} {unit}
                </span>
                <span>
                  <strong>Recipient:</strong> {currentRepayment.lender_or_recipient || '—'}
                </span>
              </div>
            )}

            {/* Quantity */}
            <div className="form-group">
              <label htmlFor="reversal-quantity" className="form-label">
                <span>{t('form_quantity')}</span>
                <span style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
                  ({unit})
                </span>
              </label>
              <input
                id="reversal-quantity"
                type="number"
                step={commodity === 'oil' ? '1' : '0.001'}
                min={commodity === 'oil' ? '1' : '0.001'}
                max={originalQty}
                className="form-input"
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                disabled={isSubmitting || !targetId}
                required
              />
            </div>

            {/* Date */}
            <div className="form-group">
              <label htmlFor="reversal-date" className="form-label">
                {t('form_date')}
              </label>
              <input
                id="reversal-date"
                type="date"
                className="form-input"
                value={eventDate}
                onChange={(e) => setEventDate(e.target.value)}
                disabled={isSubmitting}
                required
              />
            </div>

            {/* Notes */}
            <div className="form-group">
              <label htmlFor="reversal-notes" className="form-label">
                {t('form_notes')}
              </label>
              <textarea
                id="reversal-notes"
                className="form-input"
                rows={2}
                placeholder="Reason or correction notes for reversal..."
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                disabled={isSubmitting}
              />
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.75rem', marginTop: '1.5rem' }}>
              <button type="button" className="btn btn-outline" onClick={onClose} disabled={isSubmitting}>
                {t('btn_cancel')}
              </button>
              <button
                type="submit"
                className="btn btn-danger"
                disabled={isSubmitting || !targetId || repaymentEvents.length === 0}
              >
                {t('btn_confirm_submit')}
              </button>
            </div>
          </form>
        ) : (
          <div>
            <div
              style={{
                backgroundColor: 'var(--color-background)',
                padding: '1rem',
                borderRadius: 'var(--radius-md)',
                border: '1px solid var(--color-card-border)',
                marginBottom: '1.25rem',
                fontSize: '0.875rem',
              }}
            >
              <h4 style={{ fontWeight: 700, marginBottom: '0.5rem', color: '#b91c1c' }}>
                {t('form_confirm_title')}
              </h4>
              <p style={{ color: 'var(--color-text-muted)', marginBottom: '0.75rem', fontSize: '0.8rem' }}>
                {t('form_confirm_desc')}
              </p>
              <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                <li>
                  <strong>{t('form_target_repayment')}:</strong> #{targetId} ({t(`stock_${commodity}`)})
                </li>
                <li>
                  <strong>{t('form_quantity')}:</strong> {formatQty(quantity, maxDecimals, digitPreference)} {unit}
                </li>
                <li>
                  <strong>{t('form_date')}:</strong> {eventDate}
                </li>
                {notes && (
                  <li>
                    <strong>{t('form_notes')}:</strong> {notes}
                  </li>
                )}
              </ul>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.75rem' }}>
              <button
                type="button"
                className="btn btn-outline"
                onClick={() => setIsConfirming(false)}
                disabled={isSubmitting}
              >
                {t('btn_cancel')}
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={handleFinalSubmit}
                disabled={isSubmitting}
              >
                <Check size={16} />
                <span>{isSubmitting ? t('btn_submitting') : t('btn_confirm_submit')}</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
