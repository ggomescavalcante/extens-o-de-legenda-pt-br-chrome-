import { cleanWhisperText } from './hallucination-filter';
import { getLanguageByCode, type SourceLanguageCode } from './languages';
import type { PtBrTranslator } from './translator';
import type { CloudTranscriptResult, EngineProvider, KeyTestResult } from './types';
import { arrayBufferToBase64, encodeWav } from './wav-encoder';

export interface GeminiStreamOptions {
  bilingual?: boolean;
  onPartial?: (partial: CloudTranscriptResult) => void;
  signal?: AbortSignal;
}

function buildTranslationSystemPrompt(sourceLabel: string): string {
  return [
    `Você é um tradutor profissional de legendas de vídeo de ${sourceLabel} para Português Brasileiro (pt-BR).`,
    'Traduza de forma natural, concisa e fiel ao contexto falado no Brasil.',
    'Responda APENAS com a tradução em pt-BR, sem aspas, notas ou explicações.',
  ].join(' ');
}

function buildContextUserPrompt(text: string, recentContext: string[]): string {
  const ctx = recentContext.slice(-2).filter(Boolean);
  if (ctx.length === 0) return text;
  return `Contexto anterior (não retraduzir): "${ctx.join(' / ')}"\nTrecho para traduzir:\n${text}`;
}

export async function transcribeAndTranslateWithGroq(
  pcm: Float32Array,
  sourceLanguage: SourceLanguageCode,
  apiKey: string,
  recentContext: string[],
  fallbackTranslator: PtBrTranslator,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<CloudTranscriptResult> {
  const key = apiKey.trim();
  if (!key) {
    throw new Error('Configure sua chave de API da Groq nas Configurações.');
  }

  const lang = getLanguageByCode(sourceLanguage);
  const wav = encodeWav(pcm, 16000);
  const form = new FormData();
  form.append('file', new Blob([wav], { type: 'audio/wav' }), 'audio.wav');
  form.append('model', 'whisper-large-v3-turbo');
  form.append('language', lang.iso6391);
  form.append('response_format', 'json');
  form.append('temperature', '0');

  const sttRes = await fetchImpl('https://api.groq.com/openai/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}` },
    body: form,
    signal,
  });

  if (!sttRes.ok) {
    throw new Error(`Erro Groq STT (${sttRes.status}): ${await safeReadError(sttRes)}`);
  }

  const sttData = (await sttRes.json()) as { text?: string };
  const original = cleanWhisperText(sttData.text ?? '');
  if (!original) {
    return { original: '', ptBr: '' };
  }

  try {
    const trRes = await fetchImpl('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'llama-3.1-8b-instant',
        temperature: 0.1,
        max_tokens: 120,
        messages: [
          { role: 'system', content: buildTranslationSystemPrompt(lang.labelPtBr) },
          { role: 'user', content: buildContextUserPrompt(original, recentContext) },
        ],
      }),
      signal,
    });
    if (trRes.ok) {
      const trData = (await trRes.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const ptBr = trData.choices?.[0]?.message?.content?.trim();
      if (ptBr) return { original, ptBr };
    }
  } catch (err) {
    if (signal?.aborted) throw err;
    // Fallback below
  }

  const fallback = await fallbackTranslator.translate(original, sourceLanguage);
  return { original, ptBr: fallback.text };
}

export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';

export const GEMINI_FALLBACK_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-helium',
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-flash-latest',
] as const;

let cachedWorkingGeminiModel: string | null = null;
let cachedForPreferredGeminiModel: string | null = null;

export function resetGeminiModelCache(): void {
  cachedWorkingGeminiModel = null;
  cachedForPreferredGeminiModel = null;
}

