import React, { useState, useEffect } from 'react';
import { X, Upload, CheckCircle2, AlertTriangle, HelpCircle } from 'lucide-react';
import { useLocale } from '../../context/LocaleContext';
import { processFormDocumentsWithOcr } from '../../services/ocr.service';
import { EXTRACTION_STATUS, validateFormOcrApplication } from '../../utils/formOcrExtractor';

const STATUS_BADGE_MAP = {
  [EXTRACTION_STATUS.RECOGNIZED]: { key: 'form_ocr_status_recognized', color: '#15803d', Icon: CheckCircle2 },
  [EXTRACTION_STATUS.LOW_CONFIDENCE]: { key: 'form_ocr_status_low_confidence', color: '#b45309', Icon: AlertTriangle },
  [EXTRACTION_STATUS.NOT_FOUND]: { key: 'form_ocr_status_not_found', color: '#64748b', Icon: HelpCircle },
  [EXTRACTION_STATUS.AMBIGUOUS]: { key: 'form_ocr_status_ambiguous', color: '#b91c1c', Icon: AlertTriangle },
  [EXTRACTION_STATUS.POSSIBLY_CROSSED_OUT]: { key: 'form_ocr_status_possibly_crossed_out', color: '#b91c1c', Icon: AlertTriangle },
};

function StatusBadge({ status, confidence, t, formatDigits }) {
  const cfg = STATUS_BADGE_MAP[status] || STATUS_BADGE_MAP[EXTRACTION_STATUS.NOT_FOUND];
  const Icon = cfg.Icon;
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem', fontSize: '0.75rem', color: cfg.color, fontWeight: 600 }}>
      <Icon size={13} aria-hidden="true" />
      <span>{t(cfg.key)}</span>
      {confidence > 0 && <span>({formatDigits(Math.round(confidence))}%)</span>}
    </span>
  );
}

