import { AudioChunker, type EmittedAudioChunk } from '../shared/audio-chunker';
import {
  transcribeAndTranslateWithGemini,
  transcribeAndTranslateWithGroq,
  transcribeAndTranslateWithOpenAI,
} from '../shared/cloud-providers';
import { cleanWhisperText } from '../shared/hallucination-filter';
import { getLanguageByCode } from '../shared/languages';
import { PtBrTranslator } from '../shared/translator';
import type {
  ApiKeys,
  ExtensionSettings,
  LocalWhisperModel,
  RuntimeMessage,
  SessionPhase,
  SubtitleEntry,
} from '../shared/types';

type WorkerResponse =
  | { type: 'progress'; percent: number; file?: string; status?: string }
  | { type: 'ready'; modelId: LocalWhisperModel; backend: string }
  | { type: 'result'; requestId: string; text: string; inferenceMs: number }
  | { type: 'error'; requestId?: string; message: string };

interface PendingRequest {
  resolve: (text: string) => void;
  reject: (err: Error) => void;
}

const MAX_QUEUE_SIZE = 2;

const translator = new PtBrTranslator();
const chunker = new AudioChunker({ sampleRate: 16000 });

let worker: Worker | null = null;
let workerReady = false;
let workerBackendLabel = 'WASM (CPU)';
let pendingWorkerRequests = new Map<string, PendingRequest>();
let preloadResolve: (() => void) | null = null;
let preloadReject: ((err: Error) => void) | null = null;

let activeTabId: number | null = null;
let activeSettings: ExtensionSettings | null = null;
let activeApiKeys: ApiKeys = { groqApiKey: '', geminiApiKey: '', openaiApiKey: '' };

let mediaStream: MediaStream | null = null;
let audioContext: AudioContext | null = null;
let workletNode: AudioWorkletNode | null = null;
let keepalivePort: chrome.runtime.Port | null = null;

let isCapturing = false;
let isProcessingQueue = false;
let chunkQueue: EmittedAudioChunk[] = [];
let recentOriginalContext: string[] = [];
let sequenceCounter = 0;

function sendStatus(
  phase: SessionPhase,
  statusMessage: string,
  modelProgress: number | null = null,
  lastError: string | null = null,
  backendLabel?: string,
): void {
  const msg: RuntimeMessage = {
    type: 'OFFSCREEN_STATUS_UPDATE',
    tabId: activeTabId,
    phase,
    modelProgress,
    statusMessage,
    lastError,
    backendLabel: backendLabel ?? (activeSettings?.engine === 'local' ? workerBackendLabel : undefined),
  };
  chrome.runtime.sendMessage(msg).catch(() => undefined);
}

function sendSubtitle(entry: SubtitleEntry): void {
  if (activeTabId === null) return;
  const msg: RuntimeMessage = {
    type: 'OFFSCREEN_SUBTITLE_RESULT',
    tabId: activeTabId,
    entry,
  };
  chrome.runtime.sendMessage(msg).catch(() => undefined);
}

function ensureKeepalivePort(): void {
  if (keepalivePort) return;
  try {
    keepalivePort = chrome.runtime.connect({ name: 'offscreen-keepalive' });
    keepalivePort.onDisconnect.addListener(() => {
      keepalivePort = null;
    });
  } catch {
    keepalivePort = null;
  }
}

function closeKeepalivePort(): void {
  if (!keepalivePort) return;
  try {
    keepalivePort.disconnect();
  } catch {
    // Ignore
  }
  keepalivePort = null;
}

function ensureWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(chrome.runtime.getURL('whisper-worker.js'), { type: 'module' });
  worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
    const data = event.data;
    if (data.type === 'progress') {
      const label =
        data.percent >= 100
          ? 'Preparando modelo de voz local...'
          : `Baixando modelo de voz local... ${data.percent}%`;
      sendStatus('loading-model', label, data.percent, null);
      return;
    }

    if (data.type === 'ready') {
      workerReady = true;
      workerBackendLabel = data.backend;
      if (preloadResolve) {
        const res = preloadResolve;
        preloadResolve = null;
        preloadReject = null;
        res();
      }
      if (isCapturing) {
        sendStatus('listening', `Ouvindo áudio da aba (${workerBackendLabel})`, null, null, workerBackendLabel);
      } else {
        sendStatus('idle', `Modelo local pronto (${workerBackendLabel})`, 100, null, workerBackendLabel);
      }
      return;
    }

    if (data.type === 'result') {
      const pending = pendingWorkerRequests.get(data.requestId);
      if (pending) {
        pendingWorkerRequests.delete(data.requestId);
        pending.resolve(data.text);
      }
      return;
    }

    if (data.type === 'error') {
      if (data.requestId && pendingWorkerRequests.has(data.requestId)) {
        const pending = pendingWorkerRequests.get(data.requestId)!;
        pendingWorkerRequests.delete(data.requestId);
        pending.reject(new Error(data.message));
      } else if (preloadReject) {
        const rej = preloadReject;
        preloadResolve = null;
        preloadReject = null;
        rej(new Error(data.message));
      } else {
        sendStatus('error', 'Erro no modelo local', null, data.message);
      }
    }
  };
  worker.onerror = (ev) => {
    const message = ev.message || 'Falha inesperada no worker Whisper local.';
    for (const pending of pendingWorkerRequests.values()) {
      pending.reject(new Error(message));
    }
    pendingWorkerRequests.clear();
    if (preloadReject) {
      const rej = preloadReject;
      preloadResolve = null;
      preloadReject = null;
      rej(new Error(message));
    }
    sendStatus('error', 'Erro no reconhecimento local', null, message);
  };
  return worker;
}

function transcribeLocal(
  samples: Float32Array,
  settings: ExtensionSettings,
): Promise<string> {
  const w = ensureWorker();
  const lang = getLanguageByCode(settings.sourceLanguage);
  const requestId = `req-${Date.now()}-${++sequenceCounter}`;
  const wasmPath = chrome.runtime.getURL('ort/');

  if (!workerReady) {
    sendStatus('loading-model', 'Carregando modelo de voz local...', 0, null);
  }

  return new Promise<string>((resolve, reject) => {
    pendingWorkerRequests.set(requestId, { resolve, reject });
    // Copy samples so transfer does not invalidate caller reference if reused
    const copy = new Float32Array(samples);
    w.postMessage(
      {
        type: 'transcribe',
        requestId,
        audio: copy,
        whisperLanguage: lang.whisperLanguage,
        modelId: settings.localModel,
        wasmPath,
        preferWebGpu: settings.preferWebGpu,
      },
      [copy.buffer],
    );
  });
}

async function preloadLocalModel(
  model: LocalWhisperModel,
  preferWebGpu: boolean,
): Promise<{ ok: boolean; error?: string; backend?: string }> {
  const w = ensureWorker();
  const wasmPath = chrome.runtime.getURL('ort/');
  workerReady = false;
  sendStatus('loading-model', 'Baixando modelo de voz local... 0%', 0, null);

  return new Promise((resolve) => {
    preloadResolve = () => resolve({ ok: true, backend: workerBackendLabel });
    preloadReject = (err) => resolve({ ok: false, error: err.message });
    w.postMessage({
      type: 'load',
      modelId: model,
      wasmPath,
      preferWebGpu,
    });
  });
}

