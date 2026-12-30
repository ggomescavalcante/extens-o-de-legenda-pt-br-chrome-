import { getLanguageByCode, TARGET_LANGUAGE, type SourceLanguageCode } from './languages';
import type { TranslationResult } from './types';

interface ChromeTranslatorInstance {
  translate(text: string): Promise<string>;
  destroy?: () => void;
}

interface ChromeTranslatorMonitor {
  addEventListener(type: 'downloadprogress', listener: (ev: { loaded: number }) => void): void;
}

interface ChromeTranslatorStatic {
  availability(options: {
    sourceLanguage: string;
    targetLanguage: string;
  }): Promise<'available' | 'downloadable' | 'downloading' | 'unavailable'>;
  create(options: {
    sourceLanguage: string;
    targetLanguage: string;
    monitor?: (monitor: ChromeTranslatorMonitor) => void;
  }): Promise<ChromeTranslatorInstance>;
}

function getChromeTranslatorApi(): ChromeTranslatorStatic | null {
  const g = globalThis as unknown as { Translator?: ChromeTranslatorStatic };
  if (g && typeof g.Translator === 'object' && typeof g.Translator.availability === 'function') {
    return g.Translator;
  }
  return null;
}

export interface PtBrTranslatorOptions {
  fetchImpl?: typeof fetch;
  maxCacheSize?: number;
}

export class PtBrTranslator {
  private readonly fetchImpl: typeof fetch;
  private readonly maxCacheSize: number;
  private readonly cache = new Map<string, string>();
  private readonly chromeInstances = new Map<string, ChromeTranslatorInstance>();

  constructor(options: PtBrTranslatorOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.maxCacheSize = options.maxCacheSize ?? 300;
  }

  public async translate(
    rawText: string,
    sourceLanguage: SourceLanguageCode,
  ): Promise<TranslationResult> {
    const text = rawText.trim();
    if (!text) {
      return { text: '', provider: 'none' };
    }
    const hasWord = /[\p{L}\p{N}]/u.test(text);
    if (!hasWord) {
      return { text: '', provider: 'none' };
    }

    const cacheKey = `${sourceLanguage}::${text}`;
    const cached = this.cache.get(cacheKey);
    if (cached !== undefined) {
      // Refresh LRU order
      this.cache.delete(cacheKey);
      this.cache.set(cacheKey, cached);
      return { text: cached, provider: 'cache' };
    }

    const lang = getLanguageByCode(sourceLanguage);

    // Tier 1: Chrome Built-in Translator API (only when already downloaded/available; no gesture needed)
    const chromeTranslated = await this.tryChromeTranslator(text, lang.iso6391);
    if (chromeTranslated) {
      this.setCache(cacheKey, chromeTranslated);
      return { text: chromeTranslated, provider: 'chrome-ai' };
    }

    // Tier 2: Google Translate HTTPS endpoint
    const googleTranslated = await this.tryGoogleTranslate(text, lang.translateCode);
    if (googleTranslated) {
      this.setCache(cacheKey, googleTranslated);
      return { text: googleTranslated, provider: 'google' };
    }

    // Tier 3: MyMemory fallback endpoint
    const myMemoryTranslated = await this.tryMyMemory(text, lang.translateCode);
    if (myMemoryTranslated) {
      this.setCache(cacheKey, myMemoryTranslated);
      return { text: myMemoryTranslated, provider: 'mymemory' };
    }

    throw new Error('Não foi possível traduzir o texto para Português Brasileiro.');
  }

  public async getChromeAvailability(
    sourceLanguage: SourceLanguageCode,
  ): Promise<'available' | 'downloadable' | 'downloading' | 'unavailable'> {
    const api = getChromeTranslatorApi();
    if (!api) return 'unavailable';
    const lang = getLanguageByCode(sourceLanguage);
    try {
      return await api.availability({
        sourceLanguage: lang.iso6391,
        targetLanguage: 'pt',
      });
    } catch {
      return 'unavailable';
    }
  }

