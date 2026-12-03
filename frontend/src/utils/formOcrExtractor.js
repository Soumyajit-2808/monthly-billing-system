/**
 * Local Form 1 & Form 2 OCR Extractor
 *
 * Extracts handwritten/printed Bengali and English numerals from Tesseract
 * plain text and TSV word-coordinate output into structured Form 1 and Form 2
 * review fields. Never invents missing values or overwrites calculated totals.
 */

export const EXTRACTION_STATUS = {
  RECOGNIZED: 'recognized',
  LOW_CONFIDENCE: 'low_confidence',
  NOT_FOUND: 'not_found',
  AMBIGUOUS: 'ambiguous',
  POSSIBLY_CROSSED_OUT: 'possibly_crossed_out',
};

export const LOW_CONFIDENCE_THRESHOLD = 65;

const BENGALI_TO_ENGLISH_DIGITS = {
  '০': '0',
  '১': '1',
  '২': '2',
  '৩': '3',
  '৪': '4',
  '৫': '5',
  '৬': '6',
  '৭': '7',
  '৮': '8',
  '৯': '9',
};

/**
 * Normalizes Bengali numerals (০-৯) to English ASCII digits (0-9).
 */
export function normalizeNumerals(input) {
  if (input === null || input === undefined) return '';
  return String(input).replace(/[০-৯]/g, (ch) => BENGALI_TO_ENGLISH_DIGITS[ch] ?? ch);
}

/**
 * Parses a single numeric token and classifies its extraction status.
 * Returns { value, status, confidence, raw }.
 */
export function classifyNumericToken(rawToken, confidence = 85, { integerOnly = false } = {}) {
  if (rawToken === null || rawToken === undefined) {
    return { value: '', status: EXTRACTION_STATUS.NOT_FOUND, confidence: 0, raw: '' };
  }

  const raw = String(rawToken).trim();
  if (!raw) {
    return { value: '', status: EXTRACTION_STATUS.NOT_FOUND, confidence: 0, raw: '' };
  }

  // Detect crossed-out / struck-through / heavily corrupted markers
  if (/[~_=]{2,}|--|xx+|\/\/|\*{2,}/i.test(raw)) {
    return { value: '', status: EXTRACTION_STATUS.POSSIBLY_CROSSED_OUT, confidence, raw };
  }

  const normalized = normalizeNumerals(raw).replace(/,/g, '');

  // Detect multiple conflicting numbers in the same cell (e.g. "12/15" or "12 15")
  const multiMatch = normalized.match(/\d+(?:\.\d+)?/g);
  if (!multiMatch || multiMatch.length === 0) {
    return { value: '', status: EXTRACTION_STATUS.AMBIGUOUS, confidence, raw };
  }
  if (multiMatch.length > 1) {
    return { value: '', status: EXTRACTION_STATUS.AMBIGUOUS, confidence, raw };
  }

  const numStr = multiMatch[0];
  if (integerOnly && numStr.includes('.')) {
    return { value: '', status: EXTRACTION_STATUS.AMBIGUOUS, confidence, raw };
  }

  const parsed = Number(numStr);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return { value: '', status: EXTRACTION_STATUS.AMBIGUOUS, confidence, raw };
  }

  if (confidence < LOW_CONFIDENCE_THRESHOLD) {
    return {
      value: integerOnly ? String(Math.round(parsed)) : String(parsed),
      status: EXTRACTION_STATUS.LOW_CONFIDENCE,
      confidence,
      raw,
    };
  }

  return {
    value: integerOnly ? String(Math.round(parsed)) : String(parsed),
    status: EXTRACTION_STATUS.RECOGNIZED,
    confidence,
    raw,
  };
}

/**
 * Parses Tesseract TSV output into grouped visual rows of word tokens.
 */
export function parseTsvRows(tsv) {
  if (!tsv || typeof tsv !== 'string') return [];
  const lines = tsv.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length <= 1) return [];

  const rowMap = new Map();
  for (let i = 1; i < lines.length; i += 1) {
    const cols = lines[i].split('\t');
    if (cols.length < 12) continue;
    const level = Number(cols[0]);
    if (level !== 5) continue; // word level
    const text = (cols[11] || '').trim();
    if (!text) continue;

    const blockNum = cols[2];
    const parNum = cols[3];
    const lineNum = cols[4];
    const left = Number(cols[6]) || 0;
    const width = Number(cols[8]) || 0;
    const conf = Number(cols[10]);
    const rowKey = `${blockNum}:${parNum}:${lineNum}`;

    if (!rowMap.has(rowKey)) {
      rowMap.set(rowKey, []);
    }
    rowMap.get(rowKey).push({
      text,
      left,
      center: left + width / 2,
      confidence: Number.isFinite(conf) && conf >= 0 ? conf : 80,
    });
  }

  return Array.from(rowMap.values()).map((words) =>
    words.sort((a, b) => a.left - b.left),
  );
}

