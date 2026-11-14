import React from 'react';
import { Package } from 'lucide-react';

export const OpeningStockPanel = ({ openingStock, onChange }) => {
  const handleStockChange = (commodity, value) => {
    const num = Math.max(0, Number(value) || 0);
    onChange({
      ...openingStock,
      [commodity]: num,
    });
  };

  return (
    <div style={{ marginBottom: '1.25rem' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.75rem' }}>
        <Package size={18} style={{ color: 'var(--color-primary)' }} />
        <h3 style={{ fontSize: '1rem', fontWeight: 700, color: 'var(--color-text-main)' }}>
          Form 1 Opening Stock Balances
        </h3>
        <span style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
          (Balance brought forward from previous month)
        </span>
      </div>

      <div className="grid-4">
        <div className="stock-card">
          <div className="stock-card-label">
            <span>Rice (চাল)</span>
            <span>Kilograms (kg)</span>
          </div>
          <input
            type="number"
            step="0.001"
            min="0"
            className="stock-card-input"
            value={openingStock.rice === 0 ? '' : openingStock.rice}
            placeholder="0.000"
            onChange={(e) => handleStockChange('rice', e.target.value)}
          />
        </div>

        <div className="stock-card">
          <div className="stock-card-label">
            <span>Dal (ডাল)</span>
            <span>Kilograms (kg)</span>
          </div>
          <input
            type="number"
            step="0.001"
            min="0"
            className="stock-card-input"
            value={openingStock.dal === 0 ? '' : openingStock.dal}
            placeholder="0.000"
            onChange={(e) => handleStockChange('dal', e.target.value)}
          />
        </div>

        <div className="stock-card">
          <div className="stock-card-label">
            <span>Mustard Oil (তেল)</span>
            <span>Millilitres (ml)</span>
          </div>
          <input
            type="number"
            step="1"
            min="0"
            className="stock-card-input"
            value={openingStock.oil === 0 ? '' : openingStock.oil}
            placeholder="0"
            onChange={(e) => handleStockChange('oil', e.target.value)}
          />
        </div>

        <div className="stock-card">
          <div className="stock-card-label">
            <span>Salt (লবণ)</span>
            <span>Kilograms (kg)</span>
          </div>
          <input
            type="number"
            step="0.001"
            min="0"
            className="stock-card-input"
            value={openingStock.salt === 0 ? '' : openingStock.salt}
            placeholder="0.000"
            onChange={(e) => handleStockChange('salt', e.target.value)}
          />
        </div>
      </div>
    </div>
  );
};