  /**
   * Must be called inside a user gesture (click) when availability is 'downloadable'.
   */
  public async warmupChromeTranslator(
    sourceLanguage: SourceLanguageCode,
    onProgress?: (percent: number) => void,
  ): Promise<'ready' | 'unavailable' | 'error'> {
    const api = getChromeTranslatorApi();
    if (!api) return 'unavailable';
    const lang = getLanguageByCode(sourceLanguage);
    const pairKey = `${lang.iso6391}->pt`;

    try {
      const status = await api.availability({
        sourceLanguage: lang.iso6391,
        targetLanguage: 'pt',
      });
      if (status === 'unavailable') return 'unavailable';
      if (this.chromeInstances.has(pairKey)) {
        onProgress?.(100);
        return 'ready';
      }
      const instance = await api.create({
        sourceLanguage: lang.iso6391,
        targetLanguage: 'pt',
        monitor: onProgress
          ? (monitor) => {
              monitor.addEventListener('downloadprogress', (ev) => {
                const pct = Math.max(0, Math.min(100, Math.round((ev.loaded ?? 0) * 100)));
                onProgress(pct);
              });
            }
          : undefined,
      });
      this.chromeInstances.set(pairKey, instance);
      onProgress?.(100);
      return 'ready';
    } catch {
      return 'error';
    }
  }

  public clearCache(): void {
    this.cache.clear();
  }

  private setCache(key: string, value: string): void {
    if (this.cache.has(key)) {
      this.cache.delete(key);
    }
    this.cache.set(key, value);
    while (this.cache.size > this.maxCacheSize) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }

  private async tryChromeTranslator(text: string, iso6391: string): Promise<string | null> {
    const api = getChromeTranslatorApi();
    if (!api) return null;
    const pairKey = `${iso6391}->pt`;

    try {
      let instance = this.chromeInstances.get(pairKey);
      if (!instance) {
        const availability = await api.availability({
          sourceLanguage: iso6391,
          targetLanguage: 'pt',
        });
        // Never invoke create() when 'downloadable' without user activation
        if (availability !== 'available') {
          return null;
        }
        instance = await api.create({
          sourceLanguage: iso6391,
          targetLanguage: 'pt',
        });
        this.chromeInstances.set(pairKey, instance);
      }
      const out = await instance.translate(text);
      return typeof out === 'string' && out.trim() ? out.trim() : null;
    } catch {
      this.chromeInstances.delete(pairKey);
      return null;
    }
  }

  private async tryGoogleTranslate(text: string, sourceCode: string): Promise<string | null> {
    try {
      const url = new URL('https://translate.googleapis.com/translate_a/single');
      url.searchParams.set('client', 'gtx');
      url.searchParams.set('sl', sourceCode);
      url.searchParams.set('tl', TARGET_LANGUAGE);
      url.searchParams.set('dt', 't');
      url.searchParams.set('q', text);

      const res = await this.fetchImpl(url.toString(), {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) return null;

      const data = (await res.json()) as unknown;
      if (!Array.isArray(data) || !Array.isArray(data[0])) return null;

      const joined = data[0]
        .map((segment) => (Array.isArray(segment) && typeof segment[0] === 'string' ? segment[0] : ''))
        .join('')
        .trim();

      return joined || null;
    } catch {
      return null;
    }
  }

  private async tryMyMemory(text: string, sourceCode: string): Promise<string | null> {
    try {
      const url = new URL('https://api.mymemory.translated.net/get');
      url.searchParams.set('q', text);
      url.searchParams.set('langpair', `${sourceCode}|${TARGET_LANGUAGE}`);

      const res = await this.fetchImpl(url.toString(), {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) return null;

      const data = (await res.json()) as {
        responseStatus?: number;
        responseData?: { translatedText?: string };
      };
      if (data.responseStatus && data.responseStatus !== 200) return null;
      const out = data.responseData?.translatedText?.trim();
      return out || null;
    } catch {
      return null;
    }
  }
}
