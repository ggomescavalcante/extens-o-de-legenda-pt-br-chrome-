import { testCloudProviderKey } from '../shared/cloud-providers';
import {
  appendTranscriptEntry,
  clearTranscriptHistory,
  DEFAULT_SESSION_STATE,
  getApiKeys,
  getSessionState,
  getSettings,
  getTranscriptHistory,
  saveSessionState,
  saveSettings,
} from '../shared/storage';
import { PtBrTranslator } from '../shared/translator';
import type {
  ExtensionSettings,
  RuntimeMessage,
  SessionStatus,
  StateResponse,
  SubtitleEntry,
} from '../shared/types';

const nativeTranslator = new PtBrTranslator();
const OFFSCREEN_URL = 'offscreen.html';

let currentState: SessionStatus = { ...DEFAULT_SESSION_STATE };
let stateReady: Promise<void> | null = null;
let offscreenCreatePromise: Promise<void> | null = null;

function ensureStateLoaded(): Promise<void> {
  if (!stateReady) {
    stateReady = getSessionState().then((saved) => {
      currentState = saved;
    });
  }
  return stateReady;
}

function isRestrictedUrl(url: string | undefined): boolean {
  if (!url) return true;
  const lower = url.toLowerCase();
  return (
    lower.startsWith('chrome://') ||
    lower.startsWith('chrome-extension://') ||
    lower.startsWith('edge://') ||
    lower.startsWith('about:') ||
    lower.startsWith('view-source:') ||
    lower.startsWith('devtools://') ||
    lower.startsWith('https://chrome.google.com/webstore') ||
    lower.startsWith('https://chromewebstore.google.com')
  );
}

async function updateBadge(state: SessionStatus): Promise<void> {
  try {
    if (!state.active && state.phase !== 'loading-model') {
      if (state.phase === 'error') {
        await chrome.action.setBadgeText({ text: '!' });
        await chrome.action.setBadgeBackgroundColor({ color: '#dc2626' });
      } else {
        await chrome.action.setBadgeText({ text: '' });
      }
      return;
    }

    if (state.phase === 'loading-model' && typeof state.modelProgress === 'number') {
      const pctText = state.modelProgress >= 100 ? 'OK' : `${state.modelProgress}%`;
      await chrome.action.setBadgeText({ text: pctText });
      await chrome.action.setBadgeBackgroundColor({ color: '#2563eb' });
      return;
    }

    await chrome.action.setBadgeText({ text: 'ON' });
    await chrome.action.setBadgeBackgroundColor({ color: '#059669' });
  } catch {
    // Ignore badge errors on restricted browser states
  }
}

async function broadcastState(lastEntry?: SubtitleEntry): Promise<void> {
  await saveSessionState(currentState);
  await updateBadge(currentState);

  const msg: RuntimeMessage = {
    type: 'STATE_BROADCAST',
    state: currentState,
    lastEntry,
  };
  chrome.runtime.sendMessage(msg).catch(() => undefined);

  if (currentState.tabId !== null) {
    const statusMsg: RuntimeMessage = {
      type: 'OVERLAY_SET_STATUS',
      active: currentState.active,
      phase: currentState.phase,
      modelProgress: currentState.modelProgress,
      statusMessage: currentState.statusMessage,
      lastError: currentState.lastError,
    };
    chrome.tabs.sendMessage(currentState.tabId, statusMsg).catch(() => undefined);
  }
}

async function hasOffscreenDocument(): Promise<boolean> {
  if ('getContexts' in chrome.runtime && typeof chrome.runtime.getContexts === 'function') {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
      documentUrls: [chrome.runtime.getURL(OFFSCREEN_URL)],
    });
    return contexts.length > 0;
  }
  return false;
}

async function ensureOffscreenDocument(): Promise<void> {
  if (await hasOffscreenDocument()) return;
  if (offscreenCreatePromise) {
    await offscreenCreatePromise;
    return;
  }

  offscreenCreatePromise = chrome.offscreen
    .createDocument({
      url: OFFSCREEN_URL,
      reasons: [
        chrome.offscreen.Reason.USER_MEDIA,
        chrome.offscreen.Reason.AUDIO_PLAYBACK,
      ],
      justification:
        'Capturar e transcrever o áudio da aba para gerar legendas em Português Brasileiro mantendo o áudio do vídeo audível.',
    })
    .finally(() => {
      offscreenCreatePromise = null;
    });

  await offscreenCreatePromise;
}

async function ensureContentScript(tabId: number): Promise<void> {
  try {
    const pong = (await chrome.tabs.sendMessage(tabId, { type: 'PING' } satisfies RuntimeMessage)) as
      | { ok?: boolean }
      | undefined;
    if (pong?.ok) return;
  } catch {
    // Not injected yet — inject into all frames below
  }

  await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    files: ['content.js'],
  });
}