function normalizeGeminiModel(model?: string): string {
  const trimmed = (model ?? '').trim().replace(/^models\//, '');
  if (!trimmed || trimmed === 'gemini-2.5-flash') {
    return DEFAULT_GEMINI_MODEL;
  }
  return trimmed;
}

function buildGeminiCandidateModels(preferredModel?: string): string[] {
  const normalizedPreferred = normalizeGeminiModel(preferredModel);
  const ordered: string[] = [];
  if (
    cachedWorkingGeminiModel &&
    cachedForPreferredGeminiModel === normalizedPreferred
  ) {
    ordered.push(cachedWorkingGeminiModel);
  }
  ordered.push(normalizedPreferred, ...GEMINI_FALLBACK_MODELS);
  return [...new Set(ordered)];
}

export function parseStreamedSubtitleText(
  raw: string,
  bilingual = true,
): CloudTranscriptResult {
  const trimmed = raw.replace(/^```(?:json|text)?\s*/i, '').replace(/\s*```$/, '').trim();
  if (!trimmed || /^NONE\b/i.test(trimmed)) {
    return { original: '', ptBr: '' };
  }

  if (trimmed.startsWith('{')) {
    return parseGeminiJson(trimmed);
  }

  let ptBr = '';
  let original = '';

  const lines = trimmed.split(/\r?\n/);
  for (const line of lines) {
    const clean = line.trim();
    if (!clean) continue;
    const ptMatch = /^PT(?:[-_]BR)?\s*:\s*(.*)$/i.exec(clean);
    if (ptMatch) {
      ptBr = ptMatch[1].trim();
      continue;
    }
    const origMatch = /^ORIG(?:INAL)?\s*:\s*(.*)$/i.exec(clean);
    if (origMatch) {
      original = origMatch[1].trim();
      continue;
    }
    // If model omitted prefixes, treat the first non-empty line as PT-BR
    if (!ptBr) {
      ptBr = clean;
    } else if (bilingual && !original) {
      original = clean;
    }
  }

  if (/^NONE\b/i.test(ptBr)) {
    return { original: '', ptBr: '' };
  }

  return {
    ptBr,
    original: bilingual ? original : '',
  };
}

interface GeminiResponsePayload {
  candidates?: Array<{
    content?: {
      parts?: Array<{
        text?: string;
        thought?: boolean;
      }>;
    };
  }>;
}

function extractGeminiDeltaText(payload: GeminiResponsePayload): string {
  const parts = payload.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return '';
  let text = '';
  for (const part of parts) {
    // CRITICAL: never leak thinking/reasoning traces into video subtitles
    if (part.thought === true) continue;
    if (typeof part.text === 'string') {
      text += part.text;
    }
  }
  return text;
}

async function consumeGeminiSseStream(
  res: Response,
  bilingual: boolean,
  onPartial?: (partial: CloudTranscriptResult) => void,
): Promise<string> {
  if (!res.body || typeof res.body.getReader !== 'function') {
    return await res.text();
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let sseBuffer = '';
  let accumulated = '';
  let lastEmittedPt = '';

  const processEventBlock = (block: string): void => {
    const dataLines = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim());
    if (dataLines.length === 0) return;

    const payloadText = dataLines.join('\n');
    if (!payloadText || payloadText === '[DONE]') return;

    let parsedPayload: GeminiResponsePayload;
    try {
      parsedPayload = JSON.parse(payloadText) as GeminiResponsePayload;
    } catch {
      return;
    }

    const delta = extractGeminiDeltaText(parsedPayload);
    if (!delta) return;
    accumulated += delta;

    if (onPartial) {
      const partial = parseStreamedSubtitleText(accumulated, bilingual);
      if (partial.ptBr.trim().length >= 4 && partial.ptBr !== lastEmittedPt) {
        lastEmittedPt = partial.ptBr;
        onPartial(partial);
      }
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    sseBuffer += decoder.decode(value, { stream: true });

    let sepIndex = sseBuffer.search(/\r?\n\r?\n/);
    while (sepIndex !== -1) {
      const match = sseBuffer.slice(sepIndex).match(/^\r?\n\r?\n/);
      const sepLen = match ? match[0].length : 2;
      const block = sseBuffer.slice(0, sepIndex);
      sseBuffer = sseBuffer.slice(sepIndex + sepLen);
      processEventBlock(block);
      sepIndex = sseBuffer.search(/\r?\n\r?\n/);
    }
  }

  sseBuffer += decoder.decode();
  if (sseBuffer.trim()) {
    processEventBlock(sseBuffer);
  }

  return accumulated;
}

export async function transcribeAndTranslateWithGemini(
  pcm: Float32Array,
  sourceLanguage: SourceLanguageCode,
  apiKey: string,
  recentContext: string[],
  fetchImpl: typeof fetch = fetch,
  preferredModel: string = DEFAULT_GEMINI_MODEL,
  options: GeminiStreamOptions = {},
): Promise<CloudTranscriptResult> {
  const key = apiKey.trim();
  if (!key) {
    throw new Error('Configure sua chave de API do Google Gemini nas Configurações.');
  }

  const bilingual = options.bilingual !== false;
  const lang = getLanguageByCode(sourceLanguage);
  const wav = encodeWav(pcm, 16000);
  const audioBase64 = arrayBufferToBase64(wav);
  const ctxLine =
    recentContext.length > 0
      ? `Trecho já legendado antes (NÃO repita estas palavras): "${recentContext.slice(-2).join(' / ')}"`
      : '';

  const formatInstruction = bilingual
    ? 'Formato obrigatório (sem markdown, PT primeiro):\nPT: <tradução pt-BR>\nORIG: <fala original>'
    : 'Formato obrigatório (sem markdown):\nPT: <tradução pt-BR>';

  const prompt = [
    `Traduza apenas a fala NOVA deste áudio em ${lang.labelPtBr} (${lang.nativeLabel}) para Português Brasileiro natural.`,
    'Se não houver fala humana inteligível ou nada novo além do contexto, responda exatamente: NONE',
    ctxLine,
    formatInstruction,
  ]
    .filter(Boolean)
    .join('\n');

  const buildRequestBody = (includeThinkingConfig: boolean): string =>
    JSON.stringify({
      contents: [
        {
          role: 'user',
          parts: [
            { text: prompt },
            {
              inline_data: {
                mime_type: 'audio/wav',
                data: audioBase64,
              },
            },
          ],
        },
      ],
      generationConfig: {
        maxOutputTokens: 160,
        ...(includeThinkingConfig
          ? { thinkingConfig: { thinkingLevel: 'MINIMAL' } }
          : {}),
      },
    });

  const normalizedPreferred = normalizeGeminiModel(preferredModel);
  const candidates = buildGeminiCandidateModels(normalizedPreferred);
  const notFoundModels: string[] = [];
  let res: Response | null = null;

  for (const model of candidates) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
    let attempt = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': key,
      },
      body: buildRequestBody(true),
      signal: options.signal,
    });

    if (attempt.status === 404) {
      notFoundModels.push(model);
      continue;
    }

    // Fallback gracefully if a specific Gemini model rejects thinkingConfig
    if (attempt.status === 400) {
      const errorText = await safeReadError(attempt);
      if (/thinking/i.test(errorText)) {
        attempt = await fetchImpl(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': key,
          },
          body: buildRequestBody(false),
          signal: options.signal,
        });
        if (attempt.status === 404) {
          notFoundModels.push(model);
          continue;
        }
        if (!attempt.ok) {
          throw new Error(`Erro Gemini (${attempt.status}): ${await safeReadError(attempt)}`);
        }
      } else {
        throw new Error(`Erro Gemini (400): ${errorText}`);
      }
    } else if (!attempt.ok) {
      throw new Error(`Erro Gemini (${attempt.status}): ${await safeReadError(attempt)}`);
    }

    cachedWorkingGeminiModel = model;
    cachedForPreferredGeminiModel = normalizedPreferred;
    res = attempt;
    break;
  }

  if (!res) {
    throw new Error(
      `Nenhum modelo Gemini disponível para sua chave (404 em: ${notFoundModels.join(', ')}). Tente selecionar outro modelo nas Configurações ou use Groq/Local.`,
    );
  }

  const contentType = res.headers?.get('content-type') ?? '';
  let rawText = '';
  if (contentType.includes('text/event-stream')) {
    rawText = await consumeGeminiSseStream(res, bilingual, options.onPartial);
  } else {
    const data = (await res.json()) as GeminiResponsePayload;
    rawText = extractGeminiDeltaText(data).trim();
  }

  if (!rawText) {
    return { original: '', ptBr: '' };
  }

  const parsed = parseStreamedSubtitleText(rawText, bilingual);
  const ptBr = parsed.ptBr.trim();
  if (!ptBr) {
    return { original: '', ptBr: '' };
  }

  if (!bilingual) {
    const cleanedPt = cleanWhisperText(ptBr);
    return cleanedPt ? { original: '', ptBr: cleanedPt } : { original: '', ptBr: '' };
  }

  const original = parsed.original ? cleanWhisperText(parsed.original) : '';
  // Keep valid ptBr even if ORIG line wasn't emitted or got truncated
  return { original, ptBr };
}

