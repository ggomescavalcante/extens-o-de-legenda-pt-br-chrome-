import { SUPPORTED_LANGUAGES, type SourceLanguageCode } from '../shared/languages';
import { exportToSrt, exportToTxt } from '../shared/srt-exporter';
import { getApiKeys } from '../shared/storage';
import { PtBrTranslator } from '../shared/translator';
import type {
  ApiKeys,
  EngineProvider,
  ExtensionSettings,
  RuntimeMessage,
  SessionStatus,
  StateResponse,
  SubtitleEntry,
} from '../shared/types';

const statusBadge = document.getElementById('status-badge') as HTMLSpanElement;
const openOptionsBtn = document.getElementById('open-options') as HTMLButtonElement;
const tabCard = document.getElementById('tab-card') as HTMLElement;
const tabHost = document.getElementById('tab-host') as HTMLDivElement;
const tabHint = document.getElementById('tab-hint') as HTMLDivElement;
const toggleCaptureBtn = document.getElementById('toggle-capture-btn') as HTMLButtonElement;
const ctaLabel = document.getElementById('cta-label') as HTMLSpanElement;
const progressWrap = document.getElementById('progress-wrap') as HTMLDivElement;
const progressLabel = document.getElementById('progress-label') as HTMLSpanElement;
const progressPct = document.getElementById('progress-pct') as HTMLSpanElement;
const progressBar = document.getElementById('progress-bar') as HTMLDivElement;
const statusLine = document.getElementById('status-line') as HTMLDivElement;
const errorBox = document.getElementById('error-box') as HTMLDivElement;
const langGrid = document.getElementById('lang-grid') as HTMLDivElement;
const bilingualToggle = document.getElementById('bilingual-toggle') as HTMLInputElement;
const engineSelect = document.getElementById('engine-select') as HTMLSelectElement;
const keyWarning = document.getElementById('key-warning') as HTMLDivElement;
const keyWarningLink = document.getElementById('key-warning-link') as HTMLButtonElement;
const transcriptCount = document.getElementById('transcript-count') as HTMLSpanElement;
const transcriptList = document.getElementById('transcript-list') as HTMLDivElement;
const downloadSrtBtn = document.getElementById('download-srt') as HTMLButtonElement;
const downloadTxtBtn = document.getElementById('download-txt') as HTMLButtonElement;
const clearHistoryBtn = document.getElementById('clear-history') as HTMLButtonElement;

const warmupTranslator = new PtBrTranslator();

let currentTabId: number | null = null;
let currentTabRestricted = false;
let currentState: SessionStatus | null = null;
let currentSettings: ExtensionSettings | null = null;
let currentKeys: ApiKeys = {
  deepgramApiKey: '',
  groqApiKey: '',
  geminiApiKey: '',
  openaiApiKey: '',
};
let currentHistory: SubtitleEntry[] = [];

function isRestrictedUrl(url: string | undefined): boolean {
  if (!url) return true;
  const lower = url.toLowerCase();
  return (
    lower.startsWith('chrome://') ||
    lower.startsWith('chrome-extension://') ||
    lower.startsWith('edge://') ||
    lower.startsWith('about:') ||
    lower.startsWith('view-source:') ||
    lower.startsWith('https://chrome.google.com/webstore') ||
    lower.startsWith('https://chromewebstore.google.com')
  );
}

function renderTabBanner(url: string | undefined): void {
  currentTabRestricted = isRestrictedUrl(url);
  tabCard.classList.toggle('restricted', currentTabRestricted);

  if (currentTabRestricted) {
    tabHost.textContent = 'Página interna do navegador';
    tabHint.textContent = 'Abra um site com vídeo para ativar as legendas';
    toggleCaptureBtn.disabled = true;
    return;
  }

  toggleCaptureBtn.disabled = false;
  try {
    const parsed = new URL(url!);
    const host = parsed.protocol === 'file:' ? 'Arquivo local' : parsed.hostname.replace(/^www\./, '');
    tabHost.textContent = host;
    if (host.includes('youtube.com')) {
      tabHint.textContent = 'Funciona no YouTube e principalmente em sites externos';
    } else {
      tabHint.textContent = 'Captura de áudio ativa — funciona mesmo sem legendas no site';
    }
  } catch {
    tabHost.textContent = 'Aba atual';
    tabHint.textContent = 'Pronta para legendar áudio em PT-BR';
  }
}

