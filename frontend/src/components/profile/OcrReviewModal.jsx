import React, { useState, useEffect } from 'react';
import { useLocale } from '../../context/LocaleContext';
import { validateOcrField } from '../../utils/ocrExtractor';
import {
  Building2,
  MapPin,
  ShieldCheck,
  AlertTriangle,
  CheckCircle2,
  HelpCircle,
  X,
  FileCheck,
  ExternalLink,
} from 'lucide-react';

export const OcrReviewModal = ({
  isOpen,
  onClose,
  mergedFields,
  filePreviews = [],
  currentFormData = {},
  onApplyToProfile,
}) => {
  const { t, formatDigits } = useLocale();

  // Local editable state initialized from mergedFields
  const [editedValues, setEditedValues] = useState({});
  const [validationErrors, setValidationErrors] = useState({});
  const [activePreviewDoc, setActivePreviewDoc] = useState(null);

  useEffect(() => {
    if (!isOpen || !mergedFields) return;

    const initial = {};
    for (const key of Object.keys(mergedFields)) {
      // If field was extracted, use extracted value; if not found, fallback to current profile form value if present
      const extractedVal = mergedFields[key]?.value;
      if (extractedVal) {
        initial[key] = extractedVal;
      } else {
        initial[key] = currentFormData[key] || '';
      }
    }
    setEditedValues(initial);
    setValidationErrors({});
    if (filePreviews.length > 0) {
      setActivePreviewDoc(filePreviews[0]);
    }
  }, [isOpen, mergedFields, currentFormData, filePreviews]);

  if (!isOpen || !mergedFields) {
    return null;
  }

  const handleFieldChange = (field, newVal) => {
    setEditedValues((prev) => ({
      ...prev,
      [field]: newVal,
    }));

    // Live validation
    const valResult = validateOcrField(field, newVal);
    if (!valResult.isValid) {
      setValidationErrors((prev) => ({
        ...prev,
        [field]: t(valResult.errorKey),
      }));
    } else {
      setValidationErrors((prev) => {
        const copy = { ...prev };
        delete copy[field];
        return copy;
      });
    }
  };

  const handleApply = (e) => {
    e.preventDefault();

    // Final validation check on all fields
    const newErrors = {};
    for (const [key, val] of Object.entries(editedValues)) {
      const valResult = validateOcrField(key, val);
      if (!valResult.isValid) {
        newErrors[key] = t(valResult.errorKey);
      }
    }

    if (Object.keys(newErrors).length > 0) {
      setValidationErrors(newErrors);
      return;
    }

    // Call onApplyToProfile with strictly user-reviewed values
    // NOTE: This does NOT save to the backend or DB; it only populates the React form
    onApplyToProfile(editedValues);
    onClose();
  };

  const renderConfidenceBadge = (confidence) => {
    switch (confidence) {
      case 'high':
        return (
          <span
            className="badge"
            style={{
              backgroundColor: '#ecfdf5',
              color: '#065f46',
              border: '1px solid #a7f3d0',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.25rem',
              fontSize: '0.6875rem',
              padding: '0.125rem 0.375rem',
            }}
          >
            <CheckCircle2 size={12} />
            <span>{t('ocr_conf_high')}</span>
          </span>
        );
      case 'medium':
        return (
          <span
            className="badge"
            style={{
              backgroundColor: '#fefce8',
              color: '#854d0e',
              border: '1px solid #fef08a',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.25rem',
              fontSize: '0.6875rem',
              padding: '0.125rem 0.375rem',
            }}
          >
            <HelpCircle size={12} />
            <span>{t('ocr_conf_medium')}</span>
          </span>
        );
      case 'low':
        return (
          <span
            className="badge"
            style={{
              backgroundColor: '#fff7ed',
              color: '#9a3412',
              border: '1px solid #fed7aa',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.25rem',
              fontSize: '0.6875rem',
              padding: '0.125rem 0.375rem',
            }}
          >
            <AlertTriangle size={12} />
            <span>{t('ocr_conf_low')}</span>
          </span>
        );
      default:
        return (
          <span
            className="badge"
            style={{
              backgroundColor: '#f1f5f9',
              color: '#64748b',
              border: '1px solid #cbd5e1',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.25rem',
              fontSize: '0.6875rem',
              padding: '0.125rem 0.375rem',
            }}
          >
            <span>{t('ocr_conf_not_found')}</span>
          </span>
        );
    }
  };

  const renderInputField = (fieldName, labelKey, placeholder = '') => {
    const fieldMeta = mergedFields[fieldName] || { confidence: 'not_found', value: '' };
    const currentValue = editedValues[fieldName] ?? '';
    const error = validationErrors[fieldName];

    return (
      <div className="form-group" style={{ marginBottom: '0.875rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.25rem', flexWrap: 'wrap', gap: '0.25rem' }}>
          <label className="form-label" htmlFor={`ocr_${fieldName}`} style={{ marginBottom: 0, fontWeight: 500 }}>
            {t(labelKey)}
          </label>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.375rem' }}>
            {fieldMeta.sourceDocName && (
              <span style={{ fontSize: '0.6875rem', color: 'var(--color-text-muted)' }}>
                {t('ocr_source_doc', { doc: fieldMeta.sourceDocName })}
              </span>
            )}
            {renderConfidenceBadge(fieldMeta.confidence)}
          </div>
        </div>

        <input
          id={`ocr_${fieldName}`}
          type="text"
          className="form-input"
          placeholder={placeholder}
          value={currentValue}
          onChange={(e) => handleFieldChange(fieldName, e.target.value)}
          style={{
            borderColor: error ? '#ef4444' : fieldMeta.confidence === 'high' ? '#10b981' : undefined,
          }}
        />

        {error && (
          <div style={{ fontSize: '0.75rem', color: '#dc2626', marginTop: '0.25rem' }}>
            {error}
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      className="modal-backdrop"
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(15, 23, 42, 0.65)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 1050,
        padding: '1rem',
        overflowY: 'auto',
      }}
    >
      <div
        className="card"
        style={{
          width: '100%',
          maxWidth: '850px',
          maxHeight: '90vh',
          display: 'flex',
          flexDirection: 'column',
          padding: 0,
          overflow: 'hidden',
          backgroundColor: '#ffffff',
          boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.1), 0 10px 10px -5px rgba(0, 0, 0, 0.04)',
        }}
      >
        {/* Modal Header */}
        <div
          style={{
            padding: '1.25rem 1.5rem',
            borderBottom: '1px solid var(--color-card-border, #e2e8f0)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            backgroundColor: '#f8fafc',
          }}
        >
          <div>
            <h2 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 600 }}>
              {t('ocr_review_title')}
            </h2>
            <p style={{ margin: '0.25rem 0 0 0', fontSize: '0.8125rem', color: 'var(--color-text-muted)' }}>
              {t('ocr_review_desc')}
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close review modal"
            style={{
              background: 'none',
              border: 'none',
              color: 'var(--color-text-muted)',
              cursor: 'pointer',
              padding: '0.25rem',
            }}
          >
            <X size={20} />
          </button>
        </div>

        {/* Modal Body */}
        <div style={{ padding: '1.25rem 1.5rem', overflowY: 'auto', flex: 1 }}>
          {/* Mandatory Review Notice */}
          <div
            style={{
              padding: '0.75rem 1rem',
              backgroundColor: '#eff6ff',
              border: '1px solid #bfdbfe',
              borderRadius: '6px',
              marginBottom: '1rem',
              display: 'flex',
              gap: '0.625rem',
              alignItems: 'flex-start',
            }}
          >
            <AlertTriangle size={18} color="#1d4ed8" style={{ flexShrink: 0, marginTop: '2px' }} />
            <div style={{ fontSize: '0.8125rem', color: '#1e40af', lineHeight: 1.4 }}>
              <strong>{t('ocr_review_notice')}</strong>
            </div>
          </div>

          {/* Document Previews Strip */}
          {filePreviews.length > 0 && (
            <div style={{ marginBottom: '1.25rem', padding: '0.75rem', backgroundColor: '#f8fafc', borderRadius: '6px', border: '1px solid #e2e8f0' }}>
              <div style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--color-text-muted)', marginBottom: '0.5rem' }}>
                Uploaded Documents ({formatDigits(filePreviews.length)}):
              </div>
              <div style={{ display: 'flex', gap: '0.75rem', overflowX: 'auto', paddingBottom: '0.25rem' }}>
                {filePreviews.map((doc, idx) => (
                  <div
                    key={idx}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '0.5rem',
                      padding: '0.375rem 0.5rem',
                      backgroundColor: '#ffffff',
                      border: '1px solid #cbd5e1',
                      borderRadius: '4px',
                      fontSize: '0.75rem',
                    }}
                  >
                    <img
                      src={doc.previewUrl}
                      alt={doc.name}
                      style={{ width: '32px', height: '32px', objectFit: 'cover', borderRadius: '3px' }}
                    />
                    <span style={{ maxWidth: '140px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {doc.name}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <form id="ocrReviewForm" onSubmit={handleApply}>
            {/* SECTION 1: AWC Details */}
            <div style={{ marginBottom: '1.25rem' }}>
              <h3 style={{ fontSize: '0.9375rem', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.75rem', color: 'var(--color-primary, #3b82f6)' }}>
                <Building2 size={16} />
                <span>{t('profile_sec_centre')}</span>
              </h3>

              <div className="grid-2">
                {renderInputField('centre_name', 'profile_centre_name', 'e.g. Synthetic Centre')}
                {renderInputField('centre_no', 'profile_centre_no', 'e.g. 999')}
                {renderInputField('awc_code', 'profile_awc_code', 'e.g. 99999999999')}
                {renderInputField('worker_name', 'profile_worker_name', 'e.g. Synthetic Worker')}
              </div>
            </div>

            {/* SECTION 2: Administrative Hierarchy */}
            <div style={{ marginBottom: '1.25rem' }}>
              <h3 style={{ fontSize: '0.9375rem', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.75rem', color: 'var(--color-primary, #3b82f6)' }}>
                <MapPin size={16} />
                <span>{t('profile_sec_admin')}</span>
              </h3>

              <div className="grid-2">
                {renderInputField('project_name', 'profile_project_name', 'e.g. Synthetic Project')}
                {renderInputField('gram_panchayat', 'profile_gram_panchayat', 'e.g. Synthetic Gram Panchayat')}
                {renderInputField('block', 'profile_block', 'e.g. Synthetic Block')}
                {renderInputField('district', 'profile_district', 'e.g. Synthetic District')}
              </div>
            </div>
          </form>
        </div>

        {/* Modal Footer */}
        <div
          style={{
            padding: '1rem 1.5rem',
            borderTop: '1px solid var(--color-card-border, #e2e8f0)',
            display: 'flex',
            justifyContent: 'flex-end',
            gap: '0.75rem',
            backgroundColor: '#f8fafc',
          }}
        >
          <button
            type="button"
            className="btn btn-outline"
            onClick={onClose}
          >
            {t('ocr_btn_discard')}
          </button>

          <button
            type="submit"
            form="ocrReviewForm"
            className="btn btn-primary"
            style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem' }}
          >
            <FileCheck size={16} />
            <span>{t('ocr_btn_apply')}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
