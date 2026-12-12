import { extractProfileFields, mergeExtractedFields } from '../utils/ocrExtractor.js';
import { extractForm1Fields, extractForm2Fields } from '../utils/formOcrExtractor.js';

export const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB per file limit
export const MAX_COMBINED_SIZE_BYTES = 25 * 1024 * 1024; // 25 MB total upload limit
export const MAX_FILE_COUNT = 5; // Maximum 5 files per session
export const MAX_DIMENSION_PX = 2500; // Max image dimension for canvas downscaling
export const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

/**
 * Validates an uploaded image file for type and size constraints.
 *
 * @param {File|Blob} file
 * @returns {{ isValid: boolean, errorKey?: string }}
 */
export function validateUploadFile(file) {
  if (!file) {
    return { isValid: false, errorKey: 'ocr_err_no_file' };
  }

  // Validate MIME type
  const isTypeAllowed = ALLOWED_IMAGE_TYPES.includes(file.type) ||
    /\.(jpe?g|png|webp)$/i.test(file.name || '');

  if (!isTypeAllowed) {
    return { isValid: false, errorKey: 'ocr_err_invalid_type' };
  }

  // Validate File Size
  if (file.size > MAX_FILE_SIZE_BYTES) {
    return { isValid: false, errorKey: 'ocr_err_file_too_large' };
  }

  return { isValid: true };
}

/**
 * Validates an entire batch of files for count and total combined size.
 *
 * @param {Array<File|Blob>} files
 * @returns {{ isValid: boolean, errorKey?: string }}
 */
export function validateUploadBatch(files) {
  if (!files || files.length === 0) {
    return { isValid: false, errorKey: 'ocr_err_no_file' };
  }

  if (files.length > MAX_FILE_COUNT) {
    return { isValid: false, errorKey: 'ocr_err_too_many_files' };
  }

  let totalSize = 0;
  for (const file of files) {
    const single = validateUploadFile(file);
    if (!single.isValid) {
      return single;
    }
    totalSize += (file.size || 0);
  }

  if (totalSize > MAX_COMBINED_SIZE_BYTES) {
    return { isValid: false, errorKey: 'ocr_err_total_size_too_large' };
  }

  return { isValid: true };
}

/**
 * Validates the binary magic bytes (file signature) of an image file.
 * Detects JPEG, PNG, and WebP signatures.
 *
 * @param {Blob|File} file
 * @returns {Promise<boolean>}
 */
export async function validateFileSignature(file) {
  if (!file || typeof file.slice !== 'function') return true;

  try {
    const slice = file.slice(0, 12);
    let bytes;

    if (typeof slice.arrayBuffer === 'function') {
      const buffer = await slice.arrayBuffer();
      bytes = new Uint8Array(buffer);
    } else {
      // Fallback for mock environments without arrayBuffer
      return true;
    }

    if (bytes.length < 4) return false;

    // JPEG signature: FF D8 FF
    if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) {
      return true;
    }

    // PNG signature: 89 50 4E 47 (0x89 'P' 'N' 'G')
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47) {
      return true;
    }

    // WebP signature: bytes 0-3 'RIFF' (0x52 0x49 0x46 0x46) and bytes 8-11 'WEBP' (0x57 0x45 0x42 0x50)
    if (
      bytes.length >= 12 &&
      bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
    ) {
      return true;
    }

    return false;
  } catch (err) {
    return false;
  }
}

/**
 * Downscales an image if its dimensions exceed MAX_DIMENSION_PX.
 * Preserves aspect ratio and prevents browser OOM errors during OCR.
 *
 * @param {File|Blob} file
 * @returns {Promise<Blob|File>}
 */