function renderLanguageGrid(): void {
  langGrid.innerHTML = '';
  const selected = currentSettings?.sourceLanguage ?? 'en-US';

  for (const lang of SUPPORTED_LANGUAGES) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `lang-btn${lang.code === selected ? ' selected' : ''}`;
    btn.dataset.code = lang.code;

    const flag = document.createElement('span');
    flag.className = 'lang-flag';
    flag.textContent = lang.flag;

    const meta = document.createElement('div');
    meta.className = 'lang-meta';

    const name = document.createElement('span');
    name.className = 'lang-name';
    name.textContent = lang.labelPtBr;

    const sub = document.createElement('span');
    sub.className = 'lang-sub';
    sub.textContent = lang.isDefault ? `${lang.shortBadge} · Padrão` : lang.nativeLabel;

    meta.append(name, sub);
    btn.append(flag, meta);

    btn.addEventListener('click', () => {
      void updateSettings({ sourceLanguage: lang.code as SourceLanguageCode });
    });
    langGrid.appendChild(btn);
  }
}

function hasKeyForEngine(engine: EngineProvider): boolean {
  if (engine === 'local') return true;
  if (engine === 'deepgram') return Boolean(currentKeys.deepgramApiKey);
  if (engine === 'groq') return Boolean(currentKeys.groqApiKey);
  if (engine === 'gemini') return Boolean(currentKeys.geminiApiKey);
  return Boolean(currentKeys.openaiApiKey);
}

function renderControls(): void {
  if (!currentSettings) return;
  bilingualToggle.checked = currentSettings.style.bilingual;
  engineSelect.value = currentSettings.engine;
  keyWarning.classList.toggle('hidden', hasKeyForEngine(currentSettings.engine));
}

function renderState(): void {
  const active = Boolean(currentState?.active);
  const phase = currentState?.phase ?? 'idle';

  toggleCaptureBtn.classList.toggle('stop', active);
  ctaLabel.textContent = active ? 'Parar Legendas' : 'Iniciar Legendas PT-BR';

  statusBadge.className = 'badge';
  if (phase === 'loading-model') {
    statusBadge.classList.add('badge-loading');
    statusBadge.textContent = 'Baixando IA';
  } else if (phase === 'error') {
    statusBadge.classList.add('badge-error');
    statusBadge.textContent = 'Erro';
  } else if (active) {
    statusBadge.classList.add('badge-active');
    statusBadge.textContent = phase === 'transcribing' ? 'Traduzindo' : 'Ao vivo';
  } else {
    statusBadge.classList.add('badge-idle');
    statusBadge.textContent = 'Pronto';
  }

  if (phase === 'loading-model') {
    const pct = Math.max(0, Math.min(100, currentState?.modelProgress ?? 0));
    progressWrap.classList.remove('hidden');
    progressLabel.textContent = currentState?.statusMessage || 'Baixando modelo de voz local...';
    progressPct.textContent = `${pct}%`;
    progressBar.style.width = `${pct}%`;
  } else {
    progressWrap.classList.add('hidden');
  }

  statusLine.textContent = currentState?.statusMessage ?? '';
  if (currentState?.lastError) {
    errorBox.textContent = currentState.lastError;
    errorBox.classList.remove('hidden');
  } else {
    errorBox.classList.add('hidden');
  }
}

function renderHistory(): void {
  transcriptCount.textContent = String(currentHistory.length);
  const hasItems = currentHistory.length > 0;
  downloadSrtBtn.disabled = !hasItems;
  downloadTxtBtn.disabled = !hasItems;
  clearHistoryBtn.disabled = !hasItems;

  transcriptList.innerHTML = '';
  if (!hasItems) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = 'As falas legendadas nesta aba aparecerão aqui.';
    transcriptList.appendChild(empty);
    return;
  }

  const recent = currentHistory.slice(-15).reverse();
  for (const item of recent) {
    const row = document.createElement('div');
    row.className = 'transcript-item';

    const pt = document.createElement('div');
    pt.className = 'transcript-pt';
    pt.textContent = item.ptBr;
    row.appendChild(pt);

    if (item.original.trim()) {
      const orig = document.createElement('div');
      orig.className = 'transcript-orig';
      orig.textContent = item.original;
      row.appendChild(orig);
    }

    transcriptList.appendChild(row);
  }
}