async function pushStyleToTab(tabId: number, settings: ExtensionSettings): Promise<void> {
  const msg: RuntimeMessage = {
    type: 'OVERLAY_SET_STYLE',
    style: settings.style,
    preferNativeTracks: settings.audio.preferNativeTracks,
    sourceLanguage: settings.sourceLanguage,
  };
  await chrome.tabs.sendMessage(tabId, msg).catch(() => undefined);
}

async function startCaptureForTab(requestedTabId?: number): Promise<{ ok: boolean; error?: string }> {
  await ensureStateLoaded();

  const tab =
    typeof requestedTabId === 'number'
      ? await chrome.tabs.get(requestedTabId)
      : (await chrome.tabs.query({ active: true, currentWindow: true }))[0];

  if (!tab?.id) {
    return { ok: false, error: 'Nenhuma aba ativa encontrada.' };
  }

  if (isRestrictedUrl(tab.url)) {
    return {
      ok: false,
      error:
        'Esta página interna do Chrome não permite captura de áudio. Abra um site com vídeo e tente novamente.',
    };
  }

  const settings = await getSettings();
  const apiKeys = await getApiKeys();

  if (settings.engine === 'deepgram' && !apiKeys.deepgramApiKey) {
    return {
      ok: false,
      error: 'Configure sua chave de API da Deepgram nas Configurações antes de iniciar.',
    };
  }
  if (settings.engine === 'groq' && !apiKeys.groqApiKey) {
    return {
      ok: false,
      error: 'Configure sua chave de API da Groq nas Configurações antes de iniciar.',
    };
  }
  if (settings.engine === 'gemini' && !apiKeys.geminiApiKey) {
    return {
      ok: false,
      error: 'Configure sua chave de API do Google Gemini nas Configurações antes de iniciar.',
    };
  }
  if (settings.engine === 'openai' && !apiKeys.openaiApiKey) {
    return {
      ok: false,
      error: 'Configure sua chave de API da OpenAI nas Configurações antes de iniciar.',
    };
  }

  try {
    await ensureContentScript(tab.id);
    await pushStyleToTab(tab.id, settings);
  } catch {
    return {
      ok: false,
      error: 'Não foi possível injetar o overlay de legendas nesta página. Recarregue a aba e tente novamente.',
    };
  }

  let streamId: string;
  try {
    streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      error: `Permissão de captura de áudio recusada: ${detail}`,
    };
  }

  try {
    await ensureOffscreenDocument();
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `Falha ao abrir documento offscreen: ${detail}` };
  }

  currentState = {
    active: true,
    tabId: tab.id,
    tabTitle: tab.title ?? '',
    tabUrl: tab.url ?? '',
    phase: settings.engine === 'local' ? 'loading-model' : 'listening',
    modelProgress: settings.engine === 'local' ? 0 : null,
    statusMessage:
      settings.engine === 'local'
        ? 'Iniciando modelo de voz local...'
        : 'Iniciando captura de áudio...',
    lastError: null,
    engine: settings.engine,
  };
  await broadcastState();

  try {
    const resp = (await chrome.runtime.sendMessage({
      type: 'OFFSCREEN_START',
      streamId,
      tabId: tab.id,
      settings,
      apiKeys,
    } satisfies RuntimeMessage)) as { ok?: boolean; error?: string } | undefined;

    if (!resp?.ok) {
      currentState = {
        ...currentState,
        active: false,
        phase: 'error',
        lastError: resp?.error ?? 'Falha desconhecida ao iniciar captura.',
        statusMessage: 'Erro ao iniciar captura',
      };
      await broadcastState();
      return { ok: false, error: currentState.lastError ?? 'Erro ao iniciar captura.' };
    }

    return { ok: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    currentState = {
      ...currentState,
      active: false,
      phase: 'error',
      lastError: message,
      statusMessage: 'Erro ao comunicar com o capturador de áudio',
    };
    await broadcastState();
    return { ok: false, error: message };
  }
}

async function stopCapture(): Promise<{ ok: boolean }> {
  await ensureStateLoaded();
  const prevTabId = currentState.tabId;

  if (await hasOffscreenDocument()) {
    await chrome.runtime
      .sendMessage({ type: 'OFFSCREEN_STOP' } satisfies RuntimeMessage)
      .catch(() => undefined);
  }

  currentState = {
    ...DEFAULT_SESSION_STATE,
    active: false,
    tabId: null,
    phase: 'idle',
    statusMessage: 'Legendas pausadas',
    engine: currentState.engine,
  };
  await broadcastState();

  if (prevTabId !== null) {
    chrome.tabs
      .sendMessage(prevTabId, {
        type: 'OVERLAY_SET_STATUS',
        active: false,
        phase: 'idle',
        modelProgress: null,
        statusMessage: '',
        lastError: null,
      } satisfies RuntimeMessage)
      .catch(() => undefined);
  }

  return { ok: true };
}

