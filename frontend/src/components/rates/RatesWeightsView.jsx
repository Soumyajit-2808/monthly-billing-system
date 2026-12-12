import React, { useState, useEffect, useCallback } from 'react';
import {
  SlidersHorizontal,
  Save,
  RotateCcw,
  RefreshCw,
  LogIn,
  History,
  CheckCircle2,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useLocale } from '../../context/LocaleContext';
import { ratesConfigApi } from '../../api/ratesConfig.api';
import { AlertBanner } from '../layout/AlertBanner';

const FORM1_FIELDS = [
  { key: 'rice_mother', labelKey: 'rates_form1_rice_mother', unitKey: 'rates_unit_kg_person_day', step: '0.001' },
  { key: 'rice_child', labelKey: 'rates_form1_rice_child', unitKey: 'rates_unit_kg_person_day', step: '0.001' },
  { key: 'rice_g2_mother', labelKey: 'rates_form1_rice_g2_mother', unitKey: 'rates_unit_kg_person_day', step: '0.001' },
  { key: 'rice_g2_child', labelKey: 'rates_form1_rice_g2_child', unitKey: 'rates_unit_kg_person_day', step: '0.001' },
  { key: 'dal_group2_person', labelKey: 'rates_form1_dal', unitKey: 'rates_unit_kg_person_day', step: '0.001' },
  { key: 'oil_person_ml', labelKey: 'rates_form1_oil', unitKey: 'rates_unit_ml_person_day', step: '1' },
  { key: 'salt_person', labelKey: 'rates_form1_salt', unitKey: 'rates_unit_kg_person_day', step: '0.001' },
];

const INITIAL_REFERENCE_FORM1 = {
  rice_mother: '0.110',
  rice_child: '0.050',
  rice_g2_mother: '0.075',
  rice_g2_child: '0.075',
  dal_group2_person: '0.030',
  oil_person_ml: '2',
  salt_person: '0.002',
};

const INITIAL_REFERENCE_FORM2 = [
  { menu_group: 'GROUP_1', category: 'CHATU', mother_rate: '0.00', child_rate: '1.67' },
  { menu_group: 'GROUP_1', category: 'EGG', mother_rate: '8.50', child_rate: '8.50' },
  { menu_group: 'GROUP_1', category: 'POTATO', mother_rate: '0.84', child_rate: '0.00' },
  { menu_group: 'GROUP_2', category: 'VEGETABLE', mother_rate: '0.23', child_rate: '0.41' },
  { menu_group: 'GROUP_2', category: 'EGG', mother_rate: '8.50', child_rate: '4.25' },
  { menu_group: 'GROUP_2', category: 'POTATO', mother_rate: '1.40', child_rate: '1.68' },
];

function formatForm1ForInputs(form1) {
  return {
    rice_mother: Number(form1.rice_mother).toFixed(3),
    rice_child: Number(form1.rice_child).toFixed(3),
    rice_g2_mother: Number(form1.rice_g2_mother ?? 0.075).toFixed(3),
    rice_g2_child: Number(form1.rice_g2_child ?? 0.075).toFixed(3),
    dal_group2_person: Number(form1.dal_group2_person).toFixed(3),
    oil_person_ml: String(Math.round(Number(form1.oil_person_ml))),
    salt_person: Number(form1.salt_person).toFixed(3),
  };
}

function formatForm2ForInputs(form2) {
  return form2.map((row) => ({
    menu_group: row.menu_group,
    category: row.category,
    mother_rate: Number(row.mother_rate).toFixed(2),
    child_rate: Number(row.child_rate).toFixed(2),
  }));
}

function getGroupLabel(menuGroup, t) {
  return menuGroup === 'GROUP_1' ? t('rates_group_1') : t('rates_group_2');
}

function getCategoryLabel(category, t) {
  const map = {
    CHATU: t('rates_cat_chatu'),
    EGG: t('rates_cat_egg'),
    POTATO: t('rates_cat_potato'),
    VEGETABLE: t('rates_cat_vegetable'),
  };
  return map[category] || category;
}