function makeNotFoundField() {
  return { value: '', status: EXTRACTION_STATUS.NOT_FOUND, confidence: 0, raw: '' };
}

function extractLabeledValue(lines, labelPatterns, options = {}) {
  for (const line of lines) {
    for (const pattern of labelPatterns) {
      if (pattern.test(line)) {
        const afterColon = line.split(/[:\-–]/).slice(1).join(':').trim();
        const candidate = afterColon || line.replace(pattern, '').trim();
        if (!candidate) {
          return makeNotFoundField();
        }
        return classifyNumericToken(candidate, options.confidence ?? 85, options);
      }
    }
  }
  return makeNotFoundField();
}

const FORM1_HEADCOUNT_KEYS = [
  'pregnant_mothers',
  'lactating_mothers',
  'boys_6m_3y',
  'girls_6m_3y',
  'boys_3y_6y',
  'girls_3y_6y',
];

function mapRowTokensByCoordinates(numericTokens, columnCenters) {
  const result = {};
  for (const key of FORM1_HEADCOUNT_KEYS) {
    result[key] = makeNotFoundField();
  }
  if (!columnCenters || columnCenters.length !== 6) {
    // Without reliable 6-column geometry, do not shift sparse tokens into earlier columns
    if (numericTokens.length === 6) {
      FORM1_HEADCOUNT_KEYS.forEach((key, idx) => {
        result[key] = classifyNumericToken(numericTokens[idx].text, numericTokens[idx].confidence, { integerOnly: true });
      });
    } else if (numericTokens.length > 0) {
      for (const key of FORM1_HEADCOUNT_KEYS) {
        result[key] = { value: '', status: EXTRACTION_STATUS.AMBIGUOUS, confidence: 0, raw: '' };
      }
    }
    return result;
  }

  let minGap = Infinity;
  for (let i = 1; i < columnCenters.length; i += 1) {
    minGap = Math.min(minGap, Math.abs(columnCenters[i] - columnCenters[i - 1]));
  }
  const maxTolerance = Number.isFinite(minGap) && minGap > 0 ? minGap * 0.55 : 40;

  const assigned = new Map();
  for (const tok of numericTokens) {
    const x = tok.center ?? tok.left ?? 0;
    let bestIdx = -1;
    let bestDist = Infinity;
    for (let i = 0; i < columnCenters.length; i += 1) {
      const d = Math.abs(x - columnCenters[i]);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    if (bestIdx === -1 || bestDist > maxTolerance) {
      continue;
    }
    if (!assigned.has(bestIdx)) {
      assigned.set(bestIdx, []);
    }
    assigned.get(bestIdx).push(tok);
  }

  FORM1_HEADCOUNT_KEYS.forEach((key, idx) => {
    const toks = assigned.get(idx);
    if (!toks || toks.length === 0) {
      result[key] = makeNotFoundField();
    } else if (toks.length > 1) {
      result[key] = { value: '', status: EXTRACTION_STATUS.AMBIGUOUS, confidence: toks[0].confidence, raw: toks.map((t) => t.text).join(' ') };
    } else {
      result[key] = classifyNumericToken(toks[0].text, toks[0].confidence, { integerOnly: true });
    }
  });

  return result;
}

/**
 * Extracts Form 1 fields (opening stock, monthly receipts, and daily attendance rows)
 * from OCR text and optional TSV output. Never invents missing values or
 * overwrites calculated daily usage / closing balances.
 */
export function extractForm1Fields({ text = '', tsv = '', confidence = 85 } = {}) {
  const normalizedText = String(text || '');
  const lines = normalizedText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  const openingStock = {
    rice: extractLabeledValue(lines, [/opening\s*rice/i, /প্রারম্ভিক\s*চাল/i], { confidence }),
    dal: extractLabeledValue(lines, [/opening\s*dal/i, /প্রারম্ভিক\s*ডাল/i], { confidence }),
    oil: extractLabeledValue(lines, [/opening\s*oil/i, /প্রারম্ভিক\s*তেল/i], { confidence }),
    salt: extractLabeledValue(lines, [/opening\s*salt/i, /প্রারম্ভিক\s*লবণ/i], { confidence }),
  };

  const monthlyReceipts = {
    rice_received: extractLabeledValue(lines, [/rice\s*rec(?:eived|\.)?/i, /চাল\s*প্রাপ্তি/i], { confidence }),
    dal_received: extractLabeledValue(lines, [/dal\s*rec(?:eived|\.)?/i, /ডাল\s*প্রাপ্তি/i], { confidence }),
    oil_received: extractLabeledValue(lines, [/oil\s*rec(?:eived|\.)?/i, /তেল\s*প্রাপ্তি/i], { confidence }),
    salt_received: extractLabeledValue(lines, [/salt\s*rec(?:eived|\.)?/i, /লবণ\s*প্রাপ্তি/i], { confidence }),
  };

  const dailyRows = [];
  const tsvRows = parseTsvRows(tsv);

  if (tsvRows.length > 0) {
    const parsedTsvEntries = [];
    let columnCenters = null;

    for (const words of tsvRows) {
      const firstNorm = normalizeNumerals(words[0]?.text || '');
      const dayMatch = firstNorm.match(/^(\d{1,2})$/);
      if (!dayMatch) continue;
      const dayNum = Number(dayMatch[1]);
      if (dayNum < 1 || dayNum > 31) continue;

      const rowText = words.map((w) => w.text).join(' ');
      const isHoliday = /holiday|ছুটি|sunday/i.test(rowText);
      const numericTokens = words.slice(1).filter((w) => !/^(working|holiday|ছুটি|sunday)$/i.test(w.text));

      if (!columnCenters && numericTokens.length === 6) {
        columnCenters = numericTokens.map((t) => t.center ?? t.left ?? 0);
      }

      parsedTsvEntries.push({ dayNum, isHoliday, numericTokens });
    }

    for (const entry of parsedTsvEntries) {
      const mapped = mapRowTokensByCoordinates(entry.numericTokens, columnCenters);
      dailyRows.push({
        day: entry.dayNum,
        status: entry.isHoliday ? 'HOLIDAY' : 'WORKING',
        ...mapped,
      });
    }
  } else {
    for (const line of lines) {
      const tokens = line.split(/\s+/);
      const firstNorm = normalizeNumerals(tokens[0] || '');
      const dayMatch = firstNorm.match(/^(\d{1,2})$/);
      if (!dayMatch) continue;
      const dayNum = Number(dayMatch[1]);
      if (dayNum < 1 || dayNum > 31) continue;

      const isHoliday = /holiday|ছুটি|sunday/i.test(line);
      const numericTokens = tokens.slice(1).filter((t) => !/^(working|holiday|ছুটি|sunday)$/i.test(t));

      dailyRows.push({
        day: dayNum,
        status: isHoliday ? 'HOLIDAY' : 'WORKING',
        pregnant_mothers: numericTokens[0]
          ? classifyNumericToken(numericTokens[0], confidence, { integerOnly: true })
          : makeNotFoundField(),
        lactating_mothers: numericTokens[1]
          ? classifyNumericToken(numericTokens[1], confidence, { integerOnly: true })
          : makeNotFoundField(),
        boys_6m_3y: numericTokens[2]
          ? classifyNumericToken(numericTokens[2], confidence, { integerOnly: true })
          : makeNotFoundField(),
        girls_6m_3y: numericTokens[3]
          ? classifyNumericToken(numericTokens[3], confidence, { integerOnly: true })
          : makeNotFoundField(),
        boys_3y_6y: numericTokens[4]
          ? classifyNumericToken(numericTokens[4], confidence, { integerOnly: true })
          : makeNotFoundField(),
        girls_3y_6y: numericTokens[5]
          ? classifyNumericToken(numericTokens[5], confidence, { integerOnly: true })
          : makeNotFoundField(),
      });
    }
  }

  return {
    formType: 'FORM_1',
    openingStock,
    monthlyReceipts,
    dailyRows,
  };
}

/**
 * Extracts Form 2 fields (Group 1: Chatu, Egg, Potato; Group 2: Vegetable, Egg, Potato)
 * and comparison totals. Extracted rates and totals are for review/comparison only
 * and never silently replace authoritative configured rates or calculated totals.
 */
export function extractForm2Fields({ text = '', confidence = 85 } = {}) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  function extractItem(itemPatterns) {
    for (const line of lines) {
      if (itemPatterns.some((p) => p.test(line))) {
        const afterLabel = line.replace(/^[^:]+:/, '').trim();
        const parts = afterLabel.split(/\s+/).filter(Boolean);
        return {
          quantity: parts[0] ? classifyNumericToken(parts[0], confidence) : makeNotFoundField(),
          rate: parts[1] ? classifyNumericToken(parts[1], confidence) : makeNotFoundField(),
          amount: parts[2] ? classifyNumericToken(parts[2], confidence) : makeNotFoundField(),
        };
      }
    }
    return {
      quantity: makeNotFoundField(),
      rate: makeNotFoundField(),
      amount: makeNotFoundField(),
    };
  }

  return {
    formType: 'FORM_2',
    group1: {
      chatu: extractItem([/g1\s*chatu/i, /group\s*1.*chatu/i, /ছাতু/i]),
      egg: extractItem([/g1\s*egg/i, /group\s*1.*egg/i]),
      potato: extractItem([/g1\s*potato/i, /group\s*1.*potato/i]),
    },
    group2: {
      vegetable: extractItem([/g2\s*veg/i, /group\s*2.*veg/i, /সবজি/i]),
      egg: extractItem([/g2\s*egg/i, /group\s*2.*egg/i]),
      potato: extractItem([/g2\s*potato/i, /group\s*2.*potato/i]),
    },
    comparisonTotals: {
      group1Total: extractLabeledValue(lines, [/group\s*1\s*total/i, /গ্রুপ\s*১\s*মোট/i], { confidence }),
      group2Total: extractLabeledValue(lines, [/group\s*2\s*total/i, /গ্রুপ\s*২\s*মোট/i], { confidence }),
      grandTotal: extractLabeledValue(lines, [/grand\s*total/i, /সর্বমোট/i], { confidence }),
    },
  };
}