async function notifyConfigChanged(): Promise<void> {
  const settings = await getSettings();
  const apiKeys = await getApiKeys();

  currentState = {
    ...currentState,
    engine: settings.engine,
  };

  if (await hasOffscreenDocument()) {
    await chrome.runtime
      .sendMessage({
        type: 'OFFSCREEN_UPDATE_CONFIG',
        settings,
        apiKeys,
      } satisfies RuntimeMessage)
      .catch(() => undefined);
  }

  if (currentState.tabId !== null) {
    await pushStyleToTab(currentState.tabId, settings);
  }
  await broadcastState();
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name === 'offscreen-keepalive') {
    port.onDisconnect.addListener(() => {
      // Keepalive ended (capture stopped or offscreen closed)
    });
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void ensureStateLoaded().then(() => {
    if (currentState.active && currentState.tabId === tabId) {
      void stopCapture();
    }
  });
});

chrome.commands.onCommand.addListener((command) => {
  if (command !== 'toggle-subtitles') return;
  void ensureStateLoaded().then(async () => {
    if (currentState.active) {
      await stopCapture();
    } else {
      await startCaptureForTab();
    }
  });
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (
    (areaName === 'sync' && 'legenda_ptbr_settings' in changes) ||
    (areaName === 'local' && 'legenda_ptbr_api_keys' in changes)
  ) {
    void notifyConfigChanged();
  }
});

chrome.runtime.onMessage.addListener((message: RuntimeMessage, sender, sendResponse) => {
  if (message.type === 'GET_STATE') {
    void (async () => {
      await ensureStateLoaded();
      const settings = await getSettings();
      const activeTab = (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
      const historyTabId = currentState.tabId ?? activeTab?.id ?? null;
      const history = historyTabId !== null ? await getTranscriptHistory(historyTabId) : [];
      const response: StateResponse = {
        state: currentState,
        settings,
        history,
      };
      sendResponse(response);
    })();
    return true;
  }

  if (message.type === 'START_CAPTURE') {
    void startCaptureForTab(message.tabId).then(sendResponse);
    return true;
  }

  if (message.type === 'STOP_CAPTURE') {
    void stopCapture().then(sendResponse);
    return true;
  }

  if (message.type === 'UPDATE_SETTINGS') {
    void (async () => {
      const updated = await saveSettings(message.partial);
      await notifyConfigChanged();
      sendResponse({ ok: true, settings: updated });
    })();
    return true;
  }

  if (message.type === 'TRANSLATE_NATIVE_CUE') {
    void (async () => {
      try {
        const result = await nativeTranslator.translate(message.text, message.sourceLanguage);
        if (result.text && sender.tab?.id) {
          const entry: SubtitleEntry = {
            id: `nat-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            original: message.text.trim(),
            ptBr: result.text,
            sourceLanguage: message.sourceLanguage,
            timestampMs: Date.now(),
            durationMs: 3200,
            source: 'native-track',
          };
          await appendTranscriptEntry(sender.tab.id, entry);
          sendResponse({ ok: true, entry });
        } else {
          sendResponse({ ok: false });
        }
      } catch (err) {
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    })();
    return true;
  }

  if (message.type === 'PRELOAD_LOCAL_MODEL') {
    void (async () => {
      try {
        await ensureOffscreenDocument();
        const resp = await chrome.runtime.sendMessage({
          type: 'OFFSCREEN_PRELOAD_MODEL',
          model: message.model,
          preferWebGpu: message.preferWebGpu,
        } satisfies RuntimeMessage);
        sendResponse(resp);
      } catch (err) {
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    })();
    return true;
  }

  if (message.type === 'TEST_API_KEY') {
    void testCloudProviderKey(message.provider, message.apiKey).then(sendResponse);
    return true;
  }

  if (message.type === 'CLEAR_TRANSCRIPT') {
    void (async () => {
      const targetTabId =
        message.tabId ??
        currentState.tabId ??
        (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id;
      if (typeof targetTabId === 'number') {
        await clearTranscriptHistory(targetTabId);
      }
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (message.type === 'OFFSCREEN_STATUS_UPDATE') {
    void (async () => {
      await ensureStateLoaded();
      currentState = {
        ...currentState,
        active: message.phase === 'idle' ? false : currentState.active,
        phase: message.phase,
        modelProgress: message.modelProgress,
        statusMessage: message.statusMessage,
        lastError: message.lastError,
        backendLabel: message.backendLabel ?? currentState.backendLabel,
      };
      await broadcastState();
    })();
    return false;
  }

  if (message.type === 'OFFSCREEN_SUBTITLE_RESULT') {
    void (async () => {
      // Push to overlay immediately for minimum perceived latency
      chrome.tabs
        .sendMessage(message.tabId, {
          type: 'OVERLAY_SET_SUBTITLE',
          entry: message.entry,
        } satisfies RuntimeMessage)
        .catch(() => undefined);

      if (message.entry.isPartial) {
        return;
      }

      await ensureStateLoaded();
      await appendTranscriptEntry(message.tabId, message.entry);
      await broadcastState(message.entry);
    })();
    return false;
  }

  return false;
});
