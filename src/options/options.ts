import { SUPPORTED_LANGUAGES, type SourceLanguageCode } from '../shared/languages';
import { getApiKeys, getSettings, resetSettings, saveApiKeys, saveSettings } from '../shared/storage';
import { PtBrTranslator } from '../shared/translator';
import type {
  EngineProvider,
  ExtensionSettings,
  KeyTestResult,
  LocalWhisperModel,
  RuntimeMessage,
} from '../shared/types';

const saveToast = document.getElementById('save-toast') as HTMLDivElement;
const engineCards = document.querySelectorAll<HTMLLabelElement>('.engine-option');
const localModelSelect = document.getElementById('local-model') as HTMLSelectElement;
const preferWebGpuCheckbox = document.getElementById('prefer-webgpu') as HTMLInputElement;
const preloadModelBtn = document.getElementById('preload-model-btn') as HTMLButtonElement;
const warmupChromeBtn = document.getElementById('warmup-chrome-btn') as HTMLButtonElement;
const localProgressWrap = document.getElementById('local-progress-wrap') as HTMLDivElement;
const localProgressLabel = document.getElementById('local-progress-label') as HTMLSpanElement;
const localProgressPct = document.getElementById('local-progress-pct') as HTMLSpanElement;
const localProgressBar = document.getElementById('local-progress-bar') as HTMLDivElement;
const localStatus = document.getElementById('local-status') as HTMLDivElement;
const translatorStatus = document.getElementById('translator-status') as HTMLDivElement;

const deepgramKeyInput = document.getElementById('deepgram-key') as HTMLInputElement;
const groqKeyInput = document.getElementById('groq-key') as HTMLInputElement;
const geminiKeyInput = document.getElementById('gemini-key') as HTMLInputElement;
const geminiModelSelect = document.getElementById('gemini-model') as HTMLSelectElement;
const openaiKeyInput = document.getElementById('openai-key') as HTMLInputElement;

const previewBox = document.getElementById('preview-box') as HTMLDivElement;
const previewOriginal = document.getElementById('preview-original') as HTMLDivElement;
const previewPtbr = document.getElementById('preview-ptbr') as HTMLDivElement;

const optBilingual = document.getElementById('opt-bilingual') as HTMLInputElement;
const optFontSize = document.getElementById('opt-font-size') as HTMLInputElement;
const optBgOpacity = document.getElementById('opt-bg-opacity') as HTMLInputElement;
const optTextColor = document.getElementById('opt-text-color') as HTMLInputElement;
const optOrigColor = document.getElementById('opt-orig-color') as HTMLInputElement;
const optBottomOffset = document.getElementById('opt-bottom-offset') as HTMLInputElement;
const optAutoHide = document.getElementById('opt-auto-hide') as HTMLInputElement;

const valFontSize = document.getElementById('val-font-size') as HTMLElement;
const valBgOpacity = document.getElementById('val-bg-opacity') as HTMLElement;
const valBottomOffset = document.getElementById('val-bottom-offset') as HTMLElement;
const valAutoHide = document.getElementById('val-auto-hide') as HTMLElement;

const optSourceLang = document.getElementById('opt-source-lang') as HTMLSelectElement;
const optVad = document.getElementById('opt-vad') as HTMLInputElement;
const optSilence = document.getElementById('opt-silence') as HTMLInputElement;
const optMaxChunk = document.getElementById('opt-max-chunk') as HTMLInputElement;
const optNativeTracks = document.getElementById('opt-native-tracks') as HTMLInputElement;
const valVad = document.getElementById('val-vad') as HTMLElement;
const valSilence = document.getElementById('val-silence') as HTMLElement;
const valMaxChunk = document.getElementById('val-max-chunk') as HTMLElement;
const resetDefaultsBtn = document.getElementById('reset-defaults-btn') as HTMLButtonElement;

const chromeTranslatorWarmup = new PtBrTranslator();
let currentSettings: ExtensionSettings;
let toastTimer: number | null = null;

function showSavedToast(): void {
  saveToast.classList.add('visible');
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => saveToast.classList.remove('visible'), 1800);
}

function populateLanguages(): void {
  optSourceLang.innerHTML = '';
  for (const lang of SUPPORTED_LANGUAGES) {
    const opt = document.createElement('option');
    opt.value = lang.code;
    opt.textContent = `${lang.flag} ${lang.labelPtBr}${lang.isDefault ? ' (Padrão)' : ''}`;
    optSourceLang.appendChild(opt);
  }
}

function renderEngineCards(engine: EngineProvider): void {
  for (const card of engineCards) {
    const radio = card.querySelector('input[type="radio"]') as HTMLInputElement;
    const selected = radio.value === engine;
    radio.checked = selected;
    card.classList.toggle('selected', selected);
  }
}

