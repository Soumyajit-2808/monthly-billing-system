import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';
import { bn } from '../locales/bn';
import { en } from '../locales/en';
import {
  formatDigits as baseFormatDigits,
  formatCurrency as baseFormatCurrency,
  formatQty as baseFormatQty,
  formatHeadcount as baseFormatHeadcount,
  parseLocalizedNumber as baseParseLocalizedNumber,
  toBengaliDigits,
  toEnglishDigits
} from '../utils/formatters';
import { useAuth } from './AuthContext';

const LocaleContext = createContext(null);

const STORAGE_KEY_LANG = 'mb_language';
const STORAGE_KEY_DIGIT = 'mb_digit_pref';

const DICTIONARIES = { bn, en };

export const LocaleProvider = ({ children }) => {
  const { isAuthenticated, profile, updateProfileData } = useAuth();

  // Default: Bengali interface ('bn')
  const [language, setLanguageState] = useState(() => {
    try {
      const stored = localStorage.getItem(STORAGE_KEY_LANG);
      if (stored === 'bn' || stored === 'en') return stored;
    } catch (e) {
      // LocalStorage access failure fallback
    }
    return 'bn';
  });

  // Default: English digits ('en' -> 0-9)
  const [digitPreference, setDigitPreferenceState] = useState(() => {
    try {
      const stored = localStorage.getItem(STORAGE_KEY_DIGIT);
      if (stored === 'en' || stored === 'bn') return stored;
    } catch (e) {
      // LocalStorage access failure fallback
    }
    return 'en';
  });

  // Synchronize preferences when user profile loads from backend
  useEffect(() => {
    if (isAuthenticated && profile) {
      if (profile.language_preference && (profile.language_preference === 'bn' || profile.language_preference === 'en')) {
        setLanguageState(profile.language_preference);
        try {
          localStorage.setItem(STORAGE_KEY_LANG, profile.language_preference);
        } catch (e) {}
      }
      if (profile.digit_preference && (profile.digit_preference === 'en' || profile.digit_preference === 'bn')) {
        setDigitPreferenceState(profile.digit_preference);
        try {
          localStorage.setItem(STORAGE_KEY_DIGIT, profile.digit_preference);
        } catch (e) {}
      }
    }
  }, [isAuthenticated, profile]);

  // Update language preference with optional backend persistence
  const setLanguage = useCallback((newLang) => {
    if (newLang !== 'bn' && newLang !== 'en') return;
    setLanguageState(newLang);
    try {
      localStorage.setItem(STORAGE_KEY_LANG, newLang);
    } catch (e) {}

    if (isAuthenticated) {
      updateProfileData({ language_preference: newLang }).catch((err) => {
        console.warn('Failed to persist language preference:', err.message);
      });
    }
  }, [isAuthenticated, updateProfileData]);

  // Update digit preference with optional backend persistence
  const setDigitPreference = useCallback((newPref) => {
    if (newPref !== 'en' && newPref !== 'bn') return;
    setDigitPreferenceState(newPref);
    try {
      localStorage.setItem(STORAGE_KEY_DIGIT, newPref);
    } catch (e) {}

    if (isAuthenticated) {
      updateProfileData({ digit_preference: newPref }).catch((err) => {
        console.warn('Failed to persist digit preference:', err.message);
      });
    }
  }, [isAuthenticated, updateProfileData]);

  // Translation function t(key, params)
  const t = useCallback((key, params = {}) => {
    const activeDict = DICTIONARIES[language] || DICTIONARIES.bn;
    let translation = activeDict[key] ?? DICTIONARIES.en[key] ?? key;

    if (typeof translation !== 'string') return translation;

    if (params && typeof params === 'object') {
      for (const [paramKey, paramVal] of Object.entries(params)) {
        // If param value is a number or contains digits and digit preference is Bengali, format it
        let displayVal = String(paramVal ?? '');
        if (digitPreference === 'bn' && /[0-9]/.test(displayVal)) {
          displayVal = toBengaliDigits(displayVal);
        }
        translation = translation.replace(new RegExp(`\\{${paramKey}\\}`, 'g'), displayVal);
      }
    }

    return translation;
  }, [language, digitPreference]);

  // Bound formatting functions
  const formatDigits = useCallback((val) => {
    return baseFormatDigits(val, digitPreference);
  }, [digitPreference]);

  const formatCurrency = useCallback((amount) => {
    return baseFormatCurrency(amount, digitPreference);
  }, [digitPreference]);

  const formatQty = useCallback((amount, maxDecimals = 3) => {
    return baseFormatQty(amount, maxDecimals, digitPreference);
  }, [digitPreference]);

  const formatHeadcount = useCallback((count) => {
    return baseFormatHeadcount(count, digitPreference);
  }, [digitPreference]);

  const parseLocalizedNumber = useCallback((input) => {
    return baseParseLocalizedNumber(input);
  }, []);

  const getMonthName = useCallback((monthNum) => {
    const key = `month_${monthNum}`;
    return t(key);
  }, [t]);

  const getDayName = useCallback((dayNum) => {
    const key = `day_${dayNum}`;
    return t(key);
  }, [t]);

  const getDayShortName = useCallback((dayNum) => {
    const key = `day_short_${dayNum}`;
    return t(key);
  }, [t]);

  const contextValue = useMemo(() => ({
    language,
    digitPreference,
    setLanguage,
    setDigitPreference,
    t,
    formatDigits,
    formatCurrency,
    formatQty,
    formatHeadcount,
    parseLocalizedNumber,
    toBengaliDigits,
    toEnglishDigits,
    getMonthName,
    getDayName,
    getDayShortName,
  }), [
    language,
    digitPreference,
    setLanguage,
    setDigitPreference,
    t,
    formatDigits,
    formatCurrency,
    formatQty,
    formatHeadcount,
    parseLocalizedNumber,
    getMonthName,
    getDayName,
    getDayShortName,
  ]);

  return (
    <LocaleContext.Provider value={contextValue}>
      {children}
    </LocaleContext.Provider>
  );
};

export const useLocale = () => {
  const context = useContext(LocaleContext);
  if (!context) {
    throw new Error('useLocale must be used within a LocaleProvider');
  }
  return context;
};
