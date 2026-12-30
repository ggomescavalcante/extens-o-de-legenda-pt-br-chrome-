import { DEFAULT_SOURCE_LANGUAGE, isSupportedLanguage } from './languages';
import type {
  ApiKeys,
  DeepPartial,
  ExtensionSettings,
  SessionStatus,
  SubtitleEntry,
} from './types';

export const CURRENT_SETTINGS_VERSION = 3;

export const DEFAULT_SETTINGS: ExtensionSettings = {
  settingsVersion: CURRENT_SETTINGS_VERSION,
  sourceLanguage: DEFAULT_SOURCE_LANGUAGE,
  engine: 'local',
  localModel: 'onnx-community/whisper-base',
  geminiModel: 'gemini-3.5-flash-lite',
  preferWebGpu: true,
  style: {
    fontSize: 22,
    bgOpacity: 0.78,
    textColor: '#ffffff',
    originalColor: '#d1fae5',
    bottomOffsetPx: 56,
    bilingual: true,
    autoHideSeconds: 6,
  },
  audio: {
    vadThreshold: 0.012,
    silenceDurationMs: 320,
    maxChunkDurationMs: 3000,
    preferNativeTracks: false,
  },
};

export const DEFAULT_API_KEYS: ApiKeys = {
  deepgramApiKey: '',
  groqApiKey: '',
  geminiApiKey: '',
  openaiApiKey: '',
};

export const DEFAULT_SESSION_STATE: SessionStatus = {
  active: false,
  tabId: null,
  tabTitle: '',
  tabUrl: '',
  phase: 'idle',
  modelProgress: null,
  statusMessage: 'Pronto para legendar',
  lastError: null,
  engine: 'local',
};

const SETTINGS_KEY = 'legenda_ptbr_settings';
const API_KEYS_KEY = 'legenda_ptbr_api_keys';
const SESSION_STATE_KEY = 'legenda_ptbr_session_state';
const HISTORY_PREFIX = 'legenda_ptbr_history_';
const MAX_HISTORY_ENTRIES = 120;

export function mergeSettings(
  base: ExtensionSettings,
  partial?: DeepPartial<ExtensionSettings>,
): ExtensionSettings {
  if (!partial) return structuredClone(base);
  const nextSource = isSupportedLanguage(partial.sourceLanguage)
    ? partial.sourceLanguage
    : base.sourceLanguage;

  const nextEngine =
    partial.engine === 'local' ||
    partial.engine === 'deepgram' ||
    partial.engine === 'groq' ||
    partial.engine === 'gemini' ||
    partial.engine === 'openai'
      ? partial.engine
      : base.engine;

  const nextModel =
    partial.localModel === 'onnx-community/whisper-base' ||
    partial.localModel === 'onnx-community/whisper-tiny'
      ? partial.localModel
      : base.localModel;

  const rawGeminiModel =
    typeof partial.geminiModel === 'string' ? partial.geminiModel.trim() : '';
  const nextGeminiModel =
    !rawGeminiModel || rawGeminiModel === 'gemini-2.5-flash'
      ? base.geminiModel === 'gemini-2.5-flash'
        ? 'gemini-3.5-flash-lite'
        : base.geminiModel
      : rawGeminiModel;

  return {
    settingsVersion:
      typeof partial.settingsVersion === 'number'
        ? partial.settingsVersion
        : (base.settingsVersion ?? CURRENT_SETTINGS_VERSION),
    sourceLanguage: nextSource,
    engine: nextEngine,
    localModel: nextModel,
    geminiModel: nextGeminiModel,
    preferWebGpu:
      typeof partial.preferWebGpu === 'boolean' ? partial.preferWebGpu : base.preferWebGpu,
    style: {
      fontSize: clampNumber(partial.style?.fontSize, 14, 42, base.style.fontSize),
      bgOpacity: clampNumber(partial.style?.bgOpacity, 0, 1, base.style.bgOpacity),
      textColor:
        typeof partial.style?.textColor === 'string' && partial.style.textColor
          ? partial.style.textColor
          : base.style.textColor,
      originalColor:
        typeof partial.style?.originalColor === 'string' && partial.style.originalColor
          ? partial.style.originalColor
          : base.style.originalColor,
      bottomOffsetPx: clampNumber(
        partial.style?.bottomOffsetPx,
        12,
        600,
        base.style.bottomOffsetPx,
      ),
      bilingual:
        typeof partial.style?.bilingual === 'boolean'
          ? partial.style.bilingual
          : base.style.bilingual,
      autoHideSeconds: clampNumber(
        partial.style?.autoHideSeconds,
        0,
        30,
        base.style.autoHideSeconds,
      ),
    },
    audio: {
      vadThreshold: clampNumber(partial.audio?.vadThreshold, 0.002, 0.08, base.audio.vadThreshold),
      silenceDurationMs: clampNumber(
        partial.audio?.silenceDurationMs,
        150,
        1500,
        base.audio.silenceDurationMs,
      ),
      maxChunkDurationMs: clampNumber(
        partial.audio?.maxChunkDurationMs,
        1000,
        10000,
        base.audio.maxChunkDurationMs,
      ),
      preferNativeTracks:
        typeof partial.audio?.preferNativeTracks === 'boolean'
          ? partial.audio.preferNativeTracks
          : base.audio.preferNativeTracks,
    },
  };
}

