import { describe, expect, it, vi } from 'vitest';
import {
  testCloudProviderKey,
  transcribeAndTranslateWithGemini,
  transcribeAndTranslateWithGroq,
  transcribeAndTranslateWithOpenAI,
} from '../src/shared/cloud-providers';
import { PtBrTranslator } from '../src/shared/translator';

const SAMPLE_PCM = new Float32Array(1600);

describe('cloud-providers', () => {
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

  it('handles Gemini multimodal JSON response', async () => {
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
      'AIza_test',
      [],
      mockFetch,
    );
    expect(result).toEqual({ original: 'こんにちは', ptBr: 'Olá!' });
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

  it('validates API keys via testCloudProviderKey', async () => {
    const okFetch = vi.fn().mockResolvedValueOnce(new Response('{}', { status: 200 }));
    expect(await testCloudProviderKey('groq', 'gsk_ok', okFetch)).toMatchObject({ ok: true });

    const badFetch = vi.fn().mockResolvedValueOnce(new Response('unauth', { status: 401 }));
    expect(await testCloudProviderKey('openai', 'sk_bad', badFetch)).toMatchObject({ ok: false });
  });
});