async function processChunk(chunk: EmittedAudioChunk): Promise<void> {
  if (!isCapturing || !activeSettings || activeTabId === null) return;
  const settings = activeSettings;
  const keys = activeApiKeys;
  const sourceLang = settings.sourceLanguage;

  sendStatus('transcribing', 'Transcrevendo e traduzindo para PT-BR...', null, null);

  let original = '';
  let ptBr = '';

  if (settings.engine === 'local') {
    const rawText = await transcribeLocal(chunk.samples, settings);
    original = cleanWhisperText(rawText);
    if (!original) {
      if (isCapturing) {
        sendStatus('listening', `Ouvindo áudio da aba (${workerBackendLabel})`, null, null);
      }
      return;
    }
    const translated = await translator.translate(original, sourceLang);
    ptBr = translated.text.trim();
  } else if (settings.engine === 'groq') {
    const result = await transcribeAndTranslateWithGroq(
      chunk.samples,
      sourceLang,
      keys.groqApiKey,
      recentOriginalContext,
      translator,
    );
    original = result.original;
    ptBr = result.ptBr;
  } else if (settings.engine === 'gemini') {
    const result = await transcribeAndTranslateWithGemini(
      chunk.samples,
      sourceLang,
      keys.geminiApiKey,
      recentOriginalContext,
      fetch,
      settings.geminiModel,
    );
    original = result.original;
    ptBr = result.ptBr;
  } else {
    const result = await transcribeAndTranslateWithOpenAI(
      chunk.samples,
      sourceLang,
      keys.openaiApiKey,
      recentOriginalContext,
      translator,
    );
    original = result.original;
    ptBr = result.ptBr;
  }

  if (!isCapturing) return;

  if (!original || !ptBr) {
    sendStatus('listening', 'Ouvindo áudio da aba...', null, null);
    return;
  }

  recentOriginalContext.push(original);
  if (recentOriginalContext.length > 4) {
    recentOriginalContext = recentOriginalContext.slice(-4);
  }

  const entry: SubtitleEntry = {
    id: `sub-${Date.now()}-${++sequenceCounter}`,
    original,
    ptBr,
    sourceLanguage: sourceLang,
    timestampMs: Date.now(),
    durationMs: chunk.durationMs,
    source: 'audio',
  };

  sendSubtitle(entry);
  sendStatus(
    'listening',
    settings.engine === 'local'
      ? `Ouvindo áudio da aba (${workerBackendLabel})`
      : 'Ouvindo áudio da aba...',
    null,
    null,
  );
}

async function drainQueue(): Promise<void> {
  if (isProcessingQueue) return;
  isProcessingQueue = true;

  try {
    while (chunkQueue.length > 0 && isCapturing) {
      const next = chunkQueue.shift()!;
      try {
        await processChunk(next);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        sendStatus('error', 'Falha ao legendar trecho', null, message);
      }
    }
  } finally {
    isProcessingQueue = false;
  }
}

function enqueueChunk(chunk: EmittedAudioChunk): void {
  if (!isCapturing) return;
  // Keep captions real-time by dropping oldest pending chunk when backlog grows
  while (chunkQueue.length >= MAX_QUEUE_SIZE) {
    chunkQueue.shift();
  }
  chunkQueue.push(chunk);
  void drainQueue();
}

async function stopCapture(notifyIdle = true): Promise<void> {
  isCapturing = false;
  chunkQueue = [];
  chunker.reset();

  if (workletNode) {
    try {
      workletNode.port.onmessage = null;
      workletNode.disconnect();
    } catch {
      // Ignore
    }
    workletNode = null;
  }

  if (audioContext) {
    try {
      await audioContext.close();
    } catch {
      // Ignore
    }
    audioContext = null;
  }

  if (mediaStream) {
    for (const track of mediaStream.getTracks()) {
      try {
        track.stop();
      } catch {
        // Ignore
      }
    }
    mediaStream = null;
  }

  closeKeepalivePort();

  if (notifyIdle) {
    sendStatus('idle', 'Captura encerrada', null, null);
  }
  activeTabId = null;
}