/**
 * Normalizes a Bengali or English date token (YYYY-MM-DD, DD/MM/YYYY, DD-MM-YYYY, or day 1..31)
 * against the target billing month and year.
 */
export function parseDateToken(rawToken, { month, year } = {}) {
  const norm = normalizeNumerals(String(rawToken || '')).trim();
  if (!norm) {
    return { date: null, day: null, status: EXTRACTION_STATUS.NOT_FOUND, isOutOfMonth: false };
  }

  let y = year;
  let m = month;
  let d = null;

  const isoMatch = norm.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  const dmyMatch = norm.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  const dayOnlyMatch = norm.match(/^(\d{1,2})$/);

  if (isoMatch) {
    y = Number(isoMatch[1]);
    m = Number(isoMatch[2]);
    d = Number(isoMatch[3]);
  } else if (dmyMatch) {
    d = Number(dmyMatch[1]);
    m = Number(dmyMatch[2]);
    y = Number(dmyMatch[3]);
  } else if (dayOnlyMatch && month && year) {
    d = Number(dayOnlyMatch[1]);
  } else {
    return { date: null, day: null, status: EXTRACTION_STATUS.AMBIGUOUS, isOutOfMonth: false };
  }

  if (!Number.isInteger(d) || d < 1 || d > 31 || !Number.isInteger(m) || m < 1 || m > 12) {
    return { date: null, day: null, status: EXTRACTION_STATUS.AMBIGUOUS, isOutOfMonth: false };
  }

  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return { date: null, day: null, status: EXTRACTION_STATUS.AMBIGUOUS, isOutOfMonth: false };
  }

  const isOutOfMonth = Boolean((month && m !== month) || (year && y !== year));
  const dateStr = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return {
    date: dateStr,
    day: d,
    status: isOutOfMonth ? EXTRACTION_STATUS.AMBIGUOUS : EXTRACTION_STATUS.RECOGNIZED,
    isOutOfMonth,
  };
}

