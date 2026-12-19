import React, { createContext, useContext, useMemo } from 'react';
import { LanguageCode } from '../types';
import { en } from './en';
import { es } from './es';
import { fr } from './fr';
import { de } from './de';
import { pt } from './pt';
import { it } from './it';
import { nl } from './nl';
import { ru } from './ru';
import { ja } from './ja';
import { ko } from './ko';
import { zh } from './zh';
import { ar } from './ar';

type LocaleDict = Record<string, string>;

const DICTS: Record<LanguageCode, LocaleDict> = {
  en,
  es,
  fr,
  de,
  pt,
  it,
  nl,
  ru,
  ja,
  ko,
  zh,
  ar,
};

interface LanguageMeta {
  code: LanguageCode;
  /** Name in its own language, shown in the picker. */
  nativeName: string;
  dir: 'ltr' | 'rtl';
}

export const LANGUAGES: LanguageMeta[] = [
  { code: 'en', nativeName: 'English', dir: 'ltr' },
  { code: 'es', nativeName: 'Español', dir: 'ltr' },
  { code: 'fr', nativeName: 'Français', dir: 'ltr' },
  { code: 'de', nativeName: 'Deutsch', dir: 'ltr' },
  { code: 'pt', nativeName: 'Português', dir: 'ltr' },
  { code: 'it', nativeName: 'Italiano', dir: 'ltr' },
  { code: 'nl', nativeName: 'Nederlands', dir: 'ltr' },
  { code: 'ru', nativeName: 'Русский', dir: 'ltr' },
  { code: 'ja', nativeName: '日本語', dir: 'ltr' },
  { code: 'ko', nativeName: '한국어', dir: 'ltr' },
  { code: 'zh', nativeName: '简体中文', dir: 'ltr' },
  { code: 'ar', nativeName: 'العربية', dir: 'rtl' },
];

export function languageDir(code: LanguageCode): 'ltr' | 'rtl' {
  return LANGUAGES.find((l) => l.code === code)?.dir ?? 'ltr';
}

export type TranslateFn = (key: string, vars?: Record<string, string | number>) => string;

export function makeTranslate(code: LanguageCode): TranslateFn {
  const dict = DICTS[code] ?? en;
  return (key, vars) => {
    let text = dict[key] ?? en[key] ?? key;
    if (vars) {
      for (const [name, value] of Object.entries(vars)) {
        text = text.split(`{${name}}`).join(String(value));
      }
    }
    return text;
  };
}

const LocaleContext = createContext<TranslateFn>(makeTranslate('en'));

export const LocaleProvider: React.FC<{ language: LanguageCode; children: React.ReactNode }> = ({
  language,
  children,
}) => {
  const t = useMemo(() => makeTranslate(language), [language]);
  return <LocaleContext.Provider value={t}>{children}</LocaleContext.Provider>;
};

export function useT(): TranslateFn {
  return useContext(LocaleContext);
}
