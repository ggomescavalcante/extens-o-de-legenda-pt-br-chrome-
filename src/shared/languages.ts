export type SourceLanguageCode = 'en-US' | 'es' | 'zh' | 'it' | 'de' | 'ja';

export interface SupportedLanguage {
  code: SourceLanguageCode;
  labelPtBr: string;
  nativeLabel: string;
  shortBadge: string;
  flag: string;
  iso6391: string;
  whisperLanguage: string;
  translateCode: string;
  deepgramCode: string;
  isDefault?: boolean;
}

export const DEFAULT_SOURCE_LANGUAGE: SourceLanguageCode = 'en-US';
export const TARGET_LANGUAGE = 'pt-BR' as const;

export const SUPPORTED_LANGUAGES: readonly SupportedLanguage[] = [
  {
    code: 'en-US',
    labelPtBr: 'Inglês (EUA)',
    nativeLabel: 'English (US)',
    shortBadge: 'EN-US',
    flag: '🇺🇸',
    iso6391: 'en',
    whisperLanguage: 'english',
    translateCode: 'en',
    deepgramCode: 'en-US',
    isDefault: true,
  },
  {
    code: 'es',
    labelPtBr: 'Espanhol',
    nativeLabel: 'Español',
    shortBadge: 'ES',
    flag: '🇪🇸',
    iso6391: 'es',
    whisperLanguage: 'spanish',
    translateCode: 'es',
    deepgramCode: 'es',
  },
  {
    code: 'zh',
    labelPtBr: 'Chinês (Mandarim)',
    nativeLabel: '中文 (普通话)',
    shortBadge: 'ZH',
    flag: '🇨🇳',
    iso6391: 'zh',
    whisperLanguage: 'chinese',
    translateCode: 'zh-CN',
    deepgramCode: 'zh-CN',
  },
  {
    code: 'it',
    labelPtBr: 'Italiano',
    nativeLabel: 'Italiano',
    shortBadge: 'IT',
    flag: '🇮🇹',
    iso6391: 'it',
    whisperLanguage: 'italian',
    translateCode: 'it',
    deepgramCode: 'it',
  },
  {
    code: 'de',
    labelPtBr: 'Alemão',
    nativeLabel: 'Deutsch',
    shortBadge: 'DE',
    flag: '🇩🇪',
    iso6391: 'de',
    whisperLanguage: 'german',
    translateCode: 'de',
    deepgramCode: 'de',
  },
  {
    code: 'ja',
    labelPtBr: 'Japonês',
    nativeLabel: '日本語',
    shortBadge: 'JA',
    flag: '🇯🇵',
    iso6391: 'ja',
    whisperLanguage: 'japanese',
    translateCode: 'ja',
    deepgramCode: 'ja',
  },
] as const;

const LANGUAGE_MAP = new Map<SourceLanguageCode, SupportedLanguage>(
  SUPPORTED_LANGUAGES.map((lang) => [lang.code, lang]),
);

export function isSupportedLanguage(code: unknown): code is SourceLanguageCode {
  return typeof code === 'string' && LANGUAGE_MAP.has(code as SourceLanguageCode);
}

export function getLanguageByCode(code: string | undefined | null): SupportedLanguage {
  if (code && LANGUAGE_MAP.has(code as SourceLanguageCode)) {
    return LANGUAGE_MAP.get(code as SourceLanguageCode)!;
  }
  return LANGUAGE_MAP.get(DEFAULT_SOURCE_LANGUAGE)!;
}