function renderPreview(): void {
  const s = currentSettings.style;
  previewBox.style.fontSize = `${s.fontSize}px`;
  previewBox.style.background = `rgba(0, 0, 0, ${s.bgOpacity.toFixed(2)})`;
  previewBox.style.marginBottom = `${Math.min(92, Math.round(s.bottomOffsetPx * 0.48))}px`;
  previewPtbr.style.color = s.textColor;
  previewOriginal.style.color = s.originalColor;
  previewOriginal.style.display = s.bilingual ? 'inline-flex' : 'none';

  valFontSize.textContent = `${s.fontSize}px`;
  valBgOpacity.textContent = `${Math.round(s.bgOpacity * 100)}%`;
  valBottomOffset.textContent = `${s.bottomOffsetPx}px`;
  valAutoHide.textContent = `${s.autoHideSeconds}s`;
}

function applySettingsToForm(): void {
  renderEngineCards(currentSettings.engine);
  localModelSelect.value = currentSettings.localModel;
  geminiModelSelect.value = currentSettings.geminiModel;
  preferWebGpuCheckbox.checked = currentSettings.preferWebGpu;

  optBilingual.checked = currentSettings.style.bilingual;
  optFontSize.value = String(currentSettings.style.fontSize);
  optBgOpacity.value = String(Math.round(currentSettings.style.bgOpacity * 100));
  optTextColor.value = currentSettings.style.textColor;
  optOrigColor.value = currentSettings.style.originalColor;
  optBottomOffset.value = String(currentSettings.style.bottomOffsetPx);
  optAutoHide.value = String(currentSettings.style.autoHideSeconds);

  optSourceLang.value = currentSettings.sourceLanguage;
  optVad.value = String(currentSettings.audio.vadThreshold);
  optSilence.value = String(currentSettings.audio.silenceDurationMs);
  optMaxChunk.value = String(currentSettings.audio.maxChunkDurationMs);
  optNativeTracks.checked = currentSettings.audio.preferNativeTracks;

  valVad.textContent = currentSettings.audio.vadThreshold.toFixed(3);
  valSilence.textContent = `${currentSettings.audio.silenceDurationMs}ms`;
  valMaxChunk.textContent = `${(currentSettings.audio.maxChunkDurationMs / 1000).toFixed(1)}s`;

  renderPreview();
}

async function persistSettings(partial: Parameters<typeof saveSettings>[0]): Promise<void> {
  currentSettings = await saveSettings(partial);
  renderPreview();
  showSavedToast();
}

function setSavedFeedback(
  provider: Exclude<EngineProvider, 'local'>,
  hasValue: boolean,
): void {
  const feedback = document.getElementById(`${provider}-feedback`) as HTMLDivElement | null;
  if (!feedback) return;
  if (hasValue) {
    feedback.className = 'key-feedback ok';
    feedback.textContent = 'Chave salva neste dispositivo.';
  } else {
    feedback.className = 'key-feedback';
    feedback.textContent = 'Chave removida.';
  }
}

function getKeyInputForProvider(provider: Exclude<EngineProvider, 'local'>): HTMLInputElement {
  if (provider === 'deepgram') return deepgramKeyInput;
  if (provider === 'groq') return groqKeyInput;
  if (provider === 'gemini') return geminiKeyInput;
  return openaiKeyInput;
}

async function saveProviderKey(
  provider: Exclude<EngineProvider, 'local'>,
  rawValue: string,
  showFeedback = true,
): Promise<void> {
  const trimmed = rawValue.trim();
  if (provider === 'deepgram') await saveApiKeys({ deepgramApiKey: trimmed });
  if (provider === 'groq') await saveApiKeys({ groqApiKey: trimmed });
  if (provider === 'gemini') await saveApiKeys({ geminiApiKey: trimmed });
  if (provider === 'openai') await saveApiKeys({ openaiApiKey: trimmed });
  showSavedToast();
  if (showFeedback) setSavedFeedback(provider, Boolean(trimmed));
}

