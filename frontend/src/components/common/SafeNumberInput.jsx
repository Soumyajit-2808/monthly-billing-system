import React, { useState, useEffect } from 'react';
import { useLocale } from '../../context/LocaleContext';

/**
 * SafeNumberInput
 * Form input component supporting dual numeral systems (0-9 and ০-৯).
 *
 * - Preserves raw typing state while focused so cursor & typing feel natural.
 * - Accepts both English and Bengali digits.
 * - Validates input without silently coercing invalid strings (like "abc") to zero.
 * - Formats display value according to active digit preference when not focused.
 * - Forwards keyboard navigation events (Arrow keys, Enter, Tab) and data attributes.
 */
export const SafeNumberInput = ({
  value,
  onChange,
  onBlur,
  onFocus,
  onKeyDown,
  inputRef,
  allowDecimal = false,
  min = 0,
  max,
  placeholder = '0',
  className = '',
  disabled = false,
  id,
  name,
  'aria-label': ariaLabel,
  style,
  'data-r': dataR,
  'data-c': dataC,
}) => {
  const { digitPreference, formatDigits, parseLocalizedNumber } = useLocale();

  const [isFocused, setIsFocused] = useState(false);
  const [rawText, setRawText] = useState('');
  const [hasError, setHasError] = useState(false);

  // Sync formatted display text when value or digit preference changes from outside, only while NOT focused
  useEffect(() => {
    if (!isFocused) {
      if (value === '' || value === null || value === undefined) {
        setRawText('');
        setHasError(false);
      } else if (value === 0) {
        setRawText('');
        setHasError(false);
      } else if (typeof value === 'number' && Number.isNaN(value)) {
        setHasError(true);
      } else {
        const strVal = String(value);
        setRawText(formatDigits(strVal));
        setHasError(false);
      }
    }
  }, [value, digitPreference, isFocused, formatDigits]);

  const handleChange = (e) => {
    const raw = e.target.value;
    setRawText(raw);

    const parsed = parseLocalizedNumber(raw);

    // Empty field
    if (parsed.isEmpty) {
      setHasError(false);
      onChange && onChange(0, true);
      return;
    }

    // Invalid format (e.g. letters, multiple dots)
    if (!parsed.isValid) {
      setHasError(true);
      onChange && onChange(NaN, false);
      return;
    }

    // Integer validation when decimals are not allowed
    if (!allowDecimal && !Number.isInteger(parsed.value)) {
      setHasError(true);
      onChange && onChange(NaN, false);
      return;
    }

    // Min bounds check
    if (min !== undefined && min !== null && parsed.value < min) {
      setHasError(true);
      onChange && onChange(NaN, false);
      return;
    }

    // Max bounds check
    if (max !== undefined && parsed.value > max) {
      setHasError(true);
      onChange && onChange(NaN, false);
      return;
    }

    setHasError(false);
    onChange && onChange(parsed.value, true);
  };

  const handleFocus = (e) => {
    setIsFocused(true);
    onFocus && onFocus(e);
  };

  const handleBlur = (e) => {
    setIsFocused(false);
    const parsed = parseLocalizedNumber(rawText);

    if (parsed.isEmpty) {
      setRawText('');
      setHasError(false);
      onChange && onChange(0, true);
    } else if (parsed.isValid && (allowDecimal || Number.isInteger(parsed.value))) {
      if ((min === undefined || min === null || parsed.value >= min) && (max === undefined || max === null || parsed.value <= max)) {
        setHasError(false);
        setRawText(formatDigits(String(parsed.value)));
        onChange && onChange(parsed.value, true);
      } else {
        setHasError(true);
        onChange && onChange(NaN, false);
      }
    } else {
      setHasError(true);
      onChange && onChange(NaN, false);
    }

    onBlur && onBlur(e);
  };

  return (
    <input
      ref={inputRef}
      id={id}
      name={name}
      type="text"
      inputMode={allowDecimal ? 'decimal' : 'numeric'}
      disabled={disabled}
      className={`${className} ${hasError ? 'input-error' : ''}`}
      style={{
        ...style,
        ...(hasError ? { borderColor: 'var(--color-danger)', backgroundColor: 'var(--color-danger-bg)' } : {})
      }}
      value={rawText}
      placeholder={formatDigits(placeholder)}
      onChange={handleChange}
      onFocus={handleFocus}
      onBlur={handleBlur}
      onKeyDown={onKeyDown}
      aria-label={ariaLabel}
      aria-invalid={hasError}
      data-r={dataR}
      data-c={dataC}
      title={hasError ? 'Invalid number format' : undefined}
    />
  );
};
