import { toEnglishDigits } from './formatters.js';

/**
 * Known West Bengal Districts (English & Bengali).
 */
const KNOWN_DISTRICTS = [
  { match: /(?:hooghly|hugli|হুগলী|হুগলি)/i, canonical: 'Hooghly' },
  { match: /(?:purba\s*bardhaman|east\s*burdwan|পূর্ব\s*বর্ধমান)/i, canonical: 'Purba Bardhaman' },
  { match: /(?:paschim\s*bardhaman|west\s*burdwan|পশ্চিম\s*বর্ধমান)/i, canonical: 'Paschim Bardhaman' },
  { match: /(?:howrah|হাওড়া)/i, canonical: 'Howrah' },
  { match: /(?:north\s*24\s*parganas|উত্তর\s*২৪\s*পরগনা)/i, canonical: 'North 24 Parganas' },
  { match: /(?:south\s*24\s*parganas|দক্ষিণ\s*২৪\s*পরগনা)/i, canonical: 'South 24 Parganas' },
  { match: /(?:bankura|বাঁকুড়া)/i, canonical: 'Bankura' },
  { match: /(?:birbhum|বীরভূম)/i, canonical: 'Birbhum' },
  { match: /(?:nadia|নদিয়া|নদীয়া)/i, canonical: 'Nadia' },
  { match: /(?:murshidabad|মুর্শিদাবাদ)/i, canonical: 'Murshidabad' },
  { match: /(?:malda|মালদা|মালদহ)/i, canonical: 'Malda' },
  { match: /(?:purulia|পুরুলিয়া)/i, canonical: 'Purulia' },
  { match: /(?:kolkata|কলকাতা)/i, canonical: 'Kolkata' },
  { match: /(?:darjeeling|দার্জিলিং)/i, canonical: 'Darjeeling' },
  { match: /(?:jalpaiguri|জলপাইগুড়ি)/i, canonical: 'Jalpaiguri' },
  { match: /(?:cooch\s*behar|কোচবিহার)/i, canonical: 'Cooch Behar' },
];

/**
 * Cleans extracted text by trimming punctuation, labels, and extra spaces.
 */
