import React, { useState, useEffect } from 'react';
import { useLocale } from '../../context/LocaleContext';
import { X, CornerDownRight, AlertCircle, Check } from 'lucide-react';

export const RecordRepaymentModal = ({
  isOpen,
  onClose,
  onSubmit,
  liabilities = [],
  preselectedLiability = null,
  month,
  year,
  isSubmitting = false,
}) => {
  const { t, digitPreference, formatDigits, formatQty } = useLocale();

  const defaultDate = `${year}-${String(month).padStart(2, '0')}-01`;
  const [selectedLiabilityId, setSelectedLiabilityId] = useState(
    preselectedLiability ? preselectedLiability.borrowing_event_id : ''
  );
  const [quantity, setQuantity] = useState('');
  const [eventDate, setEventDate] = useState(defaultDate);
  const [recipient, setRecipient] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState(null);
  const [isConfirming, setIsConfirming] = useState(false);

  // Filter liabilities to active/repayable ones
  const repayableLiabilities = liabilities.filter(
    (l) => l.outstanding_balance !== null && l.outstanding_balance > 0
  );

  useEffect(() => {
    if (preselectedLiability) {
      setSelectedLiabilityId(preselectedLiability.borrowing_event_id);
      setRecipient(preselectedLiability.lender || '');
    } else if (repayableLiabilities.length > 0 && !selectedLiabilityId) {
      setSelectedLiabilityId(repayableLiabilities[0].borrowing_event_id);
      setRecipient(repayableLiabilities[0].lender || '');
    }
  }, [preselectedLiability, repayableLiabilities, selectedLiabilityId]);

  if (!isOpen) return null;

  const currentLiability = liabilities.find(
    (l) => Number(l.borrowing_event_id) === Number(selectedLiabilityId)
  );

  const unit = currentLiability?.unit || 'kg';
  const commodity = currentLiability?.commodity || 'rice';
  const maxDecimals = unit === 'ml' ? 0 : 3;
  const balance = currentLiability?.outstanding_balance || 0;

  const handleValidate = () => {
    setError(null);

    // 1. Target liability
    if (!selectedLiabilityId) {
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

    if (num > balance) {
      setError(
        t('val_repay_exceeds_balance', {
          balance: formatQty(balance, maxDecimals, digitPreference),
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
      borrowing_event_id: Number(selectedLiabilityId),
      quantity: Number(quantity),
      recipient: recipient.trim() || undefined,
      notes: notes.trim() || undefined,
    };
    try {
      await onSubmit(payload);
      onClose();
    } catch (err) {
      setError(err.message || 'Failed to record borrowed repayment');
      setIsConfirming(false);
    }
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="repay-modal-title">
      <div className="modal-content" style={{ maxWidth: '520px' }}>
        <div className="modal-header">
          <h3 id="repay-modal-title" className="modal-title" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <CornerDownRight size={20} style={{ color: '#059669' }} />
            <span>{t('modal_repay_title')}</span>
          </h3>
          <button type="button" className="modal-close-btn" onClick={onClose} disabled={isSubmitting}>
            <X size={18} />
          </button>
        </div>

        <p className="card-subtitle" style={{ marginBottom: '1.25rem' }}>
          {t('modal_repay_desc')}
        </p>

        {error && (
          <div className="alert-banner alert-danger" style={{ marginBottom: '1rem' }}>
            <AlertCircle size={16} />
            <span>{error}</span>
          </div>
        )}

        {!isConfirming ? (
          <form onSubmit={handleProceedToConfirm}>
            {/* Target Borrowing Liability */}
            <div className="form-group">
              <label htmlFor="repay-liability-select" className="form-label">
                {t('form_target_liability')}
              </label>
              <select
                id="repay-liability-select"
                className="select-input form-input"
                value={selectedLiabilityId}
                onChange={(e) => {
                  setSelectedLiabilityId(e.target.value);
                  const selected = liabilities.find(
                    (l) => Number(l.borrowing_event_id) === Number(e.target.value)
                  );
                  if (selected) {
                    setRecipient(selected.lender || '');
                  }
                }}
                disabled={isSubmitting}
                required
              >
                {repayableLiabilities.length === 0 ? (
                  <option value="">{t('inv_no_liabilities')}</option>
                ) : (
                  repayableLiabilities.map((l) => (
                    <option key={l.borrowing_event_id} value={l.borrowing_event_id}>
                      #{l.borrowing_event_id} — {t(`stock_${l.commodity}`) || l.commodity}:{' '}
                      {formatQty(l.outstanding_balance, l.unit === 'ml' ? 0 : 3, digitPreference)} {l.unit}{' '}
                      ({l.lender || '—'})
                    </option>
                  ))
                )}
              </select>
            </div>

            {currentLiability && (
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
                  <strong>{t('inv_th_balance')}:</strong>{' '}
                  {formatQty(balance, maxDecimals, digitPreference)} {unit}
                </span>
                <span>
                  <strong>{t('inv_th_lender')}:</strong> {currentLiability.lender || '—'}
                </span>
              </div>
            )}

            {/* Quantity */}
            <div className="form-group">
              <label htmlFor="repay-quantity" className="form-label">
                <span>{t('form_quantity')}</span>
                <span style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
                  ({unit})
                </span>
              </label>
              <div style={{ display: 'flex', gap: '0.5rem' }}>
                <input
                  id="repay-quantity"
                  type="number"
                  step={commodity === 'oil' ? '1' : '0.001'}
                  min={commodity === 'oil' ? '1' : '0.001'}
                  max={balance}
                  className="form-input"
                  placeholder={commodity === 'oil' ? '1000' : '10.000'}
                  value={quantity}
                  onChange={(e) => setQuantity(e.target.value)}
                  disabled={isSubmitting || !selectedLiabilityId}
                  required
                />
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  onClick={() => setQuantity(String(balance))}
                  disabled={isSubmitting || !balance}
                  title="Pay full remaining balance"
                >
                  Max
                </button>
              </div>
            </div>

            {/* Repayment Date */}
            <div className="form-group">
              <label htmlFor="repay-date" className="form-label">
                {t('form_date')}
              </label>
              <input
                id="repay-date"
                type="date"
                className="form-input"
                value={eventDate}
                onChange={(e) => setEventDate(e.target.value)}
                disabled={isSubmitting}
                required
              />
            </div>

            {/* Recipient */}
            <div className="form-group">
              <label htmlFor="repay-recipient" className="form-label">
                {t('form_recipient')}
              </label>
              <input
                id="repay-recipient"
                type="text"
                className="form-input"
                placeholder="Centre or official receiving repayment"
                value={recipient}
                onChange={(e) => setRecipient(e.target.value)}
                disabled={isSubmitting}
              />
            </div>

            {/* Notes */}
            <div className="form-group">
              <label htmlFor="repay-notes" className="form-label">
                {t('form_notes')}
              </label>
              <textarea
                id="repay-notes"
                className="form-input"
                rows={2}
                placeholder="Optional repayment notes..."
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
                className="btn btn-primary"
                disabled={isSubmitting || !selectedLiabilityId || repayableLiabilities.length === 0}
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
              <h4 style={{ fontWeight: 700, marginBottom: '0.5rem', color: '#059669' }}>
                {t('form_confirm_title')}
              </h4>
              <p style={{ color: 'var(--color-text-muted)', marginBottom: '0.75rem', fontSize: '0.8rem' }}>
                {t('form_confirm_desc')}
              </p>
              <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                <li>
                  <strong>{t('form_target_liability')}:</strong> #{selectedLiabilityId} ({t(`stock_${commodity}`)})
                </li>
                <li>
                  <strong>{t('form_quantity')}:</strong> {formatQty(quantity, maxDecimals, digitPreference)} {unit}
                </li>
                <li>
                  <strong>{t('form_date')}:</strong> {eventDate}
                </li>
                {recipient && (
                  <li>
                    <strong>{t('form_recipient')}:</strong> {recipient}
                  </li>
                )}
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
                className="btn btn-primary"
                onClick={handleFinalSubmit}
                disabled={isSubmitting}
                style={{ backgroundColor: '#059669', borderColor: '#059669' }}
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