async function startCapture(
  streamId: string,
  tabId: number,
  settings: ExtensionSettings,
  apiKeys: ApiKeys,
): Promise<{ ok: boolean; error?: string }> {
  await stopCapture(false);

  activeTabId = tabId;
  activeSettings = settings;
  activeApiKeys = apiKeys;
  recentOriginalContext = [];
  chunkQueue = [];
  chunker.reset();
  chunker.updateConfig({
    vadThreshold: settings.audio.vadThreshold,
    silenceDurationMs: settings.audio.silenceDurationMs,
    maxChunkDurationMs: settings.audio.maxChunkDurationMs,
  });

  try {
    const constraints = {
      audio: {
        mandatory: {
          chromeMediaSource: 'tab',
          chromeMediaSourceId: streamId,
        },
      },
      video: false,
    } as unknown as MediaStreamConstraints;

    const stream = await navigator.mediaDevices.getUserMedia(constraints);
    mediaStream = stream;

    // Preserve native sample rate so tab playback quality stays crisp and never mutes
    const ctx = new AudioContext();
    audioContext = ctx;
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    const source = ctx.createMediaStreamSource(stream);
    // CRITICAL: Reconnect tab audio immediately to destination so the user keeps hearing the video
    source.connect(ctx.destination);

    await ctx.audioWorklet.addModule(chrome.runtime.getURL('audio-processor.js'));
    const processor = new AudioWorkletNode(ctx, 'legenda-audio-processor', {
      numberOfInputs: 1,
      numberOfOutputs: 0,
      channelCount: 2,
    });
    workletNode = processor;

    processor.port.onmessage = (event: MessageEvent<{ samples: Float32Array; rms: number }>) => {
      if (!isCapturing) return;
      const { samples, rms } = event.data;
      const emitted = chunker.push(samples, rms);
      for (const chunk of emitted) {
        enqueueChunk(chunk);
      }
    };

    // Do NOT connect processor to ctx.destination to avoid duplicating tab audio
    source.connect(processor);

    isCapturing = true;
    ensureKeepalivePort();

    if (stream.getAudioTracks()[0]) {
      stream.getAudioTracks()[0].addEventListener('ended', () => {
        if (isCapturing) {
          void stopCapture(true);
        }
      });
    }

    if (settings.engine === 'local') {
      if (!workerReady) {
        sendStatus('loading-model', 'Preparando modelo de voz local...', 0, null);
        // Kick off model download/load immediately while audio starts buffering
        void preloadLocalModel(settings.localModel, settings.preferWebGpu);
      } else {
        sendStatus(
          'listening',
          `Ouvindo áudio da aba (${workerBackendLabel})`,
          null,
          null,
          workerBackendLabel,
        );
      }
    } else {
      sendStatus('listening', 'Ouvindo áudio da aba...', null, null);
    }

    return { ok: true };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Não foi possível capturar o áudio desta aba.';
    await stopCapture(false);
    sendStatus('error', 'Erro ao iniciar captura', null, message);
    return { ok: false, error: message };
  }
}

chrome.runtime.onMessage.addListener((message: RuntimeMessage, _sender, sendResponse) => {
  if (message.type === 'OFFSCREEN_START') {
    void startCapture(message.streamId, message.tabId, message.settings, message.apiKeys).then(
      sendResponse,
    );
    return true;
  }

  if (message.type === 'OFFSCREEN_STOP') {
    void stopCapture(true).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (message.type === 'OFFSCREEN_UPDATE_CONFIG') {
    const prevModel = activeSettings?.localModel;
    const prevWebGpu = activeSettings?.preferWebGpu;
    activeSettings = message.settings;
    activeApiKeys = message.apiKeys;
    chunker.updateConfig({
      vadThreshold: message.settings.audio.vadThreshold,
      silenceDurationMs: message.settings.audio.silenceDurationMs,
      maxChunkDurationMs: message.settings.audio.maxChunkDurationMs,
    });

    if (
      message.settings.engine === 'local' &&
      (prevModel !== message.settings.localModel || prevWebGpu !== message.settings.preferWebGpu)
    ) {
      workerReady = false;
      if (isCapturing) {
        void preloadLocalModel(message.settings.localModel, message.settings.preferWebGpu);
      }
    }

    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'OFFSCREEN_PRELOAD_MODEL') {
    void preloadLocalModel(message.model, message.preferWebGpu).then(sendResponse);
    return true;
  }

  return false;
});