function triggerDownload(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function updateSettings(partial: Partial<ExtensionSettings> | { style?: Partial<ExtensionSettings['style']> }): Promise<void> {
  const resp = (await chrome.runtime.sendMessage({
    type: 'UPDATE_SETTINGS',
    partial,
  } satisfies RuntimeMessage)) as { ok?: boolean; settings?: ExtensionSettings } | undefined;

  if (resp?.settings) {
    currentSettings = resp.settings;
    renderLanguageGrid();
    renderControls();
  }
}

async function init(): Promise<void> {
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  currentTabId = activeTab?.id ?? null;
  renderTabBanner(activeTab?.url);

  currentKeys = await getApiKeys();
  const stateResp = (await chrome.runtime.sendMessage({
    type: 'GET_STATE',
  } satisfies RuntimeMessage)) as StateResponse | undefined;

  if (stateResp) {
    currentState = stateResp.state;
    currentSettings = stateResp.settings;
    currentHistory = stateResp.history;
  }

  renderLanguageGrid();
  renderControls();
  renderState();
  renderHistory();
}

toggleCaptureBtn.addEventListener('click', async () => {
  errorBox.classList.add('hidden');
  if (currentState?.active) {
    toggleCaptureBtn.disabled = true;
    await chrome.runtime.sendMessage({ type: 'STOP_CAPTURE' } satisfies RuntimeMessage);
    toggleCaptureBtn.disabled = currentTabRestricted;
    return;
  }

  // Opportunistically warm up Chrome's built-in Translator API inside user gesture (non-blocking)
  if (currentSettings?.sourceLanguage) {
    void warmupTranslator.warmupChromeTranslator(currentSettings.sourceLanguage);
  }

  toggleCaptureBtn.disabled = true;
  const resp = (await chrome.runtime.sendMessage({
    type: 'START_CAPTURE',
    tabId: currentTabId ?? undefined,
  } satisfies RuntimeMessage)) as { ok?: boolean; error?: string } | undefined;
  toggleCaptureBtn.disabled = currentTabRestricted;

  if (!resp?.ok && resp?.error) {
    errorBox.textContent = resp.error;
    errorBox.classList.remove('hidden');
  }
});

bilingualToggle.addEventListener('change', () => {
  void updateSettings({ style: { bilingual: bilingualToggle.checked } });
});

engineSelect.addEventListener('change', () => {
  void updateSettings({ engine: engineSelect.value as EngineProvider });
});

openOptionsBtn.addEventListener('click', () => {
  void chrome.runtime.openOptionsPage();
});

keyWarningLink.addEventListener('click', () => {
  void chrome.runtime.openOptionsPage();
});

downloadSrtBtn.addEventListener('click', () => {
  const srt = exportToSrt(currentHistory, currentSettings?.style.bilingual ?? true);
  if (srt) triggerDownload('legenda-pt-br.srt', srt, 'application/x-subrip;charset=utf-8');
});

downloadTxtBtn.addEventListener('click', () => {
  const txt = exportToTxt(currentHistory, currentSettings?.style.bilingual ?? true);
  if (txt) triggerDownload('legenda-pt-br.txt', txt, 'text/plain;charset=utf-8');
});

clearHistoryBtn.addEventListener('click', async () => {
  await chrome.runtime.sendMessage({
    type: 'CLEAR_TRANSCRIPT',
    tabId: currentTabId ?? undefined,
  } satisfies RuntimeMessage);
  currentHistory = [];
  renderHistory();
});

chrome.runtime.onMessage.addListener((message: RuntimeMessage) => {
  if (message.type !== 'STATE_BROADCAST') return;
  currentState = message.state;
  if (message.lastEntry) {
    currentHistory.push(message.lastEntry);
    renderHistory();
  }
  renderState();
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === 'local' && 'legenda_ptbr_api_keys' in changes) {
    void getApiKeys().then((keys) => {
      currentKeys = keys;
      renderControls();
    });
  }
});

void init();