export async function downscaleImageIfNeeded(file) {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return file;
  }

  // If createImageBitmap or Image is not available, return file as is
  if (typeof createImageBitmap !== 'function' && typeof Image === 'undefined') {
    return file;
  }

  try {
    let width = 0;
    let height = 0;
    let source = null;

    if (typeof createImageBitmap === 'function') {
      source = await createImageBitmap(file);
      width = source.width;
      height = source.height;
    } else {
      source = await new Promise((resolve, reject) => {
        const img = new Image();
        const url = URL.createObjectURL(file);
        img.onload = () => {
          URL.revokeObjectURL(url);
          resolve(img);
        };
        img.onerror = (e) => {
          URL.revokeObjectURL(url);
          reject(e);
        };
        img.src = url;
      });
      width = source.naturalWidth || source.width;
      height = source.naturalHeight || source.height;
    }

    if (width <= MAX_DIMENSION_PX && height <= MAX_DIMENSION_PX) {
      if (source && typeof source.close === 'function') source.close();
      return file;
    }

    // Calculate scaled dimensions
    const ratio = Math.min(MAX_DIMENSION_PX / width, MAX_DIMENSION_PX / height);
    const targetWidth = Math.round(width * ratio);
    const targetHeight = Math.round(height * ratio);

    let scaledBlob;
    if (typeof OffscreenCanvas !== 'undefined') {
      const canvas = new OffscreenCanvas(targetWidth, targetHeight);
      const ctx = canvas.getContext('2d');
      ctx.drawImage(source, 0, 0, targetWidth, targetHeight);
      scaledBlob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 });
    } else {
      const canvas = document.createElement('canvas');
      canvas.width = targetWidth;
      canvas.height = targetHeight;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(source, 0, 0, targetWidth, targetHeight);
      scaledBlob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
    }

    if (source && typeof source.close === 'function') source.close();
    return scaledBlob || file;
  } catch (err) {
    // If downscaling fails (e.g. canvas error), fall back to original file safely
    return file;
  }
}

/**
 * Checks if browser environment supports necessary Web APIs for client-side OCR.
 */
export function isBrowserOcrSupported() {
  return typeof window !== 'undefined' &&
    typeof Worker !== 'undefined' &&
    typeof WebAssembly !== 'undefined' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function';
}

/**
 * Resolves local static asset path for Tesseract assets.
 */
function getLocalAssetUrl(path) {
  if (typeof window !== 'undefined' && window.location) {
    return new URL(path, window.location.origin).href;
  }
  return path;
}

/**
 * Initializes a local Tesseract worker using locally hosted worker, wasm core, and traineddata.
 *
 * Strictly privacy-first:
 * - Runs 100% in the user's browser.
 * - Does not send images, text, or requests to external servers.
 * - Suppresses logging of recognized text or document content.
 *
 * @param {Function} [onProgress] - Callback for numerical progress (0 to 1).
 * @returns {Promise<any>}
 */
export async function createLocalWorker(onProgress) {
  if (!isBrowserOcrSupported()) {
    throw new Error('Browser does not support client-side OCR (WebAssembly / Web Workers missing).');
  }

  // Dynamic import keeps initial bundle lightweight
  const { createWorker, OEM } = await import('tesseract.js');

  const worker = await createWorker(
    ['ben', 'eng'],
    OEM.LSTM_ONLY,
    {
      workerPath: getLocalAssetUrl('/tesseract/worker.min.js'),
      corePath: getLocalAssetUrl('/tesseract/core'),
      langPath: getLocalAssetUrl('/tessdata'),
      gzip: true,
      logger: (message) => {
        // Privacy safeguard: Only forward numerical progress, NEVER log document text
        if (message && typeof message.progress === 'number' && onProgress) {
          onProgress({
            status: message.status || 'processing',
            progress: Math.min(1, Math.max(0, message.progress)),
          });
        }
      },
    }
  );

  return worker;
}

/**
 * Performs local OCR on an array of files, extracting and combining profile fields.
 *
 * @param {Array<File|Blob>} files - Uploaded image files.
 * @param {Function} [onProgress] - Progress callback receiving { currentDoc, totalDocs, status, percent }.
 * @returns {Promise<{
 *   mergedFields: Record<string, { value: string, confidence: string, sourceDocIndex?: number, sourceDocName?: string }>,
 *   docResults: Array<{ docIndex: number, docName: string, textLength: number, confidence: number, fields: Record<string, any> }>
 * }>}
 */
