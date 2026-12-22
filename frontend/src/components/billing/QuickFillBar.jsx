import React, { useState, useEffect } from 'react';
import { Zap, Check, X, RotateCcw } from 'lucide-react';
import { useLocale } from '../../context/LocaleContext';
import { useAuth } from '../../context/AuthContext';
import { authApi } from '../../api/auth.api';
import { SafeNumberInput } from '../common/SafeNumberInput';
import {
  QUICK_FILL_FIELDS,
  createEmptyQuickFillCounts,
  toNumericQuickFillCounts,
} from '../../utils/quickFillDefaults';

function normalizeServerDefaults(defaults) {
  const counts = createEmptyQuickFillCounts();
  if (!defaults || typeof defaults !== 'object') {
    return { counts, hasSaved: false };
  }
  let hasAnyValue = false;
  for (const field of QUICK_FILL_FIELDS) {
    const raw = defaults[field];
    if (raw === undefined || raw === null || raw === '') {
      counts[field] = '';
    } else {
      const num = Number(raw);
      if (Number.isInteger(num) && num >= 0) {
        counts[field] = num;
        hasAnyValue = true;
      }
    }
  }
  return { counts, hasSaved: hasAnyValue };
}

export const QuickFillBar = ({ isOpen, onClose, onApplyQuickFill, onClearHeadcounts }) => {
  const { t } = useLocale();
  const { user, isAuthenticated } = useAuth();

  const [counts, setCounts] = useState(() => createEmptyQuickFillCounts());
  const [hasSavedDefaults, setHasSavedDefaults] = useState(false);
  const [saveAsDefault, setSaveAsDefault] = useState(false);
  const [isBusy, setIsBusy] = useState(false);

  // Load account-level defaults from backend (or stay blank for fresh users / guests)
  useEffect(() => {
    if (!isOpen) return;
    let isMounted = true;

    setSaveAsDefault(false);
    if (!isAuthenticated || !user) {
      setCounts(createEmptyQuickFillCounts());
      setHasSavedDefaults(false);
      return;
    }

    async function loadFromServer() {
      try {
        const res = await authApi.getQuickFillDefaults();
        if (!isMounted) return;
        const normalized = normalizeServerDefaults(res?.defaults);
        setCounts(normalized.counts);
        setHasSavedDefaults(normalized.hasSaved);
      } catch {
        if (!isMounted) return;
        setCounts(createEmptyQuickFillCounts());
        setHasSavedDefaults(false);
      }
    }

    loadFromServer();
    return () => {
      isMounted = false;
    };
  }, [isOpen, isAuthenticated, user]);

  if (!isOpen) return null;

  const handleApply = async () => {
    if (isBusy) return;
    if (isAuthenticated && user && saveAsDefault) {
      setIsBusy(true);
      try {
        const res = await authApi.saveQuickFillDefaults(counts);
        const normalized = normalizeServerDefaults(res?.defaults);
        setHasSavedDefaults(normalized.hasSaved);
      } catch (err) {
        console.error('Failed to save Quick Fill defaults:', err?.message || err);
      } finally {
        setIsBusy(false);
      }
    }
    onApplyQuickFill(toNumericQuickFillCounts(counts));
    onClose();
  };

  const handleClearSavedDefaults = async () => {
    if (isBusy) return;
    if (isAuthenticated && user) {
      setIsBusy(true);
      try {
        await authApi.clearQuickFillDefaults();
      } catch (err) {
        console.error('Failed to clear Quick Fill defaults:', err?.message || err);
      } finally {
        setIsBusy(false);
      }
    }
    setCounts(createEmptyQuickFillCounts());
    setHasSavedDefaults(false);
    setSaveAsDefault(false);
  };

  const updateCount = (field, val, isValid) => {
    if (!isValid) return;
    setCounts((prev) => ({
      ...prev,
      [field]: val === null || val === undefined || val === '' ? '' : Math.max(0, val),
    }));
  };

  const fields = [
    ['pregnant_mothers', 'hc_pregnant'],
    ['lactating_mothers', 'hc_lactating'],
    ['boys_6m_3y', 'hc_children_normal'],
    ['girls_6m_3y', 'hc_children_severe'],
    ['boys_3y_6y', 'hc_children_3to6_normal'],
    ['girls_3y_6y', 'hc_children_3to6_severe'],
  ];

  return (
    <div className="quick-fill-box">
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
        <Zap size={18} style={{ color: 'var(--color-primary)' }} />
        <strong style={{ fontSize: '0.875rem' }}>{t('quick_fill_desc')}</strong>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
        {fields.map(([field, labelKey]) => (
          <div key={field} style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
            <label style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>{t(labelKey)}:</label>
            <SafeNumberInput
              allowDecimal={false}
              style={{ width: '52px', padding: '0.2rem', textAlign: 'center', borderRadius: '4px', border: '1px solid #cbd5e1' }}
              value={counts[field]}
              onChange={(val, isValid) => updateCount(field, val, isValid)}
              aria-label={t(labelKey)}
              placeholder="—"
              disabled={isBusy}
            />
          </div>
        ))}

        {isAuthenticated && user && (
          <label style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.75rem', color: 'var(--color-text-muted)', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={saveAsDefault}
              onChange={(e) => setSaveAsDefault(e.target.checked)}
              disabled={isBusy}
            />
            <span>{t('quick_fill_save_default')}</span>
          </label>
        )}

        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={handleApply}
          title={t('quick_fill_btn')}
          disabled={isBusy}
        >
          <Check size={14} />
          <span>{t('quick_fill_btn')}</span>
        </button>

        {isAuthenticated && user && hasSavedDefaults && (
          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={handleClearSavedDefaults}
            title={t('quick_fill_clear_defaults')}
            disabled={isBusy}
          >
            <RotateCcw size={13} />
            <span>{t('quick_fill_clear_defaults')}</span>
          </button>
        )}

        <button
          type="button"
          className="btn btn-outline btn-sm"
          onClick={onClearHeadcounts}
          title={t('quick_fill_clear_btn')}
          disabled={isBusy}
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