function parseGeminiJson(raw: string): CloudTranscriptResult {
  const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  try {
    const obj = JSON.parse(cleaned) as { original?: unknown; ptBr?: unknown };
    return {
      original: typeof obj.original === 'string' ? obj.original : '',
      ptBr: typeof obj.ptBr === 'string' ? obj.ptBr : '',
    };
  } catch {
    return { original: '', ptBr: '' };
  }
}

export async function transcribeAndTranslateWithOpenAI(
  pcm: Float32Array,
  sourceLanguage: SourceLanguageCode,
  apiKey: string,
  recentContext: string[],
  fallbackTranslator: PtBrTranslator,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<CloudTranscriptResult> {
  const key = apiKey.trim();
  if (!key) {
    throw new Error('Configure sua chave de API da OpenAI nas Configurações.');
  }

  const lang = getLanguageByCode(sourceLanguage);
  const wav = encodeWav(pcm, 16000);
  const form = new FormData();
  form.append('file', new Blob([wav], { type: 'audio/wav' }), 'audio.wav');
  form.append('model', 'whisper-1');
  form.append('language', lang.iso6391);
  form.append('response_format', 'json');

  const sttRes = await fetchImpl('https://api.openai.com/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}` },
    body: form,
    signal,
  });

  if (!sttRes.ok) {
    throw new Error(`Erro OpenAI STT (${sttRes.status}): ${await safeReadError(sttRes)}`);
  }

  const sttData = (await sttRes.json()) as { text?: string };
  const original = cleanWhisperText(sttData.text ?? '');
  if (!original) {
    return { original: '', ptBr: '' };
  }

  try {
    const trRes = await fetchImpl('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'gpt-4o-mini',
        temperature: 0.1,
        max_tokens: 120,
        messages: [
          { role: 'system', content: buildTranslationSystemPrompt(lang.labelPtBr) },
          { role: 'user', content: buildContextUserPrompt(original, recentContext) },
        ],
      }),
      signal,
    });
    if (trRes.ok) {
      const trData = (await trRes.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const ptBr = trData.choices?.[0]?.message?.content?.trim();
      if (ptBr) return { original, ptBr };
    }
  } catch (err) {
    if (signal?.aborted) throw err;
    // Fallback below
  }

  const fallback = await fallbackTranslator.translate(original, sourceLanguage);
  return { original, ptBr: fallback.text };
}