export const RatesWeightsView = ({ onOpenAuthModal }) => {
  const { isAuthenticated, isGuest } = useAuth();
  const { t, formatDigits } = useLocale();

  const [activeConfig, setActiveConfig] = useState(null);
  const [form1Draft, setForm1Draft] = useState(INITIAL_REFERENCE_FORM1);
  const [form2Draft, setForm2Draft] = useState(INITIAL_REFERENCE_FORM2);
  const [history, setHistory] = useState([]);

  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [isStaleConflict, setIsStaleConflict] = useState(false);
  const [successMessage, setSuccessMessage] = useState('');

  const applyConfigResponse = useCallback((data) => {
    const cfg = data?.config;
    if (!cfg) return;
    setActiveConfig(cfg);
    setForm1Draft(formatForm1ForInputs(cfg.form1));
    setForm2Draft(formatForm2ForInputs(cfg.form2));
    setHistory(Array.isArray(data.history) ? data.history : []);
  }, []);

  const loadConfig = useCallback(async () => {
    if (!isAuthenticated) return;
    setIsLoading(true);
    setErrorMessage('');
    setIsStaleConflict(false);
    try {
      const data = await ratesConfigApi.getRatesConfig();
      applyConfigResponse(data);
    } catch (err) {
      setErrorMessage(err?.message || t('rates_load_failed'));
    } finally {
      setIsLoading(false);
    }
  }, [isAuthenticated, applyConfigResponse, t]);

  useEffect(() => {
    if (isAuthenticated) {
      loadConfig();
    } else {
      setActiveConfig(null);
      setForm1Draft(INITIAL_REFERENCE_FORM1);
      setForm2Draft(INITIAL_REFERENCE_FORM2);
      setHistory([]);
    }
  }, [isAuthenticated, loadConfig]);

  const handleForm1Change = (key, value) => {
    setSuccessMessage('');
    setErrorMessage('');
    setForm1Draft((prev) => ({ ...prev, [key]: value }));
  };

  const handleForm2Change = (index, field, value) => {
    setSuccessMessage('');
    setErrorMessage('');
    setForm2Draft((prev) =>
      prev.map((row, idx) => (idx === index ? { ...row, [field]: value } : row))
    );
  };

  const handleResetDraft = () => {
    setErrorMessage('');
    setIsStaleConflict(false);
    setSuccessMessage('');
    if (activeConfig) {
      setForm1Draft(formatForm1ForInputs(activeConfig.form1));
      setForm2Draft(formatForm2ForInputs(activeConfig.form2));
    }
  };

  const validateDraft = () => {
    const parsedForm1 = {};
    for (const field of FORM1_FIELDS) {
      const raw = String(form1Draft[field.key] ?? '').trim();
      if (!raw) {
        return { error: t('rates_validation_invalid') };
      }
      const num = Number(raw);
      if (!Number.isFinite(num) || num < 0) {
        return { error: t('rates_validation_invalid') };
      }
      if (field.key === 'oil_person_ml') {
        if (!Number.isInteger(num) || num > 10000) {
          return { error: t('rates_validation_oil_integer') };
        }
        parsedForm1[field.key] = num;
      } else {
        if (Math.abs(num * 1000 - Math.round(num * 1000)) > 1e-6 || num > 100) {
          return { error: t('rates_validation_weight_decimals') };
        }
        parsedForm1[field.key] = Number(num.toFixed(3));
      }
    }

    const parsedForm2 = [];
    for (const row of form2Draft) {
      const motherRaw = String(row.mother_rate ?? '').trim();
      const childRaw = String(row.child_rate ?? '').trim();
      if (!motherRaw || !childRaw) {
        return { error: t('rates_validation_invalid') };
      }
      const mother = Number(motherRaw);
      const child = Number(childRaw);
      if (
        !Number.isFinite(mother) ||
        !Number.isFinite(child) ||
        mother < 0 ||
        child < 0 ||
        mother > 99999999.99 ||
        child > 99999999.99 ||
        Math.abs(mother * 100 - Math.round(mother * 100)) > 1e-6 ||
        Math.abs(child * 100 - Math.round(child * 100)) > 1e-6
      ) {
        return { error: t('rates_validation_rate_decimals') };
      }
      parsedForm2.push({
        menu_group: row.menu_group,
        category: row.category,
        mother_rate: Number(mother.toFixed(2)),
        child_rate: Number(child.toFixed(2)),
      });
    }

    return { parsedForm1, parsedForm2 };
  };

  const handleSave = async (e) => {
    e.preventDefault();
    if (!activeConfig || isSaving) return;

    const validation = validateDraft();
    if (validation.error) {
      setErrorMessage(validation.error);
      return;
    }

    setIsSaving(true);
    setErrorMessage('');
    setIsStaleConflict(false);
    setSuccessMessage('');

    try {
      const data = await ratesConfigApi.saveRatesConfig({
        expected_version: activeConfig.version,
        form1: validation.parsedForm1,
        form2: validation.parsedForm2,
      });
      applyConfigResponse(data);
      setSuccessMessage(t('rates_save_success'));
    } catch (err) {
      const code = err?.data?.code;
      if (err?.status === 409 || code === 'STALE_CONFIG_VERSION') {
        setIsStaleConflict(true);
        setErrorMessage(err?.message || t('rates_stale_conflict'));
      } else {
        setErrorMessage(err?.message || t('rates_save_failed'));
      }
    } finally {
      setIsSaving(false);
    }
  };

  const isDirty = Boolean(
    activeConfig &&
      (JSON.stringify(form1Draft) !== JSON.stringify(formatForm1ForInputs(activeConfig.form1)) ||
        JSON.stringify(form2Draft) !== JSON.stringify(formatForm2ForInputs(activeConfig.form2)))
  );

  if (isGuest || !isAuthenticated) {
    return (
      <div className="workspace-container" style={{ maxWidth: '960px', margin: '0 auto' }}>
        <div className="card" style={{ padding: '2rem', textAlign: 'center', marginBottom: '1.5rem' }}>
          <SlidersHorizontal size={36} style={{ color: 'var(--color-primary)', margin: '0 auto 0.75rem' }} />
          <h2 style={{ marginBottom: '0.5rem' }}>{t('rates_title')}</h2>
          <p style={{ color: 'var(--color-text-muted)', marginBottom: '1.25rem' }}>
            {t('rates_guest_notice')}
          </p>
          <button type="button" className="btn btn-primary" onClick={onOpenAuthModal}>
            <LogIn size={16} />
            <span>{t('btn_login_register')}</span>
          </button>
        </div>

        <div className="card" style={{ padding: '1.25rem', opacity: 0.9 }}>
          <h3 style={{ marginBottom: '0.75rem' }}>{t('rates_reference_defaults_title')}</h3>
          <div className="rates-grid-responsive" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.75rem', marginBottom: '1.25rem' }}>
            {FORM1_FIELDS.map((field) => (
              <div key={field.key} style={{ padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)' }}>
                <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>{t(field.labelKey)}</div>
                <div style={{ fontWeight: 700, fontSize: '1.05rem', marginTop: '0.25rem' }}>
                  {formatDigits(INITIAL_REFERENCE_FORM1[field.key])} {t(field.unitKey)}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="workspace-container" style={{ maxWidth: '1040px', margin: '0 auto' }}>
      <div className="card" style={{ padding: '1.5rem', marginBottom: '1.5rem' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem', marginBottom: '1rem' }}>
          <div>
            <h2 style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.25rem' }}>
              <SlidersHorizontal size={20} />
              <span>{t('rates_title')}</span>
            </h2>
            <p style={{ color: 'var(--color-text-muted)', fontSize: '0.9rem' }}>
              {t('rates_subtitle')}
            </p>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
            {activeConfig && (
              <span className="badge badge-auth" style={{ fontWeight: 600 }}>
                {t('rates_version_label')}: v{formatDigits(activeConfig.version)}
              </span>
            )}
            <button
              type="button"
              className="btn btn-secondary"
              onClick={loadConfig}
              disabled={isLoading || isSaving}
            >
              <RefreshCw size={15} />
              <span>{t('rates_reload_btn')}</span>
            </button>
          </div>
        </div>

        {activeConfig && (
          <div style={{ fontSize: '0.82rem', color: 'var(--color-text-muted)', marginBottom: '1rem', padding: '0.65rem 0.85rem', background: 'var(--color-bg)', borderRadius: 'var(--radius-md)' }}>
            <span>
              {t('rates_last_updated_by')}: <strong>{activeConfig.updated_by_name || t('rates_system_default')}</strong>
            </span>
            {activeConfig.updated_at && (
              <span style={{ marginLeft: '1rem' }}>
                {t('rates_last_updated_at')}: <strong>{new Date(activeConfig.updated_at).toLocaleString()}</strong>
              </span>
            )}
          </div>
        )}

        {errorMessage && (
          <div style={{ marginBottom: '1rem' }}>
            <AlertBanner type="error" message={errorMessage} onClose={() => setErrorMessage('')} />
            {isStaleConflict && (
              <div style={{ marginTop: '0.5rem' }}>
                <button type="button" className="btn btn-secondary" onClick={loadConfig}>
                  <RefreshCw size={14} />
                  <span>{t('rates_reload_latest_btn')}</span>
                </button>
              </div>
            )}
          </div>
        )}

        {successMessage && (
          <div style={{ marginBottom: '1rem' }}>
            <AlertBanner type="success" message={successMessage} onClose={() => setSuccessMessage('')} />
          </div>
        )}

        {isLoading && !activeConfig ? (
          <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--color-text-muted)' }}>
            {t('loading')}
          </div>
        ) : (
          <form onSubmit={handleSave}>
            {/* Form 1 Weights */}
            <div style={{ marginBottom: '1.75rem' }}>
              <h3 style={{ marginBottom: '0.25rem' }}>{t('rates_form1_heading')}</h3>
              <p style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)', marginBottom: '0.9rem' }}>
                {t('rates_form1_desc')}
              </p>
              <div className="rates-grid-responsive" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '1rem' }}>
                {FORM1_FIELDS.map((field) => (
                  <div key={field.key}>
                    <label
                      htmlFor={`rate-f1-${field.key}`}
                      style={{ display: 'block', fontSize: '0.82rem', fontWeight: 600, marginBottom: '0.35rem' }}
                    >
                      {t(field.labelKey)} ({t(field.unitKey)})
                    </label>
                    <input
                      id={`rate-f1-${field.key}`}
                      type="number"
                      step={field.step}
                      min="0"
                      className="text-input"
                      value={form1Draft[field.key]}
                      onChange={(e) => handleForm1Change(field.key, e.target.value)}
                      disabled={isSaving}
                      required
                    />
                  </div>
                ))}
              </div>
            </div>

            {/* Form 2 Rates */}
            <div style={{ marginBottom: '1.5rem' }}>
              <h3 style={{ marginBottom: '0.25rem' }}>{t('rates_form2_heading')}</h3>
              <p style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)', marginBottom: '0.9rem' }}>
                {t('rates_form2_desc')}
              </p>
              <div style={{ overflowX: 'auto' }}>
                <table className="data-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead>
                    <tr>
                      <th style={{ textAlign: 'left', padding: '0.6rem' }}>{t('rates_col_menu_group')}</th>
                      <th style={{ textAlign: 'left', padding: '0.6rem' }}>{t('rates_col_category')}</th>
                      <th style={{ textAlign: 'right', padding: '0.6rem' }}>{t('rates_col_mother_rate')}</th>
                      <th style={{ textAlign: 'right', padding: '0.6rem' }}>{t('rates_col_child_rate')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {form2Draft.map((row, index) => (
                      <tr key={`${row.menu_group}-${row.category}`} style={{ borderTop: '1px solid var(--color-border)' }}>
                        <td style={{ padding: '0.6rem', fontWeight: 600 }}>{getGroupLabel(row.menu_group, t)}</td>
                        <td style={{ padding: '0.6rem' }}>{getCategoryLabel(row.category, t)}</td>
                        <td style={{ padding: '0.6rem', textAlign: 'right' }}>
                          <input
                            id={`rate-f2-${row.menu_group}-${row.category}-mother`}
                            type="number"
                            step="0.01"
                            min="0"
                            className="text-input"
                            style={{ maxWidth: '130px', textAlign: 'right' }}
                            value={row.mother_rate}
                            onChange={(e) => handleForm2Change(index, 'mother_rate', e.target.value)}
                            disabled={isSaving}
                            required
                          />
                        </td>
                        <td style={{ padding: '0.6rem', textAlign: 'right' }}>
                          <input
                            id={`rate-f2-${row.menu_group}-${row.category}-child`}
                            type="number"
                            step="0.01"
                            min="0"
                            className="text-input"
                            style={{ maxWidth: '130px', textAlign: 'right' }}
                            value={row.child_rate}
                            onChange={(e) => handleForm2Change(index, 'child_rate', e.target.value)}
                            disabled={isSaving}
                            required
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', paddingTop: '1rem', borderTop: '1px solid var(--color-border)' }}>
              <div style={{ fontSize: '0.82rem', color: 'var(--color-text-muted)', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                <CheckCircle2 size={15} />
                <span>{t('rates_snapshot_immutability_note')}</span>
              </div>

              <div style={{ display: 'flex', gap: '0.75rem' }}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={handleResetDraft}
                  disabled={!isDirty || isSaving}
                >
                  <RotateCcw size={15} />
                  <span>{t('rates_reset_btn')}</span>
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={!activeConfig || isSaving}
                >
                  <Save size={15} />
                  <span>{isSaving ? t('rates_saving_btn') : t('rates_save_btn')}</span>
                </button>
              </div>
            </div>
          </form>
        )}
      </div>

      {/* Change History */}
      <div className="card" style={{ padding: '1.5rem' }}>
        <h3 style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.75rem' }}>
          <History size={18} />
          <span>{t('rates_history_heading')}</span>
        </h3>
        {history.length === 0 ? (
          <p style={{ color: 'var(--color-text-muted)', fontSize: '0.9rem' }}>{t('rates_history_empty')}</p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className="data-table" style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
              <thead>
                <tr>
                  <th style={{ textAlign: 'left', padding: '0.5rem' }}>{t('rates_version_label')}</th>
                  <th style={{ textAlign: 'left', padding: '0.5rem' }}>{t('rates_last_updated_by')}</th>
                  <th style={{ textAlign: 'left', padding: '0.5rem' }}>{t('rates_last_updated_at')}</th>
                  <th style={{ textAlign: 'left', padding: '0.5rem' }}>{t('rates_history_rice_summary')}</th>
                </tr>
              </thead>
              <tbody>
                {history.map((entry) => {
                  const actorName = entry.actor_name || entry.changed_by_name || t('rates_system_default');
                  const changedAt = entry.created_at || entry.changed_at;
                  const form1Summary = entry.new_config?.form1 || entry.form1_weights;
                  return (
                    <tr key={entry.id || entry.version} style={{ borderTop: '1px solid var(--color-border)' }}>
                      <td style={{ padding: '0.5rem', fontWeight: 600 }}>v{formatDigits(entry.version)}</td>
                      <td style={{ padding: '0.5rem' }}>{actorName}</td>
                      <td style={{ padding: '0.5rem' }}>
                        {changedAt ? new Date(changedAt).toLocaleString() : '—'}
                      </td>
                      <td style={{ padding: '0.5rem' }}>
                        {form1Summary
                          ? `Rice M: ${formatDigits(Number(form1Summary.rice_mother).toFixed(3))} / C: ${formatDigits(Number(form1Summary.rice_child).toFixed(3))}`
                          : '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
