import type { SourceLanguageCode } from './languages';

export type EngineProvider = 'local' | 'deepgram' | 'groq' | 'gemini' | 'openai';

export type LocalWhisperModel =
  | 'onnx-community/whisper-base'
  | 'onnx-community/whisper-tiny';

export interface SubtitleStyleSettings {
  fontSize: number;
  bgOpacity: number;
  textColor: string;
  originalColor: string;
  bottomOffsetPx: number;
  bilingual: boolean;
  autoHideSeconds: number;
}

export interface AudioSettings {
  vadThreshold: number;
  silenceDurationMs: number;
  maxChunkDurationMs: number;
  preferNativeTracks: boolean;
}

export interface ExtensionSettings {
  settingsVersion?: number;
  sourceLanguage: SourceLanguageCode;
  engine: EngineProvider;
  localModel: LocalWhisperModel;
  geminiModel: string;
  preferWebGpu: boolean;
  style: SubtitleStyleSettings;
  audio: AudioSettings;
}

export interface ApiKeys {
  deepgramApiKey: string;
  groqApiKey: string;
  geminiApiKey: string;
  openaiApiKey: string;
}

export interface SubtitleEntry {
  id: string;
  original: string;
  ptBr: string;
  sourceLanguage: SourceLanguageCode;
  timestampMs: number;
  durationMs: number;
  source: 'audio' | 'native-track';
  isPartial?: boolean;
}

export type SessionPhase =
  | 'idle'
  | 'loading-model'
  | 'listening'
  | 'transcribing'
  | 'error';

export interface SessionStatus {
  active: boolean;
  tabId: number | null;
  tabTitle: string;
  tabUrl: string;
  phase: SessionPhase;
  modelProgress: number | null;
  statusMessage: string;
  lastError: string | null;
  engine: EngineProvider;
  backendLabel?: string;
}

export interface TranslationResult {
  text: string;
  provider: 'chrome-ai' | 'google' | 'mymemory' | 'cache' | 'none';
}

export interface CloudTranscriptResult {
  original: string;
  ptBr: string;
}

export interface KeyTestResult {
  ok: boolean;
  message: string;
}

export type RuntimeMessage =
  | { type: 'PING' }
  | { type: 'GET_STATE' }
  | { type: 'START_CAPTURE'; tabId?: number }
  | { type: 'STOP_CAPTURE' }
  | { type: 'UPDATE_SETTINGS'; partial: DeepPartial<ExtensionSettings> }
  | {
      type: 'TRANSLATE_NATIVE_CUE';
      text: string;
      sourceLanguage: SourceLanguageCode;
    }
  | {
      type: 'PRELOAD_LOCAL_MODEL';
      model: LocalWhisperModel;
      preferWebGpu: boolean;
    }
  | {
      type: 'TEST_API_KEY';
      provider: Exclude<EngineProvider, 'local'>;
      apiKey: string;
    }
  | { type: 'CLEAR_TRANSCRIPT'; tabId?: number }
  | {
      type: 'OFFSCREEN_START';
      streamId: string;
      tabId: number;
      settings: ExtensionSettings;
      apiKeys: ApiKeys;
    }
  | { type: 'OFFSCREEN_STOP' }
  | {
      type: 'OFFSCREEN_UPDATE_CONFIG';
      settings: ExtensionSettings;
      apiKeys: ApiKeys;
    }
  | {
      type: 'OFFSCREEN_PRELOAD_MODEL';
      model: LocalWhisperModel;
      preferWebGpu: boolean;
    }
  | {
      type: 'OFFSCREEN_STATUS_UPDATE';
      tabId: number | null;
      phase: SessionPhase;
      modelProgress: number | null;
      statusMessage: string;
      lastError: string | null;
      backendLabel?: string;
    }
  | {
      type: 'OFFSCREEN_SUBTITLE_RESULT';
      tabId: number;
      entry: SubtitleEntry;
    }
  | {
      type: 'OVERLAY_SET_SUBTITLE';
      entry: SubtitleEntry;
    }
  | {
      type: 'OVERLAY_SET_STATUS';
      active: boolean;
      phase: SessionPhase;
      modelProgress: number | null;
      statusMessage: string;
      lastError: string | null;
    }
  | {
      type: 'OVERLAY_SET_STYLE';
      style: SubtitleStyleSettings;
      preferNativeTracks: boolean;
      sourceLanguage: SourceLanguageCode;
    }
  | {
      type: 'STATE_BROADCAST';
      state: SessionStatus;
      lastEntry?: SubtitleEntry;
    };

export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K];
};

export interface StateResponse {
  state: SessionStatus;
  settings: ExtensionSettings;
  history: SubtitleEntry[];
}
