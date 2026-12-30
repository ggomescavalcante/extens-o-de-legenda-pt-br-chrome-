import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SOURCE_LANGUAGE,
  getLanguageByCode,
  isSupportedLanguage,
  SUPPORTED_LANGUAGES,
  TARGET_LANGUAGE,
} from '../src/shared/languages';

describe('languages', () => {
  it('supports exactly the 6 requested languages with US English default and pt-BR target', () => {
    expect(SUPPORTED_LANGUAGES).toHaveLength(6);
    expect(DEFAULT_SOURCE_LANGUAGE).toBe('en-US');
    expect(TARGET_LANGUAGE).toBe('pt-BR');

    const codes = SUPPORTED_LANGUAGES.map((l) => l.code);
    expect(codes).toEqual(['en-US', 'es', 'zh', 'it', 'de', 'ja']);

    const defaults = SUPPORTED_LANGUAGES.filter((l) => l.isDefault);
    expect(defaults).toHaveLength(1);
    expect(defaults[0].code).toBe('en-US');
  });

  it('validates and resolves supported languages with fallback to en-US', () => {
    expect(isSupportedLanguage('en-US')).toBe(true);
    expect(isSupportedLanguage('zh')).toBe(true);
    expect(isSupportedLanguage('fr')).toBe(false);
    expect(isSupportedLanguage(undefined)).toBe(false);

    expect(getLanguageByCode('ja').whisperLanguage).toBe('japanese');
    expect(getLanguageByCode('zh').translateCode).toBe('zh-CN');
    expect(getLanguageByCode('invalid').code).toBe('en-US');
    expect(getLanguageByCode(null).code).toBe('en-US');
  });
});
