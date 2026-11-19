import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractProfileFields,
  mergeExtractedFields,
  validateOcrField,
} from './ocrExtractor.js';

test('ocrExtractor - 1. Extracts English Centre & Administrative details', () => {
  const sampleOcrText = `
    GOVERNMENT OF WEST BENGAL
    DEPARTMENT OF WOMEN & CHILD DEVELOPMENT
    Synthetic ICDS Project
    Centre Name: Synthetic Centre
    Centre No: 999
    AWC Code: 99999999999
    Worker Name: Synthetic Worker
    Gram Panchayat: Synthetic Gram Panchayat
    Block: Synthetic Block
    District: Hooghly
  `;

  const extracted = extractProfileFields(sampleOcrText, 85);

  assert.strictEqual(extracted.centre_name.value, 'Synthetic Centre');
  assert.strictEqual(extracted.centre_name.confidence, 'high');

  assert.strictEqual(extracted.centre_no.value, '999');
  assert.strictEqual(extracted.centre_no.confidence, 'high');

  assert.strictEqual(extracted.awc_code.value, '99999999999');
  assert.strictEqual(extracted.awc_code.confidence, 'high');

  assert.strictEqual(extracted.worker_name.value, 'Synthetic Worker');
  assert.strictEqual(extracted.worker_name.confidence, 'high');

  assert.strictEqual(extracted.project_name.value, 'Synthetic ICDS Project');
  assert.strictEqual(extracted.gram_panchayat.value, 'Synthetic Gram Panchayat');
  assert.strictEqual(extracted.block.value, 'Synthetic Block');
  assert.strictEqual(extracted.district.value, 'Hooghly');
});

test('ocrExtractor - 2. Extracts Bengali script details and Bengali numerals', () => {
  const sampleBengaliOcr = `
    পশ্চিমবঙ্গ সরকার
    আইসিডিএস প্রকল্প: সিন্থেটিক আইসিডিএস প্রকল্প
    কেন্দ্রের নাম: সিন্থেটিক অঙ্গনওয়াড়ি কেন্দ্র
    কেন্দ্র নং: ৯৯৯
    কোড নং: ৯৯৯৯৯৯৯৯৯৯৯
    কর্মীর নাম: সিন্থেটিক কর্মী
    গ্রাম পঞ্চায়েত: সিন্থেটিক পঞ্চায়েত
    উন্নয়ন ব্লক: সিন্থেটিক ব্লক
    জেলা: হুগলী
  `;

  const extracted = extractProfileFields(sampleBengaliOcr, 80);

  assert.strictEqual(extracted.centre_name.value, 'সিন্থেটিক অঙ্গনওয়াড়ি কেন্দ্র');
  assert.strictEqual(extracted.centre_no.value, '999', 'Bengali numerals ৯৯৯ must convert to 999');
  assert.strictEqual(extracted.awc_code.value, '99999999999', 'Bengali numerals must convert to 99999999999');
  assert.strictEqual(extracted.worker_name.value, 'সিন্থেটিক কর্মী');
  assert.strictEqual(extracted.project_name.value, 'সিন্থেটিক আইসিডিএস প্রকল্প');
  assert.strictEqual(extracted.gram_panchayat.value, 'সিন্থেটিক পঞ্চায়েত');
  assert.strictEqual(extracted.block.value, 'সিন্থেটিক ব্লক');
  assert.strictEqual(extracted.district.value, 'Hooghly', 'হুগলী recognized as Hooghly');
});

test('ocrExtractor - 3. Extracts Official Order & Administrative details', () => {
  const sampleOrderOcr = `
    GOVERNMENT OF WEST BENGAL
    OFFICE OF THE CHILD DEVELOPMENT PROJECT OFFICER
    SYNTHETIC ICDS PROJECT
    Centre Name: Synthetic AWC
    Centre No: 999
    AWC Code: 99999999999
    Worker Name: Synthetic Worker
    Gram Panchayat: Synthetic Gram Panchayat
    Block: Synthetic Block
    District: Hooghly
  `;

  const extracted = extractProfileFields(sampleOrderOcr, 90);

  assert.strictEqual(extracted.centre_name.value, 'Synthetic AWC');
  assert.strictEqual(extracted.centre_name.confidence, 'high');
  assert.strictEqual(extracted.centre_no.value, '999');
  assert.strictEqual(extracted.awc_code.value, '99999999999');
  assert.strictEqual(extracted.worker_name.value, 'Synthetic Worker');
  assert.strictEqual(extracted.project_name.value, 'SYNTHETIC ICDS PROJECT');
  assert.strictEqual(extracted.gram_panchayat.value, 'Synthetic Gram Panchayat');
  assert.strictEqual(extracted.block.value, 'Synthetic Block');
  assert.strictEqual(extracted.district.value, 'Hooghly');
});

