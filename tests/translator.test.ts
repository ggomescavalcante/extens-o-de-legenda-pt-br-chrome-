import { describe, expect, it, vi } from 'vitest';
import { PtBrTranslator } from '../src/shared/translator';

describe('PtBrTranslator', () => {
  it('translates via Google endpoint and caches subsequent calls', async () => {
    const mockFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify([
          [
            ['Olá, ', 'Hello, '],
            ['mundo!', 'world!'],
          ],
        ]),
        { status: 200 },
      ),
    );

    const translator = new PtBrTranslator({ fetchImpl: mockFetch });
    const first = await translator.translate('Hello, world!', 'en-US');
    expect(first).toEqual({ text: 'Olá, mundo!', provider: 'google' });
    expect(mockFetch).toHaveBeenCalledTimes(1);

    const second = await translator.translate('Hello, world!', 'en-US');
    expect(second).toEqual({ text: 'Olá, mundo!', provider: 'cache' });
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('falls back to MyMemory when Google Translate fails', async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce(new Response('rate limited', { status: 429 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            responseStatus: 200,
            responseData: { translatedText: 'Bom dia' },
          }),
          { status: 200 },
        ),
      );

    const translator = new PtBrTranslator({ fetchImpl: mockFetch });
    const result = await translator.translate('Guten Morgen', 'de');
    expect(result).toEqual({ text: 'Bom dia', provider: 'mymemory' });
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('returns empty result without calling network for blank/punctuation text', async () => {
    const mockFetch = vi.fn();
    const translator = new PtBrTranslator({ fetchImpl: mockFetch });
    expect(await translator.translate('   ... !!!  ', 'en-US')).toEqual({
      text: '',
      provider: 'none',
    });
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('uses Chrome built-in Translator API when already available', async () => {
    const mockTranslate = vi.fn().mockResolvedValue('Obrigado pela aula');
    const mockAvailability = vi.fn().mockResolvedValue('available');
    const mockCreate = vi.fn().mockResolvedValue({ translate: mockTranslate });

    const g = globalThis as unknown as { Translator?: unknown };
    const original = g.Translator;
    g.Translator = { availability: mockAvailability, create: mockCreate };

    try {
      const mockFetch = vi.fn();
      const translator = new PtBrTranslator({ fetchImpl: mockFetch });
      const res = await translator.translate('Grazie per la lezione', 'it');
      expect(res).toEqual({ text: 'Obrigado pela aula', provider: 'chrome-ai' });
      expect(mockFetch).not.toHaveBeenCalled();
    } finally {
      g.Translator = original;
    }
  });
});
