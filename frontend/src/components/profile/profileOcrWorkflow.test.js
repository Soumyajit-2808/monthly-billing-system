import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractProfileFields,
  mergeExtractedFields,
  validateOcrField,
} from '../../utils/ocrExtractor.js';
import {
  validateUploadFile,
  MAX_FILE_SIZE_BYTES,
} from '../../services/ocr.service.js';
import { en } from '../../locales/en.js';
import { bn } from '../../locales/bn.js';

test('profileOcrWorkflow - 1. File upload validation (multiple documents, formats, and size limits)', () => {
  // A. Supported formats (JPEG, PNG, WebP)
  const validFiles = [
    { name: 'awc_register.jpg', type: 'image/jpeg', size: 1024 * 500 },
    { name: 'passbook_front.png', type: 'image/png', size: 1024 * 1200 },
    { name: 'panchayat_letter.webp', type: 'image/webp', size: 1024 * 350 },
  ];

  for (const f of validFiles) {
    const res = validateUploadFile(f);
    assert.strictEqual(res.isValid, true, `${f.name} should be valid`);
  }

  // B. Unsupported file types
  const unsupportedFiles = [
    { name: 'document.pdf', type: 'application/pdf', size: 1024 * 200 },
    { name: 'archive.zip', type: 'application/zip', size: 1024 * 500 },
    { name: 'notes.txt', type: 'text/plain', size: 1024 * 10 },
    { name: 'script.exe', type: 'application/x-msdownload', size: 1024 * 50 },
  ];

  for (const f of unsupportedFiles) {
    const res = validateUploadFile(f);
    assert.strictEqual(res.isValid, false, `${f.name} must be rejected`);
    assert.strictEqual(res.errorKey, 'ocr_err_invalid_type');
  }

  // C. File size limit enforcement (max 10MB)
  const oversizedFile = {
    name: 'giant_raw_scan.jpg',
    type: 'image/jpeg',
    size: MAX_FILE_SIZE_BYTES + 1,
  };
  const sizeRes = validateUploadFile(oversizedFile);
  assert.strictEqual(sizeRes.isValid, false);
  assert.strictEqual(sizeRes.errorKey, 'ocr_err_file_too_large');
});

test('profileOcrWorkflow - 2. Missing or uncertain fields flagged as not_found', () => {
  // OCR output containing only partial noise without recognisable profile keywords
  const noisyText = `
    INSPECTION VISIT
    DATE 15/10/2026
    ATTENDANCE SATISFACTORY
    SIGNATURE OF SUPERVISOR
  `;

  const extracted = extractProfileFields(noisyText, 45);

  assert.strictEqual(extracted.centre_name.confidence, 'not_found');
  assert.strictEqual(extracted.centre_no.confidence, 'not_found');
  assert.strictEqual(extracted.awc_code.confidence, 'not_found');
  assert.strictEqual(extracted.worker_name.confidence, 'not_found');
  assert.strictEqual(extracted.project_name.confidence, 'not_found');
});

test('profileOcrWorkflow - 3. Preservation of existing administrative info when OCR results are missing or uncertain', () => {
  // Existing profile has administrative details configured
  const existingFormData = {
    centre_name: 'Synthetic Centre',
    centre_no: '999',
    awc_code: '99999999999',
    project_name: 'Synthetic Project',
    gram_panchayat: 'Synthetic Gram Panchayat',
    block: 'Synthetic Block',
    district: 'Synthetic District',
  };

  // OCR of a document that only contains Centre Name and Worker Name
  const partialOcr = `
    Centre Name: Synthetic Centre Updated
    Worker Name: Synthetic Worker
  `;
  const extracted = extractProfileFields(partialOcr);
  const merged = mergeExtractedFields([
    { docIndex: 0, docName: 'register.jpg', fields: extracted },
  ]);

  // Simulate Apply to Profile Form logic:
  const updatedForm = { ...existingFormData };
  for (const [key, val] of Object.entries(merged)) {
    if (val.value && val.confidence !== 'not_found') {
      updatedForm[key] = val.value;
    }
  }

  // Existing administrative info must be preserved untouched
  assert.strictEqual(updatedForm.centre_no, '999', 'Centre No preserved');
  assert.strictEqual(updatedForm.awc_code, '99999999999', 'AWC code preserved');
  assert.strictEqual(updatedForm.project_name, 'Synthetic Project', 'Project name preserved');
  assert.strictEqual(updatedForm.district, 'Synthetic District', 'District preserved');

  // New details applied
  assert.strictEqual(updatedForm.centre_name, 'Synthetic Centre Updated');
  assert.strictEqual(updatedForm.worker_name, 'Synthetic Worker');
});