export async function processDocumentsWithOcr(files, onProgress) {
  // Validate entire batch constraints first
  const batchVal = validateUploadBatch(files);
  if (!batchVal.isValid) {
    throw new Error(batchVal.errorKey || 'Invalid batch upload');
  }

  // Verify binary signatures
  for (const file of files) {
    const isSigValid = await validateFileSignature(file);
    if (!isSigValid) {
      throw new Error('ocr_err_invalid_signature');
    }
  }

  let worker = null;
  const docResults = [];

  try {
    if (onProgress) {
      onProgress({ currentDoc: 0, totalDocs: files.length, status: 'loading_engine', percent: 0 });
    }

    worker = await createLocalWorker((prog) => {
      if (onProgress && prog.status !== 'recognizing text') {
        onProgress({ currentDoc: 0, totalDocs: files.length, status: prog.status, percent: prog.progress * 0.1 });
      }
    });

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const docName = file.name || `Document ${i + 1}`;

      if (onProgress) {
        onProgress({
          currentDoc: i + 1,
          totalDocs: files.length,
          status: 'recognizing',
          percent: 0.1 + (i / files.length) * 0.8,
        });
      }

      // Downscale if oversized (> 2500px) to prevent OOM
      const processedImage = await downscaleImageIfNeeded(file);

      // Convert file/blob to direct Blob URL
      const objectUrl = URL.createObjectURL(processedImage);
      let recognitionResult;

      try {
        recognitionResult = await worker.recognize(objectUrl);
      } finally {
        URL.revokeObjectURL(objectUrl);
      }

      const ocrData = recognitionResult?.data || {};
      const rawText = ocrData.text || '';
      const confidence = typeof ocrData.confidence === 'number' ? ocrData.confidence : 0;

      // Extract profile fields from raw text
      const extractedFields = extractProfileFields(rawText, confidence);

      docResults.push({
        docIndex: i,
        docName,
        textLength: rawText.length,
        confidence,
        fields: extractedFields,
      });

      if (onProgress) {
        onProgress({
          currentDoc: i + 1,
          totalDocs: files.length,
          status: 'document_completed',
          percent: 0.1 + ((i + 1) / files.length) * 0.8,
        });
      }
    }

    // Merge extracted fields from all documents
    const mergedFields = mergeExtractedFields(docResults);

    if (onProgress) {
      onProgress({ currentDoc: files.length, totalDocs: files.length, status: 'complete', percent: 1.0 });
    }

    return {
      mergedFields,
      docResults,
    };
  } finally {
    if (worker) {
      try {
        await worker.terminate();
      } catch (termErr) {
        // Silently swallow termination errors on cleanup
      }
    }
  }
}

/**
 * Processes uploaded physical Form 1 or Form 2 images locally in the browser
 * using Tesseract.js (ben+eng), returning structured extracted fields and
 * cleaning up the worker immediately after processing.
 */
export async function processFormDocumentsWithOcr(files, formType = 'FORM_1', onProgress) {
  const batchCheck = validateUploadBatch(files);
  if (!batchCheck.isValid) {
    throw new Error(batchCheck.errorKey);
  }

  for (const file of files) {
    const isSigValid = await validateFileSignature(file);
    if (!isSigValid) {
      throw new Error('ocr_error_invalid_format');
    }
  }

  let worker = null;
  const rawResults = [];

  try {
    worker = await createLocalWorker((m) => {
      if (onProgress && m.status === 'recognizing text') {
        onProgress({ status: 'recognizing', percent: m.progress || 0 });
      }
    });

    for (let i = 0; i < files.length; i += 1) {
      const file = files[i];
      if (onProgress) {
        onProgress({ currentDoc: i + 1, totalDocs: files.length, status: 'preprocessing', percent: 0 });
      }
      const processed = await downscaleImageIfNeeded(file);
      const { data } = await worker.recognize(processed, {}, { tsv: true, text: true });
      rawResults.push({
        fileName: file.name,
        text: data?.text || '',
        tsv: data?.tsv || '',
        confidence: typeof data?.confidence === 'number' ? data.confidence : 0,
      });
    }

    const combinedText = rawResults.map((r) => r.text).join('\n');
    const combinedTsv = rawResults.map((r) => r.tsv).join('\n');
    const avgConfidence = rawResults.length > 0
      ? rawResults.reduce((sum, r) => sum + r.confidence, 0) / rawResults.length
      : 0;

    const extracted = formType === 'FORM_2'
      ? extractForm2Fields({ text: combinedText, tsv: combinedTsv, confidence: avgConfidence })
      : extractForm1Fields({ text: combinedText, tsv: combinedTsv, confidence: avgConfidence });

    if (onProgress) {
      onProgress({ currentDoc: files.length, totalDocs: files.length, status: 'complete', percent: 1.0 });
    }

    return { formType, rawResults, extracted };
  } finally {
    if (worker) {
      try {
        await worker.terminate();
      } catch {
        // Silently swallow termination errors on cleanup
      }
    }
  }
}
