import React, { useState, useRef, useEffect } from 'react';
import { useLocale } from '../../context/LocaleContext';
import {
  validateUploadFile,
  validateUploadBatch,
  processDocumentsWithOcr,
  MAX_FILE_COUNT,
} from '../../services/ocr.service';
import { AlertBanner } from '../layout/AlertBanner';
import {
  Upload,
  Camera,
  Image as ImageIcon,
  X,
  FileText,
  ShieldCheck,
  Loader2,
  Trash2,
  ScanText,
} from 'lucide-react';

export const DocumentUploadSection = ({ onOcrComplete, disabled = false }) => {
  const { t, formatDigits } = useLocale();

  const [selectedFiles, setSelectedFiles] = useState([]);
  const [filePreviews, setFilePreviews] = useState([]);
  const [isProcessing, setIsProcessing] = useState(false);
  const [progressStatus, setProgressStatus] = useState(null);
  const [errorBanner, setErrorBanner] = useState('');

  const fileInputRef = useRef(null);
  const cameraInputRef = useRef(null);
  const previewUrlsRef = useRef(new Set());

  // Revoke object URLs on unmount to prevent memory leaks
  useEffect(() => {
    return () => {
      previewUrlsRef.current.forEach((url) => {
        try {
          URL.revokeObjectURL(url);
        } catch (_) {}
      });
      previewUrlsRef.current.clear();
    };
  }, []);

  const handleFilesAdded = (incomingFileList) => {
    setErrorBanner('');
    if (!incomingFileList || incomingFileList.length === 0) return;

    const newFiles = Array.from(incomingFileList);
    const combinedFiles = [...selectedFiles, ...newFiles];

    // Validate batch limits (count <= 5, combined size <= 25MB)
    const batchVal = validateUploadBatch(combinedFiles);
    if (!batchVal.isValid) {
      setErrorBanner(t(batchVal.errorKey));
      return;
    }

    const validFiles = [];
    const newPreviews = [];

    for (const file of newFiles) {
      const val = validateUploadFile(file);
      if (!val.isValid) {
        setErrorBanner(t(val.errorKey || 'ocr_err_invalid_type'));
        return;
      }
      validFiles.push(file);

      // Create preview URL
      try {
        const previewUrl = URL.createObjectURL(file);
        previewUrlsRef.current.add(previewUrl);
        newPreviews.push({
          file,
          name: file.name,
          sizeKb: Math.round(file.size / 1024),
          previewUrl,
        });
      } catch (err) {
        console.error('Failed to create preview for image:', err);
      }
    }

    setSelectedFiles((prev) => [...prev, ...validFiles]);
    setFilePreviews((prev) => [...prev, ...newPreviews]);
  };

  const handleRemoveFile = (indexToRemove) => {
    const previewToRemove = filePreviews[indexToRemove];
    if (previewToRemove?.previewUrl) {
      try {
        URL.revokeObjectURL(previewToRemove.previewUrl);
        previewUrlsRef.current.delete(previewToRemove.previewUrl);
      } catch (_) {}
    }

    setSelectedFiles((prev) => prev.filter((_, idx) => idx !== indexToRemove));
    setFilePreviews((prev) => prev.filter((_, idx) => idx !== indexToRemove));
    setErrorBanner('');
  };

  const handleClearAll = () => {
    filePreviews.forEach((item) => {
      if (item.previewUrl) {
        try {
          URL.revokeObjectURL(item.previewUrl);
        } catch (_) {}
      }
    });
    previewUrlsRef.current.clear();
    setSelectedFiles([]);
    setFilePreviews([]);
    setProgressStatus(null);
    setErrorBanner('');

    if (fileInputRef.current) fileInputRef.current.value = '';
    if (cameraInputRef.current) cameraInputRef.current.value = '';
  };

  const handleStartOcr = async () => {
    if (selectedFiles.length === 0) {
      setErrorBanner(t('ocr_err_no_file'));
      return;
    }

    setIsProcessing(true);
    setErrorBanner('');
    setProgressStatus({ percent: 0, text: t('ocr_status_loading_engine') });

    try {
      const result = await processDocumentsWithOcr(selectedFiles, (progress) => {
        let text = t('ocr_status_extracting');
        if (progress.status === 'loading_engine') {
          text = t('ocr_status_loading_engine');
        } else if (progress.status === 'recognizing') {
          text = t('ocr_status_recognizing', {
            current: formatDigits(progress.currentDoc),
            total: formatDigits(progress.totalDocs),
          });
        }

        setProgressStatus({
          percent: Math.round(progress.percent * 100),
          text,
        });
      });

      // Pass extracted results along with preview metadata to review modal
      if (onOcrComplete) {
        onOcrComplete({
          mergedFields: result.mergedFields,
          docResults: result.docResults,
          filePreviews: [...filePreviews],
          onClearSession: handleClearAll,
        });
      }
    } catch (err) {
      console.error('OCR processing error:', err.message);
      setErrorBanner(t('ocr_err_processing_failed'));
    } finally {
      setIsProcessing(false);
      setProgressStatus(null);
    }
  };

  return (
    <div
      className="card"
      style={{
        border: '1px solid var(--color-primary-light, #c7d2fe)',
        backgroundColor: 'var(--color-bg-subtle, #f8fafc)',
        marginBottom: '1.75rem',
      }}
    >
      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '0.75rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.625rem' }}>
          <div
            style={{
              width: 36,
              height: 36,
              borderRadius: '8px',
              backgroundColor: 'var(--color-primary-light, #e0e7ff)',
              color: 'var(--color-primary, #3b82f6)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <ScanText size={20} />
          </div>
          <div>
            <h3 style={{ margin: 0, fontSize: '1rem', fontWeight: 600 }}>
              {t('ocr_section_title')}
            </h3>
            <p style={{ margin: 0, fontSize: '0.8125rem', color: 'var(--color-text-muted)' }}>
              {t('ocr_section_desc')}
            </p>
          </div>
        </div>

        <span
          className="badge"
          style={{
            backgroundColor: '#ecfdf5',
            color: '#065f46',
            border: '1px solid #a7f3d0',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '0.375rem',
            fontSize: '0.75rem',
            padding: '0.25rem 0.5rem',
          }}
        >
          <ShieldCheck size={14} />
          <span>{t('ocr_privacy_badge')}</span>
        </span>
      </div>

      <p style={{ fontSize: '0.8125rem', color: 'var(--color-text-muted)', marginBottom: '1rem', lineHeight: 1.4 }}>
        {t('ocr_privacy_note')}
      </p>

      {errorBanner && (
        <AlertBanner type="danger" message={errorBanner} onDismiss={() => setErrorBanner('')} />
      )}

      {/* Hidden File Inputs */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept="image/jpeg,image/png,image/webp"
        style={{ display: 'none' }}
        onChange={(e) => handleFilesAdded(e.target.files)}
      />
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        capture="environment"
        style={{ display: 'none' }}
        onChange={(e) => handleFilesAdded(e.target.files)}
      />

      {/* Upload Action Buttons */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '1rem' }}>
        <button
          type="button"
          className="btn btn-outline"
          disabled={disabled || isProcessing}
          onClick={() => fileInputRef.current?.click()}
          style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem' }}
        >
          <Upload size={16} />
          <span>{t('ocr_btn_select_files')}</span>
        </button>

        <button
          type="button"
          className="btn btn-outline"
          disabled={disabled || isProcessing}
          onClick={() => cameraInputRef.current?.click()}
          style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem' }}
        >
          <Camera size={16} />
          <span>{t('ocr_btn_camera')}</span>
        </button>

        {selectedFiles.length > 0 && (
          <button
            type="button"
            className="btn btn-outline"
            disabled={disabled || isProcessing}
            onClick={handleClearAll}
            style={{ display: 'inline-flex', alignItems: 'center', gap: '0.375rem', color: '#dc2626' }}
          >
            <Trash2 size={15} />
            <span>{t('ocr_btn_clear')}</span>
          </button>
        )}
      </div>

      {/* Selected Image Thumbnails */}
      {filePreviews.length > 0 && (
        <div style={{ marginBottom: '1.25rem' }}>
          <div style={{ fontSize: '0.8125rem', fontWeight: 600, color: 'var(--color-text-muted)', marginBottom: '0.5rem' }}>
            {t('ocr_selected_count', { count: formatDigits(filePreviews.length) })}
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(130px, 1fr))',
              gap: '0.75rem',
            }}
          >
            {filePreviews.map((doc, idx) => (
              <div
                key={idx}
                style={{
                  position: 'relative',
                  border: '1px solid var(--color-card-border, #e2e8f0)',
                  borderRadius: '6px',
                  overflow: 'hidden',
                  backgroundColor: '#ffffff',
                }}
              >
                <div style={{ height: '80px', backgroundColor: '#f1f5f9', display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
                  <img
                    src={doc.previewUrl}
                    alt={doc.name}
                    style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                  />
                </div>

                <div style={{ padding: '0.375rem 0.5rem' }}>
                  <div
                    style={{
                      fontSize: '0.75rem',
                      fontWeight: 500,
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                    title={doc.name}
                  >
                    {doc.name}
                  </div>
                  <div style={{ fontSize: '0.6875rem', color: 'var(--color-text-muted)' }}>
                    {formatDigits(doc.sizeKb)} KB
                  </div>
                </div>

                {!isProcessing && (
                  <button
                    type="button"
                    onClick={() => handleRemoveFile(idx)}
                    aria-label="Remove image"
                    style={{
                      position: 'absolute',
                      top: '4px',
                      right: '4px',
                      width: '22px',
                      height: '22px',
                      borderRadius: '50%',
                      backgroundColor: 'rgba(0, 0, 0, 0.65)',
                      color: '#ffffff',
                      border: 'none',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      cursor: 'pointer',
                    }}
                  >
                    <X size={13} />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Processing Progress */}
      {isProcessing && progressStatus && (
        <div style={{ marginTop: '1rem', marginBottom: '1rem', padding: '0.75rem', backgroundColor: '#eff6ff', borderRadius: '6px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.375rem', fontSize: '0.875rem', color: '#1e40af' }}>
            <Loader2 size={16} className="spin-animate" />
            <span style={{ fontWeight: 500 }}>{progressStatus.text}</span>
            <span style={{ marginLeft: 'auto', fontWeight: 600 }}>{formatDigits(progressStatus.percent)}%</span>
          </div>

          <div style={{ width: '100%', height: '6px', backgroundColor: '#bfdbfe', borderRadius: '3px', overflow: 'hidden' }}>
            <div
              style={{
                width: `${progressStatus.percent}%`,
                height: '100%',
                backgroundColor: '#2563eb',
                transition: 'width 0.2s ease',
              }}
            />
          </div>
        </div>
      )}

      {/* Main Process Button */}
      {selectedFiles.length > 0 && !isProcessing && (
        <div style={{ display: 'flex', justifyContent: 'flex-start' }}>
          <button
            type="button"
            className="btn btn-primary"
            onClick={handleStartOcr}
            disabled={disabled || isProcessing}
            style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem' }}
          >
            <ScanText size={16} />
            <span>{t('ocr_btn_process')}</span>
          </button>
        </div>
      )}
    </div>
  );
};