/**
 * Resolves Group 1 (Mon/Wed/Fri) vs Group 2 (Tue/Thu/Sat/Working Sun) from actual date & status.
 */
export function resolveDateGroup(dateStr, status = 'WORKING') {
  if (!dateStr || status !== 'WORKING') return null;
  const weekday = new Date(`${dateStr}T00:00:00Z`).getUTCDay();
  if ([1, 3, 5].includes(weekday)) return 'GROUP_1';
  if ([0, 2, 4, 6].includes(weekday)) return 'GROUP_2';
  return null;
}

/**
 * Sorts extracted date entries chronologically and flags duplicate or out-of-month dates.
 */
export function sortAndFlagDateEntries(entries = [], { month, year } = {}) {
  const seen = new Map();
  const annotated = entries.map((entry) => {
    const parsed = entry.date
      ? parseDateToken(entry.date, { month, year })
      : parseDateToken(entry.day, { month, year });
    const dateKey = parsed.date;
    const isDuplicate = Boolean(dateKey && seen.has(dateKey));
    if (dateKey && !isDuplicate) {
      seen.set(dateKey, true);
    }
    return {
      ...entry,
      date: dateKey,
      day: parsed.day ?? entry.day ?? null,
      group: resolveDateGroup(dateKey, entry.status || 'WORKING'),
      isDuplicate,
      isOutOfMonth: parsed.isOutOfMonth,
      dateStatus: parsed.status,
    };
  });

  return annotated.sort((a, b) => {
    if (!a.date && !b.date) return 0;
    if (!a.date) return 1;
    if (!b.date) return -1;
    return a.date.localeCompare(b.date);
  });
}