export async function testCloudProviderKey(
  provider: Exclude<EngineProvider, 'local'>,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<KeyTestResult> {
  const key = apiKey.trim();
  if (!key) {
    return { ok: false, message: 'Cole uma chave de API antes de testar.' };
  }

  try {
    let res: Response;
    if (provider === 'deepgram') {
      res = await fetchImpl('https://api.deepgram.com/v1/projects', {
        headers: { Authorization: `Token ${key}` },
      });
    } else if (provider === 'groq') {
      res = await fetchImpl('https://api.groq.com/openai/v1/models', {
        headers: { Authorization: `Bearer ${key}` },
      });
    } else if (provider === 'openai') {
      res = await fetchImpl('https://api.openai.com/v1/models', {
        headers: { Authorization: `Bearer ${key}` },
      });
    } else {
      res = await fetchImpl('https://generativelanguage.googleapis.com/v1beta/models', {
        headers: { 'x-goog-api-key': key },
      });
    }

    if (res.ok) {
      if (provider === 'gemini') {
        const availableModel = await detectRecommendedGeminiModel(res);
        if (availableModel) {
          return {
            ok: true,
            message: `Chave válida! Modelo pronto: ${availableModel}`,
          };
        }
      }
      return { ok: true, message: 'Chave válida e conectada com sucesso!' };
    }
    if (res.status === 401 || res.status === 403) {
      return { ok: false, message: 'Chave inválida ou sem permissão (HTTP ' + res.status + ').' };
    }
    return { ok: false, message: `Falha na validação (HTTP ${res.status}).` };
  } catch {
    return { ok: false, message: 'Erro de rede ao conectar com o provedor.' };
  }
}

async function detectRecommendedGeminiModel(res: Response): Promise<string | null> {
  try {
    const data = (await res.json()) as {
      models?: Array<{ name?: string }>;
    };
    if (!Array.isArray(data.models) || data.models.length === 0) return null;
    const names = new Set(
      data.models
        .map((m) => (typeof m.name === 'string' ? m.name.replace(/^models\//, '') : ''))
        .filter(Boolean),
    );
    for (const candidate of GEMINI_FALLBACK_MODELS) {
      if (names.has(candidate)) return candidate;
    }
    return null;
  } catch {
    return null;
  }
}

async function safeReadError(res: Response): Promise<string> {
  try {
    const text = await res.text();
    const compact = text.replace(/\s+/g, ' ').trim();
    return compact.slice(0, 140) || res.statusText;
  } catch {
    return res.statusText || 'falha na requisição';
  }
}
