import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateUploadFile,
  validateUploadBatch,
  validateFileSignature,
  isBrowserOcrSupported,
  MAX_FILE_SIZE_BYTES,
  MAX_COMBINED_SIZE_BYTES,
  MAX_FILE_COUNT,
  ALLOWED_IMAGE_TYPES,
} from './ocr.service.js';

test('ocrService - 1. File validation accepts valid JPEG, PNG, WebP formats under size limit', () => {
  const validJpeg = { name: 'passbook.jpg', type: 'image/jpeg', size: 1024 * 500 };
  const validPng = { name: 'cert.png', type: 'image/png', size: 1024 * 1024 * 2 };
  const validWebp = { name: 'doc.webp', type: 'image/webp', size: 1024 * 800 };

  assert.strictEqual(validateUploadFile(validJpeg).isValid, true);
  assert.strictEqual(validateUploadFile(validPng).isValid, true);
  assert.strictEqual(validateUploadFile(validWebp).isValid, true);
});

test('ocrService - 2. File validation rejects invalid formats and oversized files', () => {
  // Invalid formats
  const invalidPdf = { name: 'doc.pdf', type: 'application/pdf', size: 1024 * 100 };
  const invalidTxt = { name: 'notes.txt', type: 'text/plain', size: 1024 * 10 };
  const invalidExe = { name: 'malware.exe', type: 'application/x-msdownload', size: 1024 * 100 };

  const pdfRes = validateUploadFile(invalidPdf);
  assert.strictEqual(pdfRes.isValid, false);
  assert.strictEqual(pdfRes.errorKey, 'ocr_err_invalid_type');

  assert.strictEqual(validateUploadFile(invalidTxt).isValid, false);
  assert.strictEqual(validateUploadFile(invalidExe).isValid, false);

  // Oversized file (> 10 MB)
  const oversizedFile = { name: 'huge_scan.png', type: 'image/png', size: MAX_FILE_SIZE_BYTES + 1024 };
  const overRes = validateUploadFile(oversizedFile);
  assert.strictEqual(overRes.isValid, false);
  assert.strictEqual(overRes.errorKey, 'ocr_err_file_too_large');

  // Null file
  assert.strictEqual(validateUploadFile(null).isValid, false);
});

test('ocrService - 3. Environment check gracefully evaluates browser capabilities', () => {
  // In Node.js testing environment, window or Worker might not be defined
  const isSupported = isBrowserOcrSupported();
  assert.strictEqual(typeof isSupported, 'boolean');
});

test('ocrService - 4. Batch validation enforces max file count and total combined size limit', () => {
  // Empty batch
  assert.strictEqual(validateUploadBatch([]).isValid, false);
  assert.strictEqual(validateUploadBatch([]).errorKey, 'ocr_err_no_file');

  // Valid batch (3 files, total 6 MB)
  const validBatch = [
    { name: 'page1.jpg', type: 'image/jpeg', size: 2 * 1024 * 1024 },
    { name: 'page2.png', type: 'image/png', size: 2 * 1024 * 1024 },
    { name: 'page3.webp', type: 'image/webp', size: 2 * 1024 * 1024 },
  ];
  assert.strictEqual(validateUploadBatch(validBatch).isValid, true);

  // Exceeds max count (> 5 files)
  const tooManyFiles = Array.from({ length: 6 }, (_, i) => ({
    name: `doc_${i + 1}.jpg`,
    type: 'image/jpeg',
    size: 1024 * 100,
  }));
  const countRes = validateUploadBatch(tooManyFiles);
  assert.strictEqual(countRes.isValid, false);
  assert.strictEqual(countRes.errorKey, 'ocr_err_too_many_files');

  // Exceeds combined size limit (> 25 MB)
  const hugeBatch = [
    { name: 'doc1.jpg', type: 'image/jpeg', size: 9 * 1024 * 1024 },
    { name: 'doc2.jpg', type: 'image/jpeg', size: 9 * 1024 * 1024 },
    { name: 'doc3.jpg', type: 'image/jpeg', size: 8 * 1024 * 1024 },
  ]; // 26 MB
  const sizeRes = validateUploadBatch(hugeBatch);
  assert.strictEqual(sizeRes.isValid, false);
  assert.strictEqual(sizeRes.errorKey, 'ocr_err_total_size_too_large');
});

test('ocrService - 5. File signature (magic bytes) validation detects valid images and rejects spoofed files', async () => {
  // Helper to create mock blob with arrayBuffer
  const createMockBlob = (byteArr) => {
    const uint8 = new Uint8Array(byteArr);
    return {
      slice: (start, end) => ({
        arrayBuffer: async () => uint8.buffer.slice(start, end),
      }),
    };
  };

  // Valid JPEG magic bytes (FF D8 FF)
  const validJpeg = createMockBlob([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01]);
  assert.strictEqual(await validateFileSignature(validJpeg), true);

  // Valid PNG magic bytes (89 50 4E 47)
  const validPng = createMockBlob([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D]);
  assert.strictEqual(await validateFileSignature(validPng), true);

  // Valid WebP magic bytes (RIFF .... WEBP)
  const validWebp = createMockBlob([
    0x52, 0x49, 0x46, 0x46, // RIFF
    0x24, 0x00, 0x00, 0x00,
    0x57, 0x45, 0x42, 0x50, // WEBP
  ]);
  assert.strictEqual(await validateFileSignature(validWebp), true);

  // Spoofed EXE / PE binary (MZ: 4D 5A) disguised as image
  const spoofedExe = createMockBlob([0x4D, 0x5A, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00, 0x04, 0x00, 0x00, 0x00]);
  assert.strictEqual(await validateFileSignature(spoofedExe), false);

  // Corrupted / truncated buffer
  const corrupted = createMockBlob([0x00, 0x01]);
  assert.strictEqual(await validateFileSignature(corrupted), false);
});