export function FormOcrReviewModal({ isOpen, onClose, onApplyForm1, isReadOnly = false }) {
  const { t, formatDigits } = useLocale();
  const [formType, setFormType] = useState('FORM_1');
  const [files, setFiles] = useState([]);
  const [previewUrls, setPreviewUrls] = useState([]);
  const [isProcessing, setIsProcessing] = useState(false);
  const [ocrProgress, setOcrProgress] = useState(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [extracted, setExtracted] = useState(null);
  const [editedOpening, setEditedOpening] = useState({});
  const [editedRows, setEditedRows] = useState([]);

  useEffect(() => {
    return () => {
      previewUrls.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [previewUrls]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleFileChange = (e) => {
    const selected = Array.from(e.target.files || []);
    previewUrls.forEach((u) => URL.revokeObjectURL(u));
    setFiles(selected);
    setPreviewUrls(selected.map((f) => URL.createObjectURL(f)));
    setExtracted(null);
    setErrorMsg('');
  };

  const handleRunOcr = async () => {
    if (files.length === 0) return;
    setIsProcessing(true);
    setOcrProgress({ status: 'initializing', percent: 0 });
    setErrorMsg('');
    try {
      const res = await processFormDocumentsWithOcr(files, formType, (p) => {
        setOcrProgress(p);
      });
      setExtracted(res.extracted);
      if (res.extracted?.formType === 'FORM_1' || res.extracted?.formType === 'FORM_2') {
        const os = res.extracted.openingStock || {};
        setEditedOpening({
          rice: os.rice?.value ?? '',
          dal: os.dal?.value ?? '',
          oil: os.oil?.value ?? '',
          salt: os.salt?.value ?? '',
        });
        setEditedRows(
          (res.extracted.dailyRows || []).map((row) => ({
            day: row.day,
            status: row.status,
            pregnant_mothers: row.pregnant_mothers?.value ?? '',
            lactating_mothers: row.lactating_mothers?.value ?? '',
            boys_6m_3y: row.boys_6m_3y?.value ?? '',
            girls_6m_3y: row.girls_6m_3y?.value ?? '',
            boys_3y_6y: row.boys_3y_6y?.value ?? '',
            girls_3y_6y: row.girls_3y_6y?.value ?? '',
          })),
        );
      }
    } catch (err) {
      console.error('OCR error:', err);
      const msg = err?.message || String(err || 'OCR failed');
      setErrorMsg(t(msg) || msg);
    } finally {
      setIsProcessing(false);
      setOcrProgress(null);
    }
  };

  const handleApply = () => {
    if (isReadOnly || !extracted) return;
    if ((extracted.formType === 'FORM_1' || extracted.formType === 'FORM_2') && onApplyForm1) {
      const openingToValidate = extracted.formType === 'FORM_1' ? editedOpening : {};
      const validation = validateFormOcrApplication({ openingStock: openingToValidate, dailyRows: editedRows });
      if (!validation.isValid) {
        setErrorMsg(validation.errors.join('; '));
        return;
      }
      onApplyForm1({
        openingStock: openingToValidate,
        dailyRows: editedRows,
      });
    }
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="form-ocr-modal-title"
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(15, 23, 42, 0.55)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 1000,
        padding: '1rem',
      }}
    >
      <div
        className="ocr-modal-dialog"
        style={{
          backgroundColor: 'var(--color-surface, #fff)',
          borderRadius: '0.75rem',
          maxWidth: '960px',
          width: '100%',
          maxHeight: '90vh',
          overflowY: 'auto',
          padding: '1.25rem',
          boxShadow: '0 20px 25px -5px rgba(0,0,0,0.15)',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
          <h2 id="form-ocr-modal-title" style={{ margin: 0, fontSize: '1.15rem' }}>{t('form_ocr_modal_title')}</h2>
          <button type="button" onClick={onClose} aria-label="Close" style={{ background: 'none', border: 'none', cursor: 'pointer' }}>
            <X size={20} />
          </button>
        </div>

        <p style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)', marginTop: 0 }}>
          {t('form_ocr_privacy_note')}
        </p>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'center', marginBottom: '1rem' }}>
          <label style={{ fontSize: '0.85rem', fontWeight: 600 }}>
            {t('form_ocr_select_type')}:
            <select
              value={formType}
              onChange={(e) => { setFormType(e.target.value); setExtracted(null); }}
              style={{ marginLeft: '0.5rem', padding: '0.35rem 0.5rem' }}
            >
              <option value="FORM_1">{t('form_ocr_type_form1')}</option>
              <option value="FORM_2">{t('form_ocr_type_form2')}</option>
            </select>
          </label>

          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', cursor: 'pointer', fontSize: '0.85rem', fontWeight: 600 }}>
            <Upload size={16} />
            <span>{t('form_ocr_upload_label')}</span>
            <input type="file" accept="image/jpeg,image/png,image/webp" multiple onChange={handleFileChange} style={{ display: 'none' }} />
          </label>

          <button
            type="button"
            onClick={handleRunOcr}
            disabled={files.length === 0 || isProcessing}
            className="btn btn-primary"
          >
            {isProcessing
              ? `${t('form_ocr_running')}${ocrProgress && typeof ocrProgress.percent === 'number' ? ` (${Math.round(ocrProgress.percent * 100)}%)` : ''}`
              : t('form_ocr_run_btn')}
          </button>
        </div>

        {files.length > 0 && !extracted && !isProcessing && (
          <div style={{ fontSize: '0.82rem', color: '#b45309', marginBottom: '0.75rem' }}>
            Image selected. Click &quot;{t('form_ocr_run_btn')}&quot; to extract values before applying.
          </div>
        )}

        {errorMsg && (
          <div role="alert" style={{ color: '#b91c1c', fontSize: '0.85rem', marginBottom: '0.75rem' }}>
            {errorMsg}
          </div>
        )}

        <div className={`ocr-modal-grid ${previewUrls.length > 0 ? 'has-preview' : ''}`}>
          {previewUrls.length > 0 && (
            <div style={{ border: '1px solid var(--color-border)', borderRadius: '0.5rem', padding: '0.5rem', maxHeight: '420px', overflow: 'auto' }}>
              {previewUrls.map((url, idx) => (
                <img key={url} src={url} alt={`Uploaded form ${idx + 1}`} style={{ width: '100%', height: 'auto', display: 'block', marginBottom: '0.5rem' }} />
              ))}
            </div>
          )}

          {extracted?.formType === 'FORM_1' && (
            <div>
              <h3 style={{ fontSize: '0.95rem', marginTop: 0 }}>{t('form_ocr_type_form1')}</h3>
              <div className="ocr-opening-grid" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem', marginBottom: '0.75rem' }}>
                {['rice', 'dal', 'oil', 'salt'].map((k) => (
                  <div key={k}>
                    <label style={{ fontSize: '0.8rem', display: 'block' }}>
                      {k.toUpperCase()} <StatusBadge status={extracted.openingStock?.[k]?.status} confidence={extracted.openingStock?.[k]?.confidence} t={t} formatDigits={formatDigits} />
                    </label>
                    <input
                      type="text"
                      value={editedOpening[k] ?? ''}
                      onChange={(e) => setEditedOpening((prev) => ({ ...prev, [k]: e.target.value }))}
                      style={{ width: '100%', padding: '0.3rem' }}
                    />
                  </div>
                ))}
              </div>
              {editedRows.length > 0 && (
                <div style={{ maxHeight: '240px', overflow: 'auto', fontSize: '0.8rem' }}>
                  {editedRows.map((row, idx) => (
                    <div key={`${row.day}-${idx}`} className="ocr-daily-row-inputs" style={{ display: 'flex', gap: '0.35rem', alignItems: 'center', marginBottom: '0.35rem' }}>
                      <span style={{ minWidth: '2.5rem', fontWeight: 600 }}>D{formatDigits(row.day)}</span>
                      {['pregnant_mothers', 'lactating_mothers', 'boys_6m_3y', 'girls_6m_3y', 'boys_3y_6y', 'girls_3y_6y'].map((field) => (
                        <input
                          key={field}
                          aria-label={`Day ${row.day} ${field}`}
                          value={row[field]}
                          onChange={(e) => {
                            const val = e.target.value;
                            setEditedRows((prev) => prev.map((r, i) => (i === idx ? { ...r, [field]: val } : r)));
                          }}
                          style={{ width: '3rem', padding: '0.2rem' }}
                        />
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {extracted?.formType === 'FORM_2' && (
            <div>
              <h3 style={{ fontSize: '0.95rem', marginTop: 0 }}>{t('form_ocr_type_form2')}</h3>
              {editedRows.length > 0 ? (
                <div style={{ maxHeight: '240px', overflow: 'auto', fontSize: '0.8rem' }}>
                  {editedRows.map((row, idx) => (
                    <div key={`${row.day}-${idx}`} className="ocr-daily-row-inputs" style={{ display: 'flex', gap: '0.35rem', alignItems: 'center', marginBottom: '0.35rem' }}>
                      <span style={{ minWidth: '2.5rem', fontWeight: 600 }}>D{formatDigits(row.day)}</span>
                      {['pregnant_mothers', 'lactating_mothers', 'boys_6m_3y', 'girls_6m_3y', 'boys_3y_6y', 'girls_3y_6y'].map((field) => (
                        <input
                          key={field}
                          aria-label={`Day ${row.day} ${field}`}
                          value={row[field]}
                          onChange={(e) => {
                            const val = e.target.value;
                            setEditedRows((prev) => prev.map((r, i) => (i === idx ? { ...r, [field]: val } : r)));
                          }}
                          style={{ width: '3rem', padding: '0.2rem' }}
                        />
                      ))}
                    </div>
                  ))}
                </div>
              ) : (
                <p style={{ fontSize: '0.85rem', color: '#b45309' }}>
                  No daily attendance rows were recognized from this image.
                </p>
              )}
            </div>
          )}
        </div>

        <div className="ocr-modal-footer" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '1rem', borderTop: '1px solid var(--color-border)', paddingTop: '0.75rem' }}>
          <span style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>{t('form_ocr_apply_note')}</span>
          <div style={{ display: 'flex', gap: '0.5rem' }}>
            <button type="button" onClick={onClose} className="btn btn-secondary">Cancel</button>
            <button
              type="button"
              onClick={handleApply}
              disabled={!extracted || isReadOnly}
              className="btn btn-primary"
            >
              {t('form_ocr_apply_btn')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
