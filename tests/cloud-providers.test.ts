import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_GEMINI_MODEL,
  parseStreamedSubtitleText,
  resetGeminiModelCache,
  testCloudProviderKey,
  transcribeAndTranslateWithGemini,
  transcribeAndTranslateWithGroq,
  transcribeAndTranslateWithOpenAI,
} from '../src/shared/cloud-providers';
import {
  CURRENT_SETTINGS_VERSION,
  DEFAULT_SETTINGS,
  mergeSettings,
  migrateStoredSettings,
} from '../src/shared/storage';
import { PtBrTranslator } from '../src/shared/translator';

const SAMPLE_PCM = new Float32Array(1600);

function makeSseResponse(events: unknown[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const evt of events) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(evt)}\n\n`));
      }
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
  });
}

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

  it('streams Gemini SSE progressively with MINIMAL thinking and ignores thought parts', async () => {
    const sse = makeSseResponse([
      { candidates: [{ content: { parts: [{ text: 'internal reasoning', thought: true }] } }] },
      { candidates: [{ content: { parts: [{ text: 'PT: Olá ' }] } }] },
      { candidates: [{ content: { parts: [{ text: 'pessoal!' }] } }] },
      { candidates: [{ content: { parts: [{ text: '\nORIG: Hello everyone!' }] } }] },
    ]);
    const mockFetch = vi.fn().mockResolvedValueOnce(sse);
    const partials: string[] = [];

    const result = await transcribeAndTranslateWithGemini(
      SAMPLE_PCM,
      'en-US',
      'AQ.fake_test_key',
      [],
      mockFetch,
      DEFAULT_GEMINI_MODEL,
      {
        bilingual: true,
        onPartial: (p) => partials.push(p.ptBr),
      },
    );

    expect(result).toEqual({ original: 'Hello everyone!', ptBr: 'Olá pessoal!' });
    expect(partials).toEqual(['Olá pessoal!']);
    expect(partials.join(' ')).not.toContain('internal reasoning');

    const calledUrl = String(mockFetch.mock.calls[0]?.[0] ?? '');
    const calledInit = mockFetch.mock.calls[0]?.[1] as {
      headers?: Record<string, string>;
      body?: string;
    };
    expect(calledUrl).toContain(`models/${DEFAULT_GEMINI_MODEL}:streamGenerateContent?alt=sse`);
    expect(calledUrl).not.toContain('gemini-2.5-flash');
    expect(calledUrl).not.toContain('key=');
    expect(calledInit.headers?.['x-goog-api-key']).toBe('AQ.fake_test_key');

    const sentBody = JSON.parse(calledInit.body ?? '{}') as {
      generationConfig?: { thinkingConfig?: { thinkingLevel?: string }; maxOutputTokens?: number };
    };
    expect(sentBody.generationConfig?.thinkingConfig?.thinkingLevel).toBe('MINIMAL');
    expect(sentBody.generationConfig?.maxOutputTokens).toBe(160);
  });

  it('retries without thinkingConfig if a model returns HTTP 400 mentioning thinking', async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response('thinkingConfig is not supported for this model', { status: 400 }),
      )
      .mockResolvedValueOnce(
        makeSseResponse([
          { candidates: [{ content: { parts: [{ text: 'PT: Tudo bem?\nORIG: All good?' }] } }] },
        ]),
      );

    const result = await transcribeAndTranslateWithGemini(
      SAMPLE_PCM,
      'en-US',
      'AQ.fake_test_key',
      [],
      mockFetch,
    );
    expect(result).toEqual({ original: 'All good?', ptBr: 'Tudo bem?' });
    expect(mockFetch).toHaveBeenCalledTimes(2);
    const retryBody = JSON.parse(String(mockFetch.mock.calls[1]?.[1]?.body ?? '{}')) as {
      generationConfig?: Record<string, unknown>;
    };
    expect(retryBody.generationConfig?.thinkingConfig).toBeUndefined();
  });

  it('parses both line-by-line and JSON formats and handles NONE', () => {
    expect(parseStreamedSubtitleText('PT: Oi\nORIG: Hi', true)).toEqual({
      ptBr: 'Oi',
      original: 'Hi',
    });
    expect(parseStreamedSubtitleText('PT: Oi\nORIG: Hi', false)).toEqual({
      ptBr: 'Oi',
      original: '',
    });
    expect(parseStreamedSubtitleText('{"original":"こんにちは","ptBr":"Olá!"}', true)).toEqual({
      original: 'こんにちは',
      ptBr: 'Olá!',
    });
    expect(parseStreamedSubtitleText('NONE', true)).toEqual({ original: '', ptBr: '' });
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
          { status: 200, headers: { 'Content-Type': 'application/json' } },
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
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

    const first = await transcribeAndTranslateWithGemini(
      SAMPLE_PCM,
      'en-US',
      'AQ.fake_test_key',
      [],
      mockFetch,
    );
    expect(first).toEqual({ original: 'Hello', ptBr: 'Olá' });
    expect(String(mockFetch.mock.calls[0]?.[0])).toContain(
      'models/gemini-3.5-flash-lite:streamGenerateContent?alt=sse',
    );
    expect(String(mockFetch.mock.calls[1]?.[0])).toContain(
      'models/gemini-helium:streamGenerateContent?alt=sse',
    );

    const second = await transcribeAndTranslateWithGemini(
      SAMPLE_PCM,
      'en-US',
      'AQ.fake_test_key',
      [],
      mockFetch,
    );
    expect(second).toEqual({ original: 'Bye', ptBr: 'Tchau' });
    expect(mockFetch).toHaveBeenCalledTimes(3);
    expect(String(mockFetch.mock.calls[2]?.[0])).toContain(
      'models/gemini-helium:streamGenerateContent?alt=sse',
    );
  });

  it('does not trigger fallback on HTTP 401 auth errors', async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce(new Response('API key not valid', { status: 401 }));

    await expect(
      transcribeAndTranslateWithGemini(SAMPLE_PCM, 'en-US', 'AQ.bad_test_key', [], mockFetch),
    ).rejects.toThrow(/401/);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('migrates legacy v1 and v2 latency defaults and gemini-2.5-flash to v3 defaults', () => {
    expect(DEFAULT_SETTINGS.settingsVersion).toBe(CURRENT_SETTINGS_VERSION);
    expect(DEFAULT_SETTINGS.audio.maxChunkDurationMs).toBe(3000);
    expect(DEFAULT_SETTINGS.audio.silenceDurationMs).toBe(320);

    const v1 = migrateStoredSettings({
      geminiModel: 'gemini-2.5-flash',
      audio: { maxChunkDurationMs: 5000, silenceDurationMs: 550 },
    });
    expect(v1.migrated).toBe(true);
    expect(v1.settings.settingsVersion).toBe(CURRENT_SETTINGS_VERSION);
    expect(v1.settings.geminiModel).toBe('gemini-3.5-flash-lite');
    expect(v1.settings.audio.maxChunkDurationMs).toBe(3000);
    expect(v1.settings.audio.silenceDurationMs).toBe(320);

    const v2 = migrateStoredSettings({
      settingsVersion: 2,
      audio: { maxChunkDurationMs: 1800, silenceDurationMs: 260 },
    });
    expect(v2.migrated).toBe(true);
    expect(v2.settings.settingsVersion).toBe(CURRENT_SETTINGS_VERSION);
    expect(v2.settings.audio.maxChunkDurationMs).toBe(3000);
    expect(v2.settings.audio.silenceDurationMs).toBe(320);

    // Already on v3 -> preserves explicit user customization (even 5000ms)
    const manual = migrateStoredSettings({
      settingsVersion: CURRENT_SETTINGS_VERSION,
      audio: { maxChunkDurationMs: 5000, silenceDurationMs: 550 },
    });
    expect(manual.migrated).toBe(false);
    expect(manual.settings.audio.maxChunkDurationMs).toBe(5000);
    expect(manual.settings.audio.silenceDurationMs).toBe(550);

    const custom = mergeSettings(DEFAULT_SETTINGS, {
      engine: 'deepgram',
      geminiModel: 'gemini-3.8-flash',
    });
    expect(custom.engine).toBe('deepgram');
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
    const dgOkFetch = vi.fn().mockResolvedValueOnce(new Response('{}', { status: 200 }));
    expect(await testCloudProviderKey('deepgram', 'dg_fake_key', dgOkFetch)).toMatchObject({
      ok: true,
    });
    expect(String(dgOkFetch.mock.calls[0]?.[0] ?? '')).toBe('https://api.deepgram.com/v1/projects');
    expect((dgOkFetch.mock.calls[0]?.[1] as { headers?: Record<string, string> })?.headers).toEqual({
      Authorization: 'Token dg_fake_key',
    });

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