/**
 * Builds the two-section Vegetable Bill (Group 1: Mon/Wed/Fri, Group 2: Tue/Thu/Sat/Working Sun)
 * with chronological ordering, subtotals, grand total, and OCR discrepancy flags.
 */
export function buildVegetableBillSections(entries = [], printedTotals = {}) {
  const sorted = sortAndFlagDateEntries(entries);
  const group1 = [];
  const group2 = [];
  const seenDates = new Set();

  for (const item of sorted) {
    if (!item.date || item.status !== 'WORKING' || seenDates.has(item.date)) continue;
    seenDates.add(item.date);
    const amount = Number(item.amount || 0);
    const normalizedItem = { ...item, amount: Number.isFinite(amount) ? amount : 0 };
    if (item.group === 'GROUP_1') {
      group1.push(normalizedItem);
    } else if (item.group === 'GROUP_2') {
      group2.push(normalizedItem);
    }
  }

  const group1Subtotal = Number(group1.reduce((s, r) => s + r.amount, 0).toFixed(2));
  const group2Subtotal = Number(group2.reduce((s, r) => s + r.amount, 0).toFixed(2));
  const grandTotal = Number((group1Subtotal + group2Subtotal).toFixed(2));

  const discrepancies = [];
  if (printedTotals.group1Total !== undefined && printedTotals.group1Total !== '' && Number(printedTotals.group1Total) !== group1Subtotal) {
    discrepancies.push('group1Total');
  }
  if (printedTotals.group2Total !== undefined && printedTotals.group2Total !== '' && Number(printedTotals.group2Total) !== group2Subtotal) {
    discrepancies.push('group2Total');
  }
  if (printedTotals.grandTotal !== undefined && printedTotals.grandTotal !== '' && Number(printedTotals.grandTotal) !== grandTotal) {
    discrepancies.push('grandTotal');
  }

  return {
    group1,
    group2,
    group1Subtotal,
    group2Subtotal,
    grandTotal,
    discrepancies,
  };
}

/**
 * Validates reviewed Form 1 values before applying to BillingWorkspace state.
 * Rejects NaN, Infinity, negative numbers, and out-of-month days without partial updates.
 */
export function validateFormOcrApplication({ openingStock, dailyRows, month, year } = {}) {
  const errors = [];

  if (openingStock && typeof openingStock === 'object') {
    for (const key of ['rice', 'dal', 'oil', 'salt']) {
      const raw = openingStock[key];
      if (raw === '' || raw === undefined || raw === null) continue;
      const num = Number(raw);
      if (!Number.isFinite(num) || num < 0) {
        errors.push(`Invalid openingStock.${key}`);
      }
    }
  }

  if (Array.isArray(dailyRows)) {
    const daysInMonth = month && year ? new Date(year, month, 0).getDate() : 31;
    for (const row of dailyRows) {
      if (!Number.isInteger(row.day) || row.day < 1 || row.day > daysInMonth) {
        errors.push(`Invalid day ${row.day}`);
      }
      for (const field of ['pregnant_mothers', 'lactating_mothers', 'boys_6m_3y', 'girls_6m_3y', 'boys_3y_6y', 'girls_3y_6y']) {
        const raw = row[field];
        if (raw === '' || raw === undefined || raw === null) continue;
        const num = Number(raw);
        if (!Number.isFinite(num) || num < 0) {
          errors.push(`Invalid ${field} on day ${row.day}`);
        }
      }
    }
  }

  return { isValid: errors.length === 0, errors };
}
