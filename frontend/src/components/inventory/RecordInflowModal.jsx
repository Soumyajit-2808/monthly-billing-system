import React, { useState } from 'react';
import { useLocale } from '../../context/LocaleContext';
import { X, ArrowDownRight, AlertCircle, Check } from 'lucide-react';

const COMMODITIES = [
  { key: 'rice', labelKey: 'stock_rice', unit: 'kg', maxDecimals: 3 },
  { key: 'dal', labelKey: 'stock_dal', unit: 'kg', maxDecimals: 3 },
  { key: 'oil', labelKey: 'stock_oil', unit: 'ml', maxDecimals: 0 },
  { key: 'salt', labelKey: 'stock_salt', unit: 'kg', maxDecimals: 3 },
];

export const RecordInflowModal = ({
  isOpen,
  onClose,
  onSubmit,
  month,
  year,
  isSubmitting = false,
}) => {
  const { t, digitPreference, formatDigits, formatQty } = useLocale();

  const defaultDate = `${year}-${String(month).padStart(2, '0')}-01`;
  const [commodity, setCommodity] = useState('rice');
  const [quantity, setQuantity] = useState('');
  const [eventDate, setEventDate] = useState(defaultDate);
  const [lender, setLender] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState(null);
  const [isConfirming, setIsConfirming] = useState(false);

  if (!isOpen) return null;

  const currentCommodityConfig = COMMODITIES.find((c) => c.key === commodity) || COMMODITIES[0];
  const unit = currentCommodityConfig.unit;

  const handleValidate = () => {
    setError(null);

    // 1. Date Validation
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

    // 2. Quantity Validation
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

    // 3. Lender Validation
    if (!lender || lender.trim().length === 0) {
      setError(t('val_lender_required'));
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
      commodity,
      quantity: Number(quantity),
      unit,
      lender: lender.trim(),
      notes: notes.trim() || undefined,
    };
    try {
      await onSubmit(payload);
      onClose();
    } catch (err) {
      setError(err.message || 'Failed to record borrowed inflow');
      setIsConfirming(false);
    }
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="inflow-modal-title">
      <div className="modal-content" style={{ maxWidth: '500px' }}>
        <div className="modal-header">
          <h3 id="inflow-modal-title" className="modal-title" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <ArrowDownRight size={20} style={{ color: 'var(--color-primary)' }} />
            <span>{t('modal_inflow_title')}</span>
          </h3>
          <button type="button" className="modal-close-btn" onClick={onClose} disabled={isSubmitting}>
            <X size={18} />
          </button>
        </div>

        <p className="card-subtitle" style={{ marginBottom: '1.25rem' }}>
          {t('modal_inflow_desc')}
        </p>

        {error && (
          <div className="alert-banner alert-danger" style={{ marginBottom: '1rem' }}>
            <AlertCircle size={16} />
            <span>{error}</span>
          </div>
        )}

        {!isConfirming ? (
          <form onSubmit={handleProceedToConfirm}>
            {/* Commodity */}
            <div className="form-group">
              <label htmlFor="inflow-commodity" className="form-label">
                {t('form_commodity')}
              </label>
              <select
                id="inflow-commodity"
                className="select-input form-input"
                value={commodity}
                onChange={(e) => {
                  setCommodity(e.target.value);
                  setQuantity('');
                }}
                disabled={isSubmitting}
              >
                {COMMODITIES.map((c) => (
                  <option key={c.key} value={c.key}>
                    {t(c.labelKey)} ({c.unit})
                  </option>
                ))}
              </select>
            </div>

            {/* Quantity */}
            <div className="form-group">
              <label htmlFor="inflow-quantity" className="form-label">
                <span>{t('form_quantity')}</span>
                <span style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
                  ({unit})
                </span>
              </label>
              <input
                id="inflow-quantity"
                type="number"
                step={commodity === 'oil' ? '1' : '0.001'}
                min={commodity === 'oil' ? '1' : '0.001'}
                className="form-input"
                placeholder={commodity === 'oil' ? '5000' : '25.000'}
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                disabled={isSubmitting}
                required
              />
              <span className="form-hint">
                {commodity === 'oil' ? t('val_oil_whole_ml') : t('val_dry_ration_decimals')}
              </span>
            </div>

            {/* Date */}
            <div className="form-group">
              <label htmlFor="inflow-date" className="form-label">
                {t('form_date')}
              </label>
              <input
                id="inflow-date"
                type="date"
                className="form-input"
                value={eventDate}
                onChange={(e) => setEventDate(e.target.value)}
                disabled={isSubmitting}
                required
              />
            </div>

            {/* Lender */}
            <div className="form-group">
              <label htmlFor="inflow-lender" className="form-label">
                {t('form_lender')}
              </label>
              <input
                id="inflow-lender"
                type="text"
                className="form-input"
                placeholder="e.g., AWC 235 / Supervisor"
                value={lender}
                onChange={(e) => setLender(e.target.value)}
                disabled={isSubmitting}
                required
              />
            </div>

            {/* Notes */}
            <div className="form-group">
              <label htmlFor="inflow-notes" className="form-label">
                {t('form_notes')}
              </label>
              <textarea
                id="inflow-notes"
                className="form-input"
                rows={2}
                placeholder="Optional notes or reference number..."
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                disabled={isSubmitting}
              />
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.75rem', marginTop: '1.5rem' }}>
              <button type="button" className="btn btn-outline" onClick={onClose} disabled={isSubmitting}>
                {t('btn_cancel')}
              </button>
              <button type="submit" className="btn btn-primary" disabled={isSubmitting}>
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
              <h4 style={{ fontWeight: 700, marginBottom: '0.5rem', color: 'var(--color-primary)' }}>
                {t('form_confirm_title')}
              </h4>
              <p style={{ color: 'var(--color-text-muted)', marginBottom: '0.75rem', fontSize: '0.8rem' }}>
                {t('form_confirm_desc')}
              </p>
              <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                <li>
                  <strong>{t('form_commodity')}:</strong> {t(currentCommodityConfig.labelKey)}
                </li>
                <li>
                  <strong>{t('form_quantity')}:</strong> {formatQty(quantity, currentCommodityConfig.maxDecimals, digitPreference)} {unit}
                </li>
                <li>
                  <strong>{t('form_date')}:</strong> {eventDate}
                </li>
                <li>
                  <strong>{t('form_lender')}:</strong> {lender}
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
                className="btn btn-primary"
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