test('ocrExtractor - 4. Multi-document combining: merges Centre info and Administrative hierarchy correctly', () => {
  // Document 1: Contains Centre name and Worker details
  const doc1Text = `
    Anganwadi Centre Name: Synthetic Centre
    Centre No: 999
    Worker Name: Synthetic Worker
  `;

  // Document 2: Contains Administrative hierarchy & AWC Code
  const doc2Text = `
    Government of West Bengal
    Synthetic ICDS Project
    AWC Code: 99999999999
    Gram Panchayat: Synthetic Gram Panchayat
    Block: Synthetic Block
    District: Hooghly
  `;

  const doc1Extracted = extractProfileFields(doc1Text);
  const doc2Extracted = extractProfileFields(doc2Text);

  const merged = mergeExtractedFields([
    { docIndex: 0, docName: 'centre_register.jpg', fields: doc1Extracted },
    { docIndex: 1, docName: 'panchayat_order.png', fields: doc2Extracted },
  ]);

  // Fields from Document 1
  assert.strictEqual(merged.centre_name.value, 'Synthetic Centre');
  assert.strictEqual(merged.centre_name.sourceDocIndex, 0);
  assert.strictEqual(merged.centre_no.value, '999');
  assert.strictEqual(merged.worker_name.value, 'Synthetic Worker');

  // Fields from Document 2
  assert.strictEqual(merged.awc_code.value, '99999999999');
  assert.strictEqual(merged.awc_code.sourceDocIndex, 1);
  assert.strictEqual(merged.project_name.value, 'Synthetic ICDS Project');
  assert.strictEqual(merged.gram_panchayat.value, 'Synthetic Gram Panchayat');
  assert.strictEqual(merged.block.value, 'Synthetic Block');
  assert.strictEqual(merged.district.value, 'Hooghly');
});

test('ocrExtractor - 5. Multi-document merging preserves stronger confidence extractions', () => {
  // Document A has high confidence AWC code
  const docA = {
    docIndex: 0,
    docName: 'certificate_clear.jpg',
    fields: {
      awc_code: { value: '99999999999', confidence: 'high' },
      centre_name: { value: 'Synthetic Centre', confidence: 'high' },
    },
  };

  // Document B has noisy/partial medium confidence AWC code
  const docB = {
    docIndex: 1,
    docName: 'noisy_scan.jpg',
    fields: {
      awc_code: { value: '99999999900', confidence: 'medium' },
      centre_name: { value: 'Synthetic Centre', confidence: 'medium' },
    },
  };

  const merged = mergeExtractedFields([docA, docB]);
  // High confidence from Doc A must win over medium from Doc B
  assert.strictEqual(merged.awc_code.value, '99999999999');
  assert.strictEqual(merged.awc_code.confidence, 'high');
  assert.strictEqual(merged.awc_code.sourceDocIndex, 0);
});

test('ocrExtractor - 6. Field validation handles AWC code', () => {
  // AWC code: exactly 11 numeric digits
  assert.strictEqual(validateOcrField('awc_code', '99999999999').isValid, true);
  assert.strictEqual(validateOcrField('awc_code', '12345').isValid, false);
  assert.strictEqual(validateOcrField('awc_code', '999999999999').isValid, false);
  assert.strictEqual(validateOcrField('awc_code', '9999999ABCD').isValid, false);

  // Administrative string fields are valid when non-empty
  assert.strictEqual(validateOcrField('centre_name', 'Synthetic Centre').isValid, true);
  assert.strictEqual(validateOcrField('worker_name', 'Synthetic Worker').isValid, true);
});
