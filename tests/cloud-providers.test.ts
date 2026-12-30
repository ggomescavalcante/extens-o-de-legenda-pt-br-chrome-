import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_GEMINI_MODEL,
  resetGeminiModelCache,
  testCloudProviderKey,
  transcribeAndTranslateWithGemini,
  transcribeAndTranslateWithGroq,
  transcribeAndTranslateWithOpenAI,
} from '../src/shared/cloud-providers';
import { DEFAULT_SETTINGS, mergeSettings } from '../src/shared/storage';
import { PtBrTranslator } from '../src/shared/translator';

const SAMPLE_PCM = new Float32Array(1600);

describe('cloud-providers', () => {
  beforeEach(() => {
    resetGeminiModelCache();
  });

  it('throws clear PT-BR error when API keys are missing', async () => {
    const translator = new PtBrTranslator();
    await expect(
      transcribeAndTranslateWithGroq(SAMPLE_PCM, 'en-US', '', [], translator),
    ).rejects.toThrow(/Groq/);
    await expect(
      transcribeAndTranslateWithGemini(SAMPLE_PCM, 'en-US', '', []),
    ).rejects.toThrow(/Gemini/);
    await expect(
      transcribeAndTranslateWithOpenAI(SAMPLE_PCM, 'en-US', '', [], translator),
    ).rejects.toThrow(/OpenAI/);
  });

  it('handles Groq STT + LLM translation flow', async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ text: 'How are you today?' }), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ choices: [{ message: { content: 'Como você está hoje?' } }] }),
          { status: 200 },
        ),
      );
    const translator = new PtBrTranslator({ fetchImpl: mockFetch });
    const result = await transcribeAndTranslateWithGroq(
      SAMPLE_PCM,
      'en-US',
      'gsk_test',
      [],
      translator,
      mockFetch,
    );
    expect(result).toEqual({
      original: 'How are you today?',
      ptBr: 'Como você está hoje?',
    });
  });

  it('uses gemini-3.5-flash-lite with x-goog-api-key header and no query param key', async () => {
    const mockFetch = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: '```json\n{"original":"こんにちは","ptBr":"Olá!"}\n```' }],
              },
            },
          ],
        }),
        { status: 200 },
      ),
    );
    const result = await transcribeAndTranslateWithGemini(
      SAMPLE_PCM,
      'ja',
      'AQ.fake_test_key',
      [],
      mockFetch,
    );
    expect(result).toEqual({ original: 'こんにちは', ptBr: 'Olá!' });
    const calledUrl = String(mockFetch.mock.calls[0]?.[0] ?? '');
    const calledInit = mockFetch.mock.calls[0]?.[1] as { headers?: Record<string, string> } | undefined;
    expect(calledUrl).toContain(`models/${DEFAULT_GEMINI_MODEL}:generateContent`);
    expect(calledUrl).not.toContain('gemini-2.5-flash');
    expect(calledUrl).not.toContain('key=');
    expect(calledInit?.headers?.['x-goog-api-key']).toBe('AQ.fake_test_key');
  });

  it('auto-fails over to next Gemini model on HTTP 404 and caches the working model', async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce(new Response('not found', { status: 404 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [{ text: '{"original":"Hello","ptBr":"Olá"}' }],
                },
              },
            ],
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [{ text: '{"original":"Bye","ptBr":"Tchau"}' }],
                },
              },
            ],
          }),
          { status: 200 },
        ),
      );

    const first = await transcribeAndTranslateWithGemini(
      SAMPLE_PCM,
      'en-US',
      'AIza_test',
      [],
      mockFetch,
    );
    expect(first).toEqual({ original: 'Hello', ptBr: 'Olá' });
    expect(String(mockFetch.mock.calls[0]?.[0])).toContain('models/gemini-3.5-flash-lite:generateContent');
    expect(String(mockFetch.mock.calls[1]?.[0])).toContain('models/gemini-helium:generateContent');

    const second = await transcribeAndTranslateWithGemini(
      SAMPLE_PCM,
      'en-US',
      'AIza_test',
      [],
      mockFetch,
    );
    expect(second).toEqual({ original: 'Bye', ptBr: 'Tchau' });
    expect(mockFetch).toHaveBeenCalledTimes(3);
    expect(String(mockFetch.mock.calls[2]?.[0])).toContain('models/gemini-helium:generateContent');
  });

  it('does not trigger fallback on HTTP 401 auth errors', async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce(new Response('API key not valid', { status: 401 }));

    await expect(
      transcribeAndTranslateWithGemini(SAMPLE_PCM, 'en-US', 'AIza_bad', [], mockFetch),
    ).rejects.toThrow(/401/);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('migrates legacy gemini-2.5-flash setting to gemini-3.5-flash-lite', () => {
    expect(DEFAULT_SETTINGS.geminiModel).toBe('gemini-3.5-flash-lite');
    const migrated = mergeSettings(DEFAULT_SETTINGS, { geminiModel: 'gemini-2.5-flash' });
    expect(migrated.geminiModel).toBe('gemini-3.5-flash-lite');

    const custom = mergeSettings(DEFAULT_SETTINGS, { geminiModel: 'gemini-3.8-flash' });
    expect(custom.geminiModel).toBe('gemini-3.8-flash');
  });

  it('handles OpenAI STT + fallback translator when chat fails', async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ text: 'Hola amigo' }), { status: 200 }))
      .mockResolvedValueOnce(new Response('error', { status: 500 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify([[['Olá amigo', 'Hola amigo']]]), { status: 200 }),
      );
    const translator = new PtBrTranslator({ fetchImpl: mockFetch });
    const result = await transcribeAndTranslateWithOpenAI(
      SAMPLE_PCM,
      'es',
      'sk-test',
      [],
      translator,
      mockFetch,
    );
    expect(result).toEqual({ original: 'Hola amigo', ptBr: 'Olá amigo' });
  });

  it('validates API keys and detects recommended Gemini model via testCloudProviderKey', async () => {
    const okFetch = vi.fn().mockResolvedValueOnce(new Response('{}', { status: 200 }));
    expect(await testCloudProviderKey('groq', 'gsk_ok', okFetch)).toMatchObject({ ok: true });

    const geminiOkFetch = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          models: [{ name: 'models/gemini-3.8-flash' }, { name: 'models/gemini-3.5-flash-lite' }],
        }),
        { status: 200 },
      ),
    );
    const geminiResult = await testCloudProviderKey('gemini', 'AQ.fake_test_key', geminiOkFetch);
    expect(geminiResult.ok).toBe(true);
    expect(geminiResult.message).toContain('gemini-3.5-flash-lite');
    const geminiTestUrl = String(geminiOkFetch.mock.calls[0]?.[0] ?? '');
    const geminiTestInit = geminiOkFetch.mock.calls[0]?.[1] as { headers?: Record<string, string> } | undefined;
    expect(geminiTestUrl).toBe('https://generativelanguage.googleapis.com/v1beta/models');
    expect(geminiTestUrl).not.toContain('key=');
    expect(geminiTestInit?.headers?.['x-goog-api-key']).toBe('AQ.fake_test_key');

    const badFetch = vi.fn().mockResolvedValueOnce(new Response('unauth', { status: 401 }));
    expect(await testCloudProviderKey('openai', 'sk_bad', badFetch)).toMatchObject({ ok: false });
  });
});
