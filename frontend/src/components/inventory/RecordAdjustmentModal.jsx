import React, { useState } from 'react';
import { useLocale } from '../../context/LocaleContext';
import { X, Scale, AlertCircle, Check } from 'lucide-react';

const COMMODITIES = [
  { key: 'rice', labelKey: 'stock_rice', unit: 'kg', maxDecimals: 3 },
  { key: 'dal', labelKey: 'stock_dal', unit: 'kg', maxDecimals: 3 },
  { key: 'oil', labelKey: 'stock_oil', unit: 'ml', maxDecimals: 0 },
  { key: 'salt', labelKey: 'stock_salt', unit: 'kg', maxDecimals: 3 },
];

const INCIDENT_TYPES = [
  'PHYSICAL_ADJUSTMENT',
  'STOCK_DEFICIT',
  'MEAL_OMISSION',
  'EMERGENCY_CLOSURE',
  'OTHER',
];

export const RecordAdjustmentModal = ({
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
  const [direction, setDirection] = useState('DEFICIT'); // 'SURPLUS' | 'DEFICIT'
  const [quantity, setQuantity] = useState('');
  const [incidentType, setIncidentType] = useState('PHYSICAL_ADJUSTMENT');
  const [reason, setReason] = useState('');
  const [eventDate, setEventDate] = useState(defaultDate);
  const [error, setError] = useState(null);
  const [isConfirming, setIsConfirming] = useState(false);

  if (!isOpen) return null;

  const currentCommodityConfig = COMMODITIES.find((c) => c.key === commodity) || COMMODITIES[0];
  const unit = currentCommodityConfig.unit;
  const maxDecimals = currentCommodityConfig.maxDecimals;

  const handleValidate = () => {
    setError(null);

    // 1. Date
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

    // 2. Quantity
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

    // 3. Reason
    if (!reason || reason.trim().length === 0) {
      setError(t('val_reason_required'));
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
    const rawNum = Number(quantity);
    const signedQuantity = direction === 'DEFICIT' ? -rawNum : rawNum;

    const payload = {
      event_date: eventDate,
      commodity,
      quantity: signedQuantity,
      unit,
      incident_type: incidentType,
      reason: reason.trim(),
    };
    try {
      await onSubmit(payload);
      onClose();
    } catch (err) {
      setError(err.message || 'Failed to record physical adjustment');
      setIsConfirming(false);
    }
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="adjustment-modal-title">
      <div className="modal-content" style={{ maxWidth: '520px' }}>
        <div className="modal-header">
          <h3 id="adjustment-modal-title" className="modal-title" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <Scale size={20} style={{ color: '#6b21a8' }} />
            <span>{t('modal_adjustment_title')}</span>
          </h3>
          <button type="button" className="modal-close-btn" onClick={onClose} disabled={isSubmitting}>
            <X size={18} />
          </button>
        </div>

        <p className="card-subtitle" style={{ marginBottom: '1.25rem' }}>
          {t('modal_adjustment_desc')}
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
              <label htmlFor="adj-commodity" className="form-label">
                {t('form_commodity')}
              </label>
              <select
                id="adj-commodity"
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

            {/* Adjustment Direction */}
            <div className="form-group">
              <label className="form-label">{t('form_adjustment_direction')}</label>
              <div style={{ display: 'flex', gap: '0.75rem' }}>
                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.5rem',
                    cursor: 'pointer',
                    fontSize: '0.875rem',
                  }}
                >
                  <input
                    type="radio"
                    name="adj-direction"
                    value="DEFICIT"
                    checked={direction === 'DEFICIT'}
                    onChange={() => setDirection('DEFICIT')}
                    disabled={isSubmitting}
                  />
                  <span style={{ color: 'var(--color-danger)', fontWeight: 600 }}>
                    {t('form_adj_deficit')}
                  </span>
                </label>
                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.5rem',
                    cursor: 'pointer',
                    fontSize: '0.875rem',
                  }}
                >
                  <input
                    type="radio"
                    name="adj-direction"
                    value="SURPLUS"
                    checked={direction === 'SURPLUS'}
                    onChange={() => setDirection('SURPLUS')}
                    disabled={isSubmitting}
                  />
                  <span style={{ color: 'var(--color-success)', fontWeight: 600 }}>
                    {t('form_adj_surplus')}
                  </span>
                </label>
              </div>
            </div>

            {/* Quantity */}
            <div className="form-group">
              <label htmlFor="adj-quantity" className="form-label">
                <span>{t('form_quantity')}</span>
                <span style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
                  ({unit})
                </span>
              </label>
              <input
                id="adj-quantity"
                type="number"
                step={commodity === 'oil' ? '1' : '0.001'}
                min={commodity === 'oil' ? '1' : '0.001'}
                className="form-input"
                placeholder={commodity === 'oil' ? '500' : '2.500'}
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                disabled={isSubmitting}
                required
              />
            </div>

            {/* Incident Classification */}
            <div className="form-group">
              <label htmlFor="adj-incident" className="form-label">
                {t('form_incident_type')}
              </label>
              <select
                id="adj-incident"
                className="select-input form-input"
                value={incidentType}
                onChange={(e) => setIncidentType(e.target.value)}
                disabled={isSubmitting}
              >
                {INCIDENT_TYPES.map((inc) => (
                  <option key={inc} value={inc}>
                    {t(`incident_${inc}`) || inc}
                  </option>
                ))}
              </select>
            </div>

            {/* Date */}
            <div className="form-group">
              <label htmlFor="adj-date" className="form-label">
                {t('form_date')}
              </label>
              <input
                id="adj-date"
                type="date"
                className="form-input"
                value={eventDate}
                onChange={(e) => setEventDate(e.target.value)}
                disabled={isSubmitting}
                required
              />
            </div>

            {/* Mandatory Reason */}
            <div className="form-group">
              <label htmlFor="adj-reason" className="form-label">
                {t('form_reason')}
              </label>
              <textarea
                id="adj-reason"
                className="form-input"
                rows={2}
                placeholder="Specific justification e.g., Moisture damage during monsoon storage, container leakage..."
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                disabled={isSubmitting}
                required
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
              <h4 style={{ fontWeight: 700, marginBottom: '0.5rem', color: '#6b21a8' }}>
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
                  <strong>Signed Adjustment:</strong>{' '}
                  <span style={{ color: direction === 'DEFICIT' ? 'var(--color-danger)' : 'var(--color-success)', fontWeight: 700 }}>
                    {direction === 'DEFICIT' ? '-' : '+'}{formatQty(quantity, maxDecimals, digitPreference)} {unit}
                  </span>
                </li>
                <li>
                  <strong>{t('form_incident_type')}:</strong> {t(`incident_${incidentType}`)}
                </li>
                <li>
                  <strong>{t('form_date')}:</strong> {eventDate}
                </li>
                <li>
                  <strong>{t('form_reason')}:</strong> {reason}
                </li>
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
                style={{ backgroundColor: '#6b21a8', borderColor: '#6b21a8' }}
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