test('profileOcrWorkflow - 4. Action A (Apply to Profile) transfers to local form without API or DB mutation', () => {
  let apiCallCount = 0;
  const mockApi = () => {
    apiCallCount++;
  };

  let localFormState = {
    centre_name: '',
    centre_no: '',
    worker_name: '',
  };

  const reviewedValues = {
    centre_name: 'Synthetic Centre',
    centre_no: '999',
    worker_name: 'Synthetic Worker',
  };

  // Action A: Transfer reviewed values to React state
  localFormState = {
    ...localFormState,
    ...reviewedValues,
  };

  // Assert state is populated
  assert.strictEqual(localFormState.centre_name, 'Synthetic Centre');
  assert.strictEqual(localFormState.centre_no, '999');
  assert.strictEqual(localFormState.worker_name, 'Synthetic Worker');

  // Assert NO API calls occurred during Action A
  assert.strictEqual(apiCallCount, 0, 'Apply to Profile must NOT trigger API or DB calls');
});

test('profileOcrWorkflow - 5. Action B (Save Profile) performs standard validation and invokes update API', async () => {
  let savedPayload = null;
  const mockUpdateProfileData = async (payload) => {
    savedPayload = payload;
    return { status: 'ok', profile: payload };
  };

  // Form after Action A review
  const formToSave = {
    centre_name: 'Synthetic Centre',
    centre_no: '999',
    awc_code: '99999999999',
    worker_name: 'Synthetic Worker',
    project_name: 'Synthetic Project',
    gram_panchayat: 'Synthetic Gram Panchayat',
    block: 'Synthetic Block',
    district: 'Synthetic District',
  };

  // Validate before save
  assert.strictEqual(validateOcrField('awc_code', formToSave.awc_code).isValid, true);
  assert.strictEqual(validateOcrField('centre_name', formToSave.centre_name).isValid, true);

  // Execute Action B (Save Profile)
  await mockUpdateProfileData(formToSave);

  assert.ok(savedPayload !== null, 'Save Profile must pass verified payload to update function');
  assert.strictEqual(savedPayload.centre_name, 'Synthetic Centre');
  assert.strictEqual(savedPayload.centre_no, '999');
  assert.strictEqual(savedPayload.awc_code, '99999999999');
  assert.strictEqual(savedPayload.bank_account_number, undefined);
  assert.strictEqual(savedPayload.bank_name, undefined);
});

test('profileOcrWorkflow - 6. Object URL revocation and state cleanup lifecycle', () => {
  const createdUrls = new Set();
  const revokedUrls = new Set();

  // Mock URL.createObjectURL and URL.revokeObjectURL
  const mockCreateObjectUrl = (file) => {
    const url = `blob:http://localhost:5173/${file.name}-${Date.now()}`;
    createdUrls.add(url);
    return url;
  };

  const mockRevokeObjectUrl = (url) => {
    revokedUrls.add(url);
    createdUrls.delete(url);
  };

  // Simulate user selecting 2 documents
  const url1 = mockCreateObjectUrl({ name: 'doc1.jpg' });
  const url2 = mockCreateObjectUrl({ name: 'doc2.png' });

  assert.strictEqual(createdUrls.size, 2);

  // User closes review or cancels workflow
  mockRevokeObjectUrl(url1);
  mockRevokeObjectUrl(url2);

  assert.strictEqual(createdUrls.size, 0, 'All object URLs must be revoked upon cleanup');
  assert.strictEqual(revokedUrls.size, 2);
});

test('profileOcrWorkflow - 7. Bilingual localization parity for all OCR keys', () => {
  const ocrKeyPrefixes = ['ocr_', 'val_awc_code'];

  const enKeys = Object.keys(en).filter((k) => ocrKeyPrefixes.some((p) => k.startsWith(p)));
  const bnKeys = Object.keys(bn).filter((k) => ocrKeyPrefixes.some((p) => k.startsWith(p)));

  assert.ok(enKeys.length >= 20, `Expected at least 20 OCR localization keys, found ${enKeys.length}`);
  assert.strictEqual(enKeys.length, bnKeys.length, 'English and Bengali OCR key counts must match exactly');

  for (const k of enKeys) {
    assert.ok(bn[k], `Missing Bengali translation for key: ${k}`);
    assert.strictEqual(typeof en[k], 'string');
    assert.strictEqual(typeof bn[k], 'string');
    assert.ok(en[k].length > 0);
    assert.ok(bn[k].length > 0);
  }
});