async function init(): Promise<void> {
  populateLanguages();
  currentSettings = await getSettings();
  const keys = await getApiKeys();
  deepgramKeyInput.value = keys.deepgramApiKey;
  groqKeyInput.value = keys.groqApiKey;
  geminiKeyInput.value = keys.geminiApiKey;
  openaiKeyInput.value = keys.openaiApiKey;
  if (keys.deepgramApiKey) setSavedFeedback('deepgram', true);
  if (keys.groqApiKey) setSavedFeedback('groq', true);
  if (keys.geminiApiKey) setSavedFeedback('gemini', true);
  if (keys.openaiApiKey) setSavedFeedback('openai', true);
  applySettingsToForm();

  // Bind engine radio cards
  for (const card of engineCards) {
    const radio = card.querySelector('input[type="radio"]') as HTMLInputElement;
    radio.addEventListener('change', () => {
      if (!radio.checked) return;
      const engine = radio.value as EngineProvider;
      renderEngineCards(engine);
      void persistSettings({ engine });
    });
  }

  localModelSelect.addEventListener('change', () => {
    void persistSettings({ localModel: localModelSelect.value as LocalWhisperModel });
  });
  geminiModelSelect.addEventListener('change', () => {
    void persistSettings({ geminiModel: geminiModelSelect.value });
  });
  preferWebGpuCheckbox.addEventListener('change', () => {
    void persistSettings({ preferWebGpu: preferWebGpuCheckbox.checked });
  });

  // Style bindings
  optBilingual.addEventListener('change', () => {
    void persistSettings({ style: { bilingual: optBilingual.checked } });
  });
  optFontSize.addEventListener('input', () => {
    currentSettings.style.fontSize = Number(optFontSize.value);
    renderPreview();
  });
  optFontSize.addEventListener('change', () => {
    void persistSettings({ style: { fontSize: Number(optFontSize.value) } });
  });
  optBgOpacity.addEventListener('input', () => {
    currentSettings.style.bgOpacity = Number(optBgOpacity.value) / 100;
    renderPreview();
  });
  optBgOpacity.addEventListener('change', () => {
    void persistSettings({ style: { bgOpacity: Number(optBgOpacity.value) / 100 } });
  });
  optTextColor.addEventListener('input', () => {
    currentSettings.style.textColor = optTextColor.value;
    renderPreview();
    void persistSettings({ style: { textColor: optTextColor.value } });
  });
  optOrigColor.addEventListener('input', () => {
    currentSettings.style.originalColor = optOrigColor.value;
    renderPreview();
    void persistSettings({ style: { originalColor: optOrigColor.value } });
  });
  optBottomOffset.addEventListener('input', () => {
    currentSettings.style.bottomOffsetPx = Number(optBottomOffset.value);
    renderPreview();
  });
  optBottomOffset.addEventListener('change', () => {
    void persistSettings({ style: { bottomOffsetPx: Number(optBottomOffset.value) } });
  });
  optAutoHide.addEventListener('input', () => {
    currentSettings.style.autoHideSeconds = Number(optAutoHide.value);
    renderPreview();
  });
  optAutoHide.addEventListener('change', () => {
    void persistSettings({ style: { autoHideSeconds: Number(optAutoHide.value) } });
  });

  // Audio bindings
  optSourceLang.addEventListener('change', () => {
    void persistSettings({ sourceLanguage: optSourceLang.value as SourceLanguageCode });
  });
  optVad.addEventListener('input', () => {
    valVad.textContent = Number(optVad.value).toFixed(3);
  });
  optVad.addEventListener('change', () => {
    void persistSettings({ audio: { vadThreshold: Number(optVad.value) } });
  });
  optSilence.addEventListener('input', () => {
    valSilence.textContent = `${optSilence.value}ms`;
  });
  optSilence.addEventListener('change', () => {
    void persistSettings({ audio: { silenceDurationMs: Number(optSilence.value) } });
  });
  optMaxChunk.addEventListener('input', () => {
    valMaxChunk.textContent = `${(Number(optMaxChunk.value) / 1000).toFixed(1)}s`;
  });
  optMaxChunk.addEventListener('change', () => {
    void persistSettings({ audio: { maxChunkDurationMs: Number(optMaxChunk.value) } });
  });
  optNativeTracks.addEventListener('change', () => {
    void persistSettings({ audio: { preferNativeTracks: optNativeTracks.checked } });
  });

  // API keys (stored exclusively in chrome.storage.local)
  const keyDebounceTimers: Partial<Record<Exclude<EngineProvider, 'local'>, number>> = {};
  const bindKeyInput = (
    provider: Exclude<EngineProvider, 'local'>,
    input: HTMLInputElement,
  ): void => {
    input.addEventListener('input', () => {
      const existing = keyDebounceTimers[provider];
      if (existing !== undefined) window.clearTimeout(existing);
      keyDebounceTimers[provider] = window.setTimeout(() => {
        delete keyDebounceTimers[provider];
        void saveProviderKey(provider, input.value);
      }, 200);
    });
    const flushSave = (): void => {
      const existing = keyDebounceTimers[provider];
      if (existing !== undefined) {
        window.clearTimeout(existing);
        delete keyDebounceTimers[provider];
      }
      void saveProviderKey(provider, input.value);
    };
    input.addEventListener('change', flushSave);
    input.addEventListener('blur', flushSave);
  };

  bindKeyInput('deepgram', deepgramKeyInput);
  bindKeyInput('groq', groqKeyInput);
  bindKeyInput('gemini', geminiKeyInput);
  bindKeyInput('openai', openaiKeyInput);

  // Explicit Save API key buttons
  document.querySelectorAll<HTMLButtonElement>('[data-save-provider]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const provider = btn.dataset.saveProvider as Exclude<EngineProvider, 'local'>;
      const input = getKeyInputForProvider(provider);
      const existing = keyDebounceTimers[provider];
      if (existing !== undefined) {
        window.clearTimeout(existing);
        delete keyDebounceTimers[provider];
      }
      void saveProviderKey(provider, input.value);
    });
  });

  // Toggle password visibility
  document.querySelectorAll<HTMLButtonElement>('[data-toggle-pass]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = document.getElementById(btn.dataset.togglePass!) as HTMLInputElement;
      const isHidden = target.type === 'password';
      target.type = isHidden ? 'text' : 'password';
      btn.textContent = isHidden ? 'Ocultar' : 'Mostrar';
    });
  });

  // Test API keys
  document.querySelectorAll<HTMLButtonElement>('[data-test-provider]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const provider = btn.dataset.testProvider as Exclude<EngineProvider, 'local'>;
      const input = getKeyInputForProvider(provider);
      const feedback = document.getElementById(`${provider}-feedback`) as HTMLDivElement;

      // Save key first
      await saveProviderKey(provider, input.value, false);

      btn.disabled = true;
      feedback.className = 'key-feedback';
      feedback.textContent = 'Testando conexão...';
      try {
        const res = (await chrome.runtime.sendMessage({
          type: 'TEST_API_KEY',
          provider,
          apiKey: input.value,
        } satisfies RuntimeMessage)) as KeyTestResult;
        feedback.className = `key-feedback ${res.ok ? 'ok' : 'err'}`;
        feedback.textContent = res.message;
      } catch {
        feedback.className = 'key-feedback err';
        feedback.textContent = 'Falha ao testar a chave.';
      } finally {
        btn.disabled = false;
      }
    });
  });

  // Preload local Whisper model
  preloadModelBtn.addEventListener('click', async () => {
    preloadModelBtn.disabled = true;
    localProgressWrap.classList.remove('hidden');
    localProgressBar.style.width = '0%';
    localProgressPct.textContent = '0%';
    localProgressLabel.textContent = 'Iniciando download do modelo local...';
    localStatus.textContent = '';

    const resp = (await chrome.runtime.sendMessage({
      type: 'PRELOAD_LOCAL_MODEL',
      model: currentSettings.localModel,
      preferWebGpu: currentSettings.preferWebGpu,
    } satisfies RuntimeMessage)) as { ok?: boolean; error?: string; backend?: string } | undefined;

    preloadModelBtn.disabled = false;
    if (resp?.ok) {
      localProgressBar.style.width = '100%';
      localProgressPct.textContent = '100%';
      localProgressLabel.textContent = 'Modelo pronto!';
      localStatus.textContent = `Modelo carregado e salvo em cache (${resp.backend ?? 'WASM'}).`;
    } else {
      localStatus.textContent = `Erro ao baixar modelo: ${resp?.error ?? 'falha desconhecida'}`;
    }
  });

  // Download Chrome built-in Translator packs for all 6 languages (inside user click gesture)
  warmupChromeBtn.addEventListener('click', async () => {
    warmupChromeBtn.disabled = true;
    const summary: string[] = [];
    for (const lang of SUPPORTED_LANGUAGES) {
      translatorStatus.textContent = `Verificando/baixando tradução nativa: ${lang.labelPtBr} → PT-BR...`;
      const result = await chromeTranslatorWarmup.warmupChromeTranslator(lang.code, (pct) => {
        translatorStatus.textContent = `Baixando pacote nativo ${lang.labelPtBr} → PT-BR: ${pct}%`;
      });
      summary.push(`${lang.shortBadge}: ${result === 'ready' ? 'OK' : result === 'unavailable' ? 'indisponível' : 'erro'}`);
    }
    translatorStatus.textContent = `Tradução nativa do Chrome: ${summary.join(' · ')}. (Se indisponível, o fallback HTTPS entra automaticamente.)`;
    warmupChromeBtn.disabled = false;
  });

  resetDefaultsBtn.addEventListener('click', async () => {
    currentSettings = await resetSettings();
    applySettingsToForm();
    showSavedToast();
  });

  chrome.runtime.onMessage.addListener((message: RuntimeMessage) => {
    if (message.type !== 'STATE_BROADCAST') return;
    if (message.state.phase === 'loading-model') {
      const pct = Math.max(0, Math.min(100, message.state.modelProgress ?? 0));
      localProgressWrap.classList.remove('hidden');
      localProgressLabel.textContent = message.state.statusMessage;
      localProgressPct.textContent = `${pct}%`;
      localProgressBar.style.width = `${pct}%`;
    }
  });
}

void init();