export function migrateStoredSettings(
  stored?: DeepPartial<ExtensionSettings>,
): { settings: ExtensionSettings; migrated: boolean } {
  if (!stored) {
    return { settings: structuredClone(DEFAULT_SETTINGS), migrated: false };
  }

  const version = typeof stored.settingsVersion === 'number' ? stored.settingsVersion : 0;
  const merged = mergeSettings(DEFAULT_SETTINGS, stored);

  if (version >= CURRENT_SETTINGS_VERSION) {
    return { settings: merged, migrated: false };
  }

  const nextAudio = { ...merged.audio };
  if (
    stored.audio?.maxChunkDurationMs === 5000 ||
    stored.audio?.maxChunkDurationMs === 1800
  ) {
    nextAudio.maxChunkDurationMs = DEFAULT_SETTINGS.audio.maxChunkDurationMs;
  }
  if (
    stored.audio?.silenceDurationMs === 550 ||
    stored.audio?.silenceDurationMs === 260
  ) {
    nextAudio.silenceDurationMs = DEFAULT_SETTINGS.audio.silenceDurationMs;
  }

  return {
    settings: {
      ...merged,
      settingsVersion: CURRENT_SETTINGS_VERSION,
      audio: nextAudio,
    },
    migrated: true,
  };
}

function clampNumber(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

export async function getSettings(): Promise<ExtensionSettings> {
  const result = await chrome.storage.sync.get(SETTINGS_KEY);
  const stored = result[SETTINGS_KEY] as DeepPartial<ExtensionSettings> | undefined;
  const { settings, migrated } = migrateStoredSettings(stored);
  if (migrated) {
    await chrome.storage.sync.set({ [SETTINGS_KEY]: settings });
  }
  return settings;
}

export async function saveSettings(
  partial: DeepPartial<ExtensionSettings>,
): Promise<ExtensionSettings> {
  const current = await getSettings();
  const next = mergeSettings(current, {
    ...partial,
    settingsVersion: CURRENT_SETTINGS_VERSION,
  });
  await chrome.storage.sync.set({ [SETTINGS_KEY]: next });
  return next;
}

export async function resetSettings(): Promise<ExtensionSettings> {
  const next = structuredClone(DEFAULT_SETTINGS);
  await chrome.storage.sync.set({ [SETTINGS_KEY]: next });
  return next;
}

// API keys are intentionally stored ONLY in chrome.storage.local (never synced or logged).
export async function getApiKeys(): Promise<ApiKeys> {
  const result = await chrome.storage.local.get(API_KEYS_KEY);
  const stored = (result[API_KEYS_KEY] as Partial<ApiKeys> | undefined) ?? {};
  return {
    deepgramApiKey: typeof stored.deepgramApiKey === 'string' ? stored.deepgramApiKey.trim() : '',
    groqApiKey: typeof stored.groqApiKey === 'string' ? stored.groqApiKey.trim() : '',
    geminiApiKey: typeof stored.geminiApiKey === 'string' ? stored.geminiApiKey.trim() : '',
    openaiApiKey: typeof stored.openaiApiKey === 'string' ? stored.openaiApiKey.trim() : '',
  };
}

export async function saveApiKeys(partial: Partial<ApiKeys>): Promise<ApiKeys> {
  const current = await getApiKeys();
  const next: ApiKeys = {
    deepgramApiKey:
      typeof partial.deepgramApiKey === 'string'
        ? partial.deepgramApiKey.trim()
        : current.deepgramApiKey,
    groqApiKey:
      typeof partial.groqApiKey === 'string' ? partial.groqApiKey.trim() : current.groqApiKey,
    geminiApiKey:
      typeof partial.geminiApiKey === 'string'
        ? partial.geminiApiKey.trim()
        : current.geminiApiKey,
    openaiApiKey:
      typeof partial.openaiApiKey === 'string'
        ? partial.openaiApiKey.trim()
        : current.openaiApiKey,
  };
  await chrome.storage.local.set({ [API_KEYS_KEY]: next });
  return next;
}

export async function getSessionState(): Promise<SessionStatus> {
  const area = chrome.storage.session ?? chrome.storage.local;
  const result = await area.get(SESSION_STATE_KEY);
  const stored = result[SESSION_STATE_KEY] as Partial<SessionStatus> | undefined;
  return {
    ...DEFAULT_SESSION_STATE,
    ...(stored ?? {}),
  };
}

export async function saveSessionState(state: SessionStatus): Promise<void> {
  const area = chrome.storage.session ?? chrome.storage.local;
  await area.set({ [SESSION_STATE_KEY]: state });
}

export async function getTranscriptHistory(tabId: number): Promise<SubtitleEntry[]> {
  const area = chrome.storage.session ?? chrome.storage.local;
  const key = `${HISTORY_PREFIX}${tabId}`;
  const result = await area.get(key);
  const list = result[key];
  return Array.isArray(list) ? (list as SubtitleEntry[]) : [];
}

export async function appendTranscriptEntry(
  tabId: number,
  entry: SubtitleEntry,
): Promise<SubtitleEntry[]> {
  const area = chrome.storage.session ?? chrome.storage.local;
  const key = `${HISTORY_PREFIX}${tabId}`;
  const current = await getTranscriptHistory(tabId);
  const updated = [...current, entry].slice(-MAX_HISTORY_ENTRIES);
  await area.set({ [key]: updated });
  return updated;
}

export async function clearTranscriptHistory(tabId: number): Promise<void> {
  const area = chrome.storage.session ?? chrome.storage.local;
  const key = `${HISTORY_PREFIX}${tabId}`;
  await area.remove(key);
}