function cleanText(str) {
  if (!str) return '';
  return str
    .replace(/^[:\-–—\s.,;|]+/, '')
    .replace(/[:\-–—\s.,;|]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Priority rank for confidence comparison.
 */
const CONFIDENCE_RANK = {
  high: 3,
  medium: 2,
  low: 1,
  not_found: 0,
};

/**
 * Extracts individual profile fields from OCR text using regex patterns and heuristics.
 * Focuses strictly on administrative centre hierarchy fields required for physical billing forms.
 *
 * @param {string} rawText - OCR output text.
 * @param {number} [overallConfidence=0] - Tesseract overall confidence (0-100).
 * @returns {Record<string, { value: string, confidence: 'high'|'medium'|'low'|'not_found', rawMatch?: string }>}
 */
export function extractProfileFields(rawText, overallConfidence = 0) {
  const result = {
    centre_name: { value: '', confidence: 'not_found' },
    centre_no: { value: '', confidence: 'not_found' },
    awc_code: { value: '', confidence: 'not_found' },
    worker_name: { value: '', confidence: 'not_found' },
    project_name: { value: '', confidence: 'not_found' },
    gram_panchayat: { value: '', confidence: 'not_found' },
    block: { value: '', confidence: 'not_found' },
    district: { value: '', confidence: 'not_found' },
  };

  if (!rawText || typeof rawText !== 'string') {
    return result;
  }

  const text = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);

  // Helper to set field if candidate has higher or equal confidence
  const setField = (key, value, confidence, rawMatch) => {
    if (!value) return;
    const currentRank = CONFIDENCE_RANK[result[key].confidence] || 0;
    const candidateRank = CONFIDENCE_RANK[confidence] || 0;
    if (candidateRank > currentRank || (candidateRank === currentRank && !result[key].value)) {
      result[key] = { value: cleanText(value), confidence, rawMatch };
    }
  };

  // 1. LINE-BY-LINE LABEL PARSING
  for (const line of lines) {
    const colonIdx = line.search(/[:\-–—]/);

    if (colonIdx > 0) {
      const label = line.substring(0, colonIdx).trim();
      const val = cleanText(line.substring(colonIdx + 1));

      if (val) {
        // A. Centre Name
        if (/(?:centre\s*name|center\s*name|name\s*of\s*centre|name\s*of\s*center|anganwadi\s*centre(?:\s*name)?|অঙ্গনওয়াড়ি\s*কেন্দ্র(?:ের\s*নাম)?|কেন্দ্রের\s*নাম|কেন্দ্র\s*নাম)/i.test(label)) {
          setField('centre_name', val, 'high', line);
        }

        // B. Centre No
        if (/(?:centre\s*(?:no|num|number|#)?|center\s*(?:no|num|number|#)?|কেন্দ্র\s*(?:নং|নম্বর|সংখ্যা)|কে\.\s*নং)/i.test(label)) {
          const digits = toEnglishDigits(val).replace(/\D/g, '');
          if (digits.length >= 1 && digits.length <= 4) {
            setField('centre_no', digits, 'high', line);
          }
        }

        // C. AWC Code
        if (/(?:awc\s*code|centre\s*code|center\s*code|কোড\s*(?:নং|নম্বর)?|কেন্দ্র\s*কোড|কোড)/i.test(label)) {
          const digits = toEnglishDigits(val).replace(/\D/g, '');
          if (digits.length === 11) {
            setField('awc_code', digits, 'high', line);
          }
        }

        // D. Worker Name
        if (/(?:worker\s*(?:name)?|name\s*of\s*worker|aww\s*(?:name)?|কর্মী(?:র\s*নাম)?|অঙ্গনওয়াড়ি\s*কর্মী|সহায়িকার\s*নাম)/i.test(label)) {
          setField('worker_name', val, 'high', line);
        }

        // E. Project Name
        if (/(?:icds\s*project|project\s*(?:name)?|name\s*of\s*project|আইসিডিএস\s*প্রকল্প|প্রকল্পের\s*নাম|প্রকল্প)/i.test(label)) {
          setField('project_name', val, 'high', line);
        }

        // F. Gram Panchayat
        if (/(?:gram\s*panchayat|g\.?p\.?\s*(?:name)?|panchayat|গ্রাম\s*পঞ্চায়েত|গ্রাম\s*পঞ্চায়েত|জি\.?পি\.?)/i.test(label)) {
          setField('gram_panchayat', val, 'high', line);
        }

        // G. Block
        if (/(?:c\.?d\.?\s*block|block\s*(?:name)?|ব্লক|উন্নয়ন\s*ব্লক)/i.test(label)) {
          setField('block', val, 'high', line);
        }

        // H. District
        if (/(?:district|dist\.?|জেলা|জেলার\s*নাম)/i.test(label)) {
          let distVal = val;
          for (const kd of KNOWN_DISTRICTS) {
            if (kd.match.test(val)) {
              distVal = kd.canonical;
              break;
            }
          }
          setField('district', distVal, 'high', line);
        }
      }
    } else {
      // Unlabeled single-line heuristics:
      // Line represents Project Name? (e.g. "Synthetic ICDS Project" or "সিন্থেটিক আইসিডিএস প্রকল্প")
      if (/(?:icds\s*project|আইসিডিএস\s*প্রকল্প)/i.test(line) && !/(?:officer|director|office|department)/i.test(line)) {
        setField('project_name', line, 'high', line);
      }
    }
  }

  // 2. DOCUMENT-WIDE PATTERN MATCHING FALLBACKS

  // A. AWC Code fallback (Keyword embedded in line or standalone 11-digit starting with 19)
  if (result.awc_code.confidence === 'not_found') {
    const awcMatch = text.match(/(?:awc\s*code|centre\s*code|center\s*code|কোড\s*(?:নং|নম্বর)?|কেন্দ্র\s*কোড)\s*[:.\-–—\s]*([0-9০-৯]{11})/i);
    if (awcMatch) {
      setField('awc_code', toEnglishDigits(awcMatch[1]), 'high', awcMatch[0]);
    } else {
      const wbAwcMatch = text.match(/(?:^|[^\d০-৯])(19[0-9০-৯]{9})(?=[^\d০-৯]|$)/);
      if (wbAwcMatch) {
        setField('awc_code', toEnglishDigits(wbAwcMatch[1]), 'medium', wbAwcMatch[0]);
      }
    }
  }

  // B. Centre No fallback
  if (result.centre_no.confidence === 'not_found') {
    const centreNoMatch = text.match(/(?:centre\s*(?:no|num|number|#)|center\s*(?:no|num|number|#)|কেন্দ্র\s*(?:নং|নম্বর|সংখ্যা)|কে\.\s*নং)\s*[:.\-–—\s]*([0-9০-৯]{1,4})(?=[^\d০-৯]|$)/i);
    if (centreNoMatch) {
      setField('centre_no', toEnglishDigits(centreNoMatch[1]), 'high', centreNoMatch[0]);
    }
  }

  // C. District fallback (match known districts anywhere in text)
  if (result.district.confidence === 'not_found') {
    for (const kd of KNOWN_DISTRICTS) {
      if (kd.match.test(text)) {
        setField('district', kd.canonical, 'medium', kd.canonical);
        break;
      }
    }
  }

  // D. Centre Name fallback (e.g. "Synthetic AWC" or "সিন্থেটিক অঙ্গনওয়াড়ি কেন্দ্র")
  if (result.centre_name.confidence === 'not_found') {
    const cMatch = text.match(/([^\n]+(?:anganwadi\s*centre|awc|অঙ্গনওয়াড়ি\s*কেন্দ্র)[^\n]*)/i);
    if (cMatch && cMatch[1].length < 80) {
      setField('centre_name', cMatch[1].trim(), 'medium', cMatch[0]);
    }
  }

  // E. Project fallback
  if (result.project_name.confidence === 'not_found') {
    const pMatch = text.match(/([^\n]+(?:icds\s*project|আইসিডিএস\s*প্রকল্প)[^\n]*)/i);
    if (pMatch && pMatch[1].length < 80) {
      setField('project_name', pMatch[1].trim(), 'medium', pMatch[0]);
    }
  }

  return result;
}

/**
 * Merges extracted fields from multiple document OCR passes.
 * Uses highest confidence wins, with document index tracking.
 *
 * @param {Array<{ docIndex: number, docName: string, fields: Record<string, any> }>} docResults
 * @returns {Record<string, { value: string, confidence: string, sourceDocIndex?: number, sourceDocName?: string }>}
 */
export function mergeExtractedFields(docResults) {
  if (!docResults || docResults.length === 0) {
    return extractProfileFields('');
  }

  const merged = {};
  const sampleFields = docResults[0]?.fields || extractProfileFields('');

  for (const key of Object.keys(sampleFields)) {
    merged[key] = { value: '', confidence: 'not_found' };
  }

  for (const doc of docResults) {
    const { docIndex, docName, fields } = doc;
    if (!fields) continue;

    for (const [key, candidate] of Object.entries(fields)) {
      if (!candidate || candidate.confidence === 'not_found') continue;

      const current = merged[key];
      const currentRank = CONFIDENCE_RANK[current.confidence] || 0;
      const candidateRank = CONFIDENCE_RANK[candidate.confidence] || 0;

      if (candidateRank > currentRank) {
        merged[key] = {
          value: candidate.value,
          confidence: candidate.confidence,
          sourceDocIndex: docIndex,
          sourceDocName: docName,
        };
      } else if (candidateRank === currentRank) {
        // Equal rank: prefer non-empty over empty, or longer/more informative
        if (!current.value || candidate.value.length > current.value.length) {
          merged[key] = {
            value: candidate.value,
            confidence: candidate.confidence,
            sourceDocIndex: docIndex,
            sourceDocName: docName,
          };
        }
      }
    }
  }

  return merged;
}

/**
 * Validates an extracted field according to business rules.
 *
 * @param {string} fieldName - Field name.
 * @param {string} value - Extracted or edited value.
 * @returns {{ isValid: boolean, errorKey?: string }}
 */
export function validateOcrField(fieldName, value) {
  if (!value) return { isValid: true };

  const clean = String(value).trim();

  if (fieldName === 'awc_code') {
    const digits = toEnglishDigits(clean);
    if (digits.length > 0 && !/^\d{11}$/.test(digits)) {
      return { isValid: false, errorKey: 'val_awc_code_format' };
    }
  }

  return { isValid: true };
}
