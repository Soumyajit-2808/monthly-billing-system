import React, { useState } from 'react';
import { Zap, Check, X } from 'lucide-react';
import { useLocale } from '../../context/LocaleContext';
import { SafeNumberInput } from '../common/SafeNumberInput';

export const QuickFillBar = ({ isOpen, onClose, onApplyQuickFill, onClearHeadcounts }) => {
  const { t } = useLocale();

  const [counts, setCounts] = useState({
    pregnant_mothers: 2,
    lactating_mothers: 2,
    boys_6m_3y: 7,
    girls_6m_3y: 4,
    boys_3y_6y: 2,
    girls_3y_6y: 3,
  });

  if (!isOpen) return null;

  const handleApply = () => {
    onApplyQuickFill(counts);
    onClose();
  };

  const updateCount = (field, val, isValid) => {
    if (!isValid) return;
    setCounts((prev) => ({
      ...prev,
      [field]: Math.max(0, val || 0),
    }));
  };

  return (
    <div className="quick-fill-box">
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
        <Zap size={18} style={{ color: 'var(--color-primary)' }} />
        <strong style={{ fontSize: '0.875rem' }}>{t('quick_fill_desc')}</strong>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
          <label style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>{t('hc_pregnant')}:</label>
          <SafeNumberInput
            allowDecimal={false}
            style={{ width: '52px', padding: '0.2rem', textAlign: 'center', borderRadius: '4px', border: '1px solid #cbd5e1' }}
            value={counts.pregnant_mothers}
            onChange={(val, isValid) => updateCount('pregnant_mothers', val, isValid)}
            aria-label={t('hc_pregnant')}
          />
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
          <label style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>{t('hc_lactating')}:</label>
          <SafeNumberInput
            allowDecimal={false}
            style={{ width: '52px', padding: '0.2rem', textAlign: 'center', borderRadius: '4px', border: '1px solid #cbd5e1' }}
            value={counts.lactating_mothers}
            onChange={(val, isValid) => updateCount('lactating_mothers', val, isValid)}
            aria-label={t('hc_lactating')}
          />
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
          <label style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>{t('hc_children_normal')}:</label>
          <SafeNumberInput
            allowDecimal={false}
            style={{ width: '52px', padding: '0.2rem', textAlign: 'center', borderRadius: '4px', border: '1px solid #cbd5e1' }}
            value={counts.boys_6m_3y}
            onChange={(val, isValid) => updateCount('boys_6m_3y', val, isValid)}
            aria-label={t('hc_children_normal')}
          />
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
          <label style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>{t('hc_children_severe')}:</label>
          <SafeNumberInput
            allowDecimal={false}
            style={{ width: '52px', padding: '0.2rem', textAlign: 'center', borderRadius: '4px', border: '1px solid #cbd5e1' }}
            value={counts.girls_6m_3y}
            onChange={(val, isValid) => updateCount('girls_6m_3y', val, isValid)}
            aria-label={t('hc_children_severe')}
          />
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
          <label style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>{t('hc_children_3to6_normal')}:</label>
          <SafeNumberInput
            allowDecimal={false}
            style={{ width: '52px', padding: '0.2rem', textAlign: 'center', borderRadius: '4px', border: '1px solid #cbd5e1' }}
            value={counts.boys_3y_6y}
            onChange={(val, isValid) => updateCount('boys_3y_6y', val, isValid)}
            aria-label={t('hc_children_3to6_normal')}
          />
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
          <label style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>{t('hc_children_3to6_severe')}:</label>
          <SafeNumberInput
            allowDecimal={false}
            style={{ width: '52px', padding: '0.2rem', textAlign: 'center', borderRadius: '4px', border: '1px solid #cbd5e1' }}
            value={counts.girls_3y_6y}
            onChange={(val, isValid) => updateCount('girls_3y_6y', val, isValid)}
            aria-label={t('hc_children_3to6_severe')}
          />
        </div>

        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={handleApply}
          title={t('quick_fill_btn')}
        >
          <Check size={14} />
          <span>{t('quick_fill_btn')}</span>
        </button>

        <button
          type="button"
          className="btn btn-outline btn-sm"
          onClick={onClearHeadcounts}
          title={t('quick_fill_clear_btn')}
        >
          {t('quick_fill_clear_btn')}
        </button>

        <button
          type="button"
          onClick={onClose}
          style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--color-text-muted)', padding: '0.25rem' }}
          aria-label="Close quick fill"
        >
          <X size={16} />
        </button>
      </div>
    </div>
  );
};
