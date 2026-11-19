import React from 'react';
import { Package } from 'lucide-react';
import { useLocale } from '../../context/LocaleContext';
import { SafeNumberInput } from '../common/SafeNumberInput';

export const OpeningStockPanel = ({ openingStock, onChange, disabled = false }) => {
  const { t } = useLocale();

  const handleStockChange = (commodity, numValue, isValid) => {
    if (disabled) return;
    if (!isValid) {
      onChange({
        ...openingStock,
        [commodity]: NaN,
      });
      return;
    }
    onChange({
      ...openingStock,
      [commodity]: Math.max(0, numValue || 0),
    });
  };

  return (
    <div style={{ marginBottom: '1.25rem' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.75rem' }}>
        <Package size={18} style={{ color: 'var(--color-primary)' }} />
        <h3 style={{ fontSize: '1rem', fontWeight: 700, color: 'var(--color-text-main)' }}>
          {t('stock_panel_title')}
        </h3>
      </div>

      <div className="grid-4">
        {/* Rice */}
        <div className="stock-card">
          <div className="stock-card-label">
            <span>{t('stock_rice')}</span>
            <span>{t('unit_kg')}</span>
          </div>
          <SafeNumberInput
            allowDecimal={true}
            className="stock-card-input"
            value={openingStock.rice === 0 ? '' : openingStock.rice}
            placeholder="0.000"
            disabled={disabled}
            aria-label={t('stock_rice')}
            onChange={(val, isValid) => handleStockChange('rice', val, isValid)}
          />
        </div>

        {/* Dal */}
        <div className="stock-card">
          <div className="stock-card-label">
            <span>{t('stock_dal')}</span>
            <span>{t('unit_kg')}</span>
          </div>
          <SafeNumberInput
            allowDecimal={true}
            className="stock-card-input"
            value={openingStock.dal === 0 ? '' : openingStock.dal}
            placeholder="0.000"
            disabled={disabled}
            aria-label={t('stock_dal')}
            onChange={(val, isValid) => handleStockChange('dal', val, isValid)}
          />
        </div>

        {/* Mustard Oil */}
        <div className="stock-card">
          <div className="stock-card-label">
            <span>{t('stock_oil')}</span>
            <span>{t('unit_ml')}</span>
          </div>
          <SafeNumberInput
            allowDecimal={true}
            className="stock-card-input"
            value={openingStock.oil === 0 ? '' : openingStock.oil}
            placeholder="0"
            disabled={disabled}
            aria-label={t('stock_oil')}
            onChange={(val, isValid) => handleStockChange('oil', val, isValid)}
          />
        </div>

        {/* Salt */}
        <div className="stock-card">
          <div className="stock-card-label">
            <span>{t('stock_salt')}</span>
            <span>{t('unit_kg')}</span>
          </div>
          <SafeNumberInput
            allowDecimal={true}
            className="stock-card-input"
            value={openingStock.salt === 0 ? '' : openingStock.salt}
            placeholder="0.000"
            disabled={disabled}
            aria-label={t('stock_salt')}
            onChange={(val, isValid) => handleStockChange('salt', val, isValid)}
          />
        </div>
      </div>
    </div>
  );
};
