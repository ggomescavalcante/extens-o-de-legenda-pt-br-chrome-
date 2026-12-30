import {
  env,
  pipeline,
  type AutomaticSpeechRecognitionPipeline,
} from '@huggingface/transformers';
import type { LocalWhisperModel } from '../shared/types';

type WorkerRequest =
  | {
      type: 'load';
      modelId: LocalWhisperModel;
      wasmPath: string;
      preferWebGpu: boolean;
    }
  | {
      type: 'transcribe';
      requestId: string;
      audio: Float32Array;
      whisperLanguage: string;
      modelId: LocalWhisperModel;
      wasmPath: string;
      preferWebGpu: boolean;
    }
  | {
      type: 'dispose';
    };

type WorkerResponse =
  | { type: 'progress'; percent: number; file?: string; status?: string }
  | { type: 'ready'; modelId: LocalWhisperModel; backend: string }
  | { type: 'result'; requestId: string; text: string; inferenceMs: number }
  | { type: 'error'; requestId?: string; message: string };

let transcriber: AutomaticSpeechRecognitionPipeline | null = null;
let loadedModelId: LocalWhisperModel | null = null;
let loadedPreferWebGpu: boolean | null = null;
let loadedBackend = 'wasm';
let lastProgressEmit = 0;
let loadingPromise: Promise<AutomaticSpeechRecognitionPipeline> | null = null;

const fileProgress = new Map<string, { loaded: number; total: number }>();

function post(msg: WorkerResponse): void {
  self.postMessage(msg);
}

function configureEnv(wasmPath: string): void {
  env.allowLocalModels = false;
  env.allowRemoteModels = true;
  env.useBrowserCache = true;
  env.useWasmCache = false;
  if (env.backends.onnx.wasm) {
    env.backends.onnx.wasm.wasmPaths = wasmPath;
    env.backends.onnx.wasm.numThreads = 1;
    env.backends.onnx.wasm.proxy = false;
  }
}

async function detectWebGpu(): Promise<boolean> {
  try {
    const nav = navigator as unknown as {
      gpu?: { requestAdapter?: () => Promise<unknown | null> };
    };
    if (!nav?.gpu || typeof nav.gpu.requestAdapter !== 'function') return false;
    const adapter = await nav.gpu.requestAdapter();
    return Boolean(adapter);
  } catch {
    return false;
  }
}

function emitProgress(info: {
  status?: string;
  file?: string;
  progress?: number;
  loaded?: number;
  total?: number;
}): void {
  if (info.file && typeof info.total === 'number' && info.total > 0) {
    fileProgress.set(info.file, {
      loaded: typeof info.loaded === 'number' ? info.loaded : 0,
      total: info.total,
    });
  }

  let percent = 0;
  if (fileProgress.size > 0) {
    let loadedSum = 0;
    let totalSum = 0;
    for (const entry of fileProgress.values()) {
      loadedSum += Math.min(entry.loaded, entry.total);
      totalSum += entry.total;
    }
    percent = totalSum > 0 ? Math.round((loadedSum / totalSum) * 100) : 0;
  } else if (typeof info.progress === 'number') {
    percent = Math.round(info.progress);
  }

  const now = Date.now();
  if (info.status === 'done' || now - lastProgressEmit >= 120 || percent >= 100) {
    lastProgressEmit = now;
    post({
      type: 'progress',
      percent: Math.max(0, Math.min(100, percent)),
      file: info.file,
      status: info.status,
    });
  }
}

async function disposeCurrent(): Promise<void> {
  if (transcriber) {
    try {
      await transcriber.dispose();
    } catch {
      // Ignore dispose errors
    }
  }
  transcriber = null;
  loadedModelId = null;
  loadedPreferWebGpu = null;
  fileProgress.clear();
}

async function ensurePipeline(
  modelId: LocalWhisperModel,
  wasmPath: string,
  preferWebGpu: boolean,
): Promise<AutomaticSpeechRecognitionPipeline> {
  if (
    transcriber &&
    loadedModelId === modelId &&
    loadedPreferWebGpu === preferWebGpu
  ) {
    return transcriber;
  }

  if (loadingPromise) {
    await loadingPromise.catch(() => undefined);
    if (
      transcriber &&
      loadedModelId === modelId &&
      loadedPreferWebGpu === preferWebGpu
    ) {
      return transcriber;
    }
  }

  loadingPromise = (async () => {
    await disposeCurrent();
    configureEnv(wasmPath);

    const canUseWebGpu = preferWebGpu && (await detectWebGpu());
    if (canUseWebGpu) {
      try {
        const pipe = await pipeline('automatic-speech-recognition', modelId, {
          device: 'webgpu',
          dtype: {
            encoder_model: 'fp32',
            decoder_model_merged: 'q4',
          },
          progress_callback: emitProgress,
        });
        transcriber = pipe;
        loadedModelId = modelId;
        loadedPreferWebGpu = preferWebGpu;
        loadedBackend = 'WebGPU';
        post({ type: 'ready', modelId, backend: loadedBackend });
        return pipe;
      } catch (err) {
        console.warn('[Legenda PT-BR] Falha ao iniciar WebGPU, usando fallback WASM:', err);
        fileProgress.clear();
      }
    }

    const pipe = await pipeline('automatic-speech-recognition', modelId, {
      device: 'wasm',
      dtype: 'q8',
      progress_callback: emitProgress,
    });
    transcriber = pipe;
    loadedModelId = modelId;
    loadedPreferWebGpu = preferWebGpu;
    loadedBackend = 'WASM (CPU)';
    post({ type: 'ready', modelId, backend: loadedBackend });
    return pipe;
  })();

  try {
    return await loadingPromise;
  } finally {
    loadingPromise = null;
  }
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const data = event.data;
  try {
    if (data.type === 'dispose') {
      await disposeCurrent();
      return;
    }

    if (data.type === 'load') {
      await ensurePipeline(data.modelId, data.wasmPath, data.preferWebGpu);
      return;
    }

    if (data.type === 'transcribe') {
      const asr = await ensurePipeline(data.modelId, data.wasmPath, data.preferWebGpu);
      const started = performance.now();
      const output = await asr(data.audio, {
        language: data.whisperLanguage,
        task: 'transcribe',
        return_timestamps: false,
        num_beams: 1,
        max_new_tokens: 64,
      });
      const text = Array.isArray(output)
        ? output.map((o) => o.text ?? '').join(' ').trim()
        : (output.text ?? '').trim();
      post({
        type: 'result',
        requestId: data.requestId,
        text,
        inferenceMs: Math.round(performance.now() - started),
      });
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    post({
      type: 'error',
      requestId: data.type === 'transcribe' ? data.requestId : undefined,
      message,
    });
  }
};
