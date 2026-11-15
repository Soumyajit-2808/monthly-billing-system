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
    Balagarh ICDS Project
    Centre Name: Miradanga Centre
    Centre No: 236
    AWC Code: 19338040813
    Worker Name: Sumitra Dutta
    Gram Panchayat: Guptipara No. 1
    Block: Balagarh
    District: Hooghly
  `;

  const extracted = extractProfileFields(sampleOcrText, 85);

  assert.strictEqual(extracted.centre_name.value, 'Miradanga Centre');
  assert.strictEqual(extracted.centre_name.confidence, 'high');

  assert.strictEqual(extracted.centre_no.value, '236');
  assert.strictEqual(extracted.centre_no.confidence, 'high');

  assert.strictEqual(extracted.awc_code.value, '19338040813');
  assert.strictEqual(extracted.awc_code.confidence, 'high');

  assert.strictEqual(extracted.worker_name.value, 'Sumitra Dutta');
  assert.strictEqual(extracted.worker_name.confidence, 'high');

  assert.strictEqual(extracted.project_name.value, 'Balagarh ICDS Project');
  assert.strictEqual(extracted.gram_panchayat.value, 'Guptipara No. 1');
  assert.strictEqual(extracted.block.value, 'Balagarh');
  assert.strictEqual(extracted.district.value, 'Hooghly');
});

test('ocrExtractor - 2. Extracts Bengali script details and Bengali numerals', () => {
  const sampleBengaliOcr = `
    পশ্চিমবঙ্গ সরকার
    আইসিডিএস প্রকল্প: বলাগড় আইসিডিএস প্রকল্প
    কেন্দ্রের নাম: মিরাডাঙ্গা অঙ্গনওয়াড়ি কেন্দ্র
    কেন্দ্র নং: ২৩৬
    কোড নং: ১৯৩৩৮০৪০৮১৩
    কর্মীর নাম: সুমিত্রা দত্ত
    গ্রাম পঞ্চায়েত: গুপ্তিপাড়া ১
    উন্নয়ন ব্লক: বলাগড়
    জেলা: হুগলী
  `;

  const extracted = extractProfileFields(sampleBengaliOcr, 80);

  assert.strictEqual(extracted.centre_name.value, 'মিরাডাঙ্গা অঙ্গনওয়াড়ি কেন্দ্র');
  assert.strictEqual(extracted.centre_no.value, '236', 'Bengali numerals ২৩৬ must convert to 236');
  assert.strictEqual(extracted.awc_code.value, '19338040813', 'Bengali numerals must convert to 19338040813');
  assert.strictEqual(extracted.worker_name.value, 'সুমিত্রা দত্ত');
  assert.strictEqual(extracted.project_name.value, 'বলাগড় আইসিডিএস প্রকল্প');
  assert.strictEqual(extracted.gram_panchayat.value, 'গুপ্তিপাড়া ১');
  assert.strictEqual(extracted.block.value, 'বলাগড়');
  assert.strictEqual(extracted.district.value, 'Hooghly', 'হুগলী recognized as Hooghly');
});

test('ocrExtractor - 3. Extracts Official Order & Administrative details', () => {
  const sampleOrderOcr = `
    GOVERNMENT OF WEST BENGAL
    OFFICE OF THE CHILD DEVELOPMENT PROJECT OFFICER
    BALAGARH ICDS PROJECT
    Centre Name: Miradanga AWC
    Centre No: 236
    AWC Code: 19338040813
    Worker Name: Sumitra Dutta
    Gram Panchayat: Guptipara No. 1
    Block: Balagarh
    District: Hooghly
  `;

  const extracted = extractProfileFields(sampleOrderOcr, 90);

  assert.strictEqual(extracted.centre_name.value, 'Miradanga AWC');
  assert.strictEqual(extracted.centre_name.confidence, 'high');
  assert.strictEqual(extracted.centre_no.value, '236');
  assert.strictEqual(extracted.awc_code.value, '19338040813');
  assert.strictEqual(extracted.worker_name.value, 'Sumitra Dutta');
  assert.strictEqual(extracted.project_name.value, 'BALAGARH ICDS PROJECT');
  assert.strictEqual(extracted.gram_panchayat.value, 'Guptipara No. 1');
  assert.strictEqual(extracted.block.value, 'Balagarh');
  assert.strictEqual(extracted.district.value, 'Hooghly');
});

test('ocrExtractor - 4. Multi-document combining: merges Centre info and Administrative hierarchy correctly', () => {
  // Document 1: Contains Centre name and Worker details
  const doc1Text = `
    Anganwadi Centre Name: Miradanga Centre
    Centre No: 236
    Worker Name: Sumitra Dutta
  `;

  // Document 2: Contains Administrative hierarchy & AWC Code
  const doc2Text = `
    Government of West Bengal
    Balagarh ICDS Project
    AWC Code: 19338040813
    Gram Panchayat: Guptipara No. 1
    Block: Balagarh
    District: Hooghly
  `;

  const doc1Extracted = extractProfileFields(doc1Text);
  const doc2Extracted = extractProfileFields(doc2Text);

  const merged = mergeExtractedFields([
    { docIndex: 0, docName: 'centre_register.jpg', fields: doc1Extracted },
    { docIndex: 1, docName: 'panchayat_order.png', fields: doc2Extracted },
  ]);

  // Fields from Document 1
  assert.strictEqual(merged.centre_name.value, 'Miradanga Centre');
  assert.strictEqual(merged.centre_name.sourceDocIndex, 0);
  assert.strictEqual(merged.centre_no.value, '236');
  assert.strictEqual(merged.worker_name.value, 'Sumitra Dutta');

  // Fields from Document 2
  assert.strictEqual(merged.awc_code.value, '19338040813');
  assert.strictEqual(merged.awc_code.sourceDocIndex, 1);
  assert.strictEqual(merged.project_name.value, 'Balagarh ICDS Project');
  assert.strictEqual(merged.gram_panchayat.value, 'Guptipara No. 1');
  assert.strictEqual(merged.block.value, 'Balagarh');
  assert.strictEqual(merged.district.value, 'Hooghly');
});

test('ocrExtractor - 5. Multi-document merging preserves stronger confidence extractions', () => {
  // Document A has high confidence AWC code
  const docA = {
    docIndex: 0,
    docName: 'certificate_clear.jpg',
    fields: {
      awc_code: { value: '19338040813', confidence: 'high' },
      centre_name: { value: 'Miradanga Centre', confidence: 'high' },
    },
  };

  // Document B has noisy/partial medium confidence AWC code
  const docB = {
    docIndex: 1,
    docName: 'noisy_scan.jpg',
    fields: {
      awc_code: { value: '19338040800', confidence: 'medium' },
      centre_name: { value: 'Miradanga Centre', confidence: 'medium' },
    },
  };

  const merged = mergeExtractedFields([docA, docB]);
  // High confidence from Doc A must win over medium from Doc B
  assert.strictEqual(merged.awc_code.value, '19338040813');
  assert.strictEqual(merged.awc_code.confidence, 'high');
  assert.strictEqual(merged.awc_code.sourceDocIndex, 0);
});

test('ocrExtractor - 6. Field validation handles AWC code', () => {
  // AWC code: exactly 11 numeric digits
  assert.strictEqual(validateOcrField('awc_code', '19338040813').isValid, true);
  assert.strictEqual(validateOcrField('awc_code', '12345').isValid, false);
  assert.strictEqual(validateOcrField('awc_code', '193380408134').isValid, false);
  assert.strictEqual(validateOcrField('awc_code', '1933804ABCD').isValid, false);

  // Administrative string fields are valid when non-empty
  assert.strictEqual(validateOcrField('centre_name', 'Miradanga').isValid, true);
  assert.strictEqual(validateOcrField('worker_name', 'Sumitra Dutta').isValid, true);
});
