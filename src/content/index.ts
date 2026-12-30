import { getLanguageByCode, type SourceLanguageCode } from '../shared/languages';
import { DEFAULT_SETTINGS, getSettings } from '../shared/storage';
import type {
  RuntimeMessage,
  SessionPhase,
  SubtitleEntry,
  SubtitleStyleSettings,
} from '../shared/types';

declare global {
  interface Window {
    __LEGENDA_PTBR_INITIALIZED__?: boolean;
  }
}

(() => {
  if (window.__LEGENDA_PTBR_INITIALIZED__) return;
  window.__LEGENDA_PTBR_INITIALIZED__ = true;

  const isTopFrame = window === window.top;
  const HOST_ID = 'legenda-ptbr-overlay-host';

  let styleSettings: SubtitleStyleSettings = { ...DEFAULT_SETTINGS.style };
  let sourceLanguage: SourceLanguageCode = DEFAULT_SETTINGS.sourceLanguage;
  let preferNativeTracks = DEFAULT_SETTINGS.audio.preferNativeTracks;

  let sessionActive = false;
  let sessionPhase: SessionPhase = 'idle';
  let statusMessage = '';
  let modelProgress: number | null = null;
  let lastError: string | null = null;
  let lastEntry: SubtitleEntry | null = null;
  let previousEntry: SubtitleEntry | null = null;

  let hideTimer: number | null = null;
  let isHovering = false;
  let isDragging = false;
  let dragStartY = 0;
  let dragStartBottom = styleSettings.bottomOffsetPx;

  let hostEl: HTMLDivElement | null = null;
  let rootWrap: HTMLDivElement | null = null;
  let controlsBar: HTMLDivElement | null = null;
  let statusPill: HTMLDivElement | null = null;
  let captionBox: HTMLDivElement | null = null;
  let prevPtBrEl: HTMLDivElement | null = null;
  let originalRow: HTMLDivElement | null = null;
  let langBadge: HTMLSpanElement | null = null;
  let originalTextEl: HTMLSpanElement | null = null;
  let ptBrTextEl: HTMLDivElement | null = null;
  let bilingualBtn: HTMLButtonElement | null = null;

  const attachedVideos = new WeakSet<HTMLVideoElement>();
  const attachedTracks = new WeakSet<TextTrack>();
  let mutationObserver: MutationObserver | null = null;
  let lastNativeCueText = '';

  function getFullscreenElement(): Element | null {
    const doc = document as Document & { webkitFullscreenElement?: Element | null };
    return doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
  }

  function shouldRenderInThisFrame(): boolean {
    const fsEl = getFullscreenElement();
    if (fsEl) {
      // If top frame fullscreened an iframe, let the content script inside that iframe render instead
      if (isTopFrame && fsEl.tagName.toLowerCase() === 'iframe') {
        return false;
      }
      return true;
    }
    return isTopFrame;
  }

  function ensureOverlay(): void {
    if (hostEl && document.contains(hostEl)) return;

    const existing = document.getElementById(HOST_ID) as HTMLDivElement | null;
    if (existing) existing.remove();

    const host = document.createElement('div');
    host.id = HOST_ID;
    host.style.cssText =
      'all: initial; position: fixed; inset: 0; pointer-events: none; z-index: 2147483647;';

    const shadow = host.attachShadow({ mode: 'open' });

    const css = document.createElement('style');
    css.textContent = `
      :host {
        all: initial;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, Arial, sans-serif;
      }
      .wrap {
        position: fixed;
        left: 50%;
        bottom: 56px;
        transform: translateX(-50%);
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 6px;
        max-width: min(82vw, 980px);
        width: max-content;
        pointer-events: auto;
        z-index: 2147483647;
        transition: opacity 90ms ease, transform 90ms ease;
        opacity: 1;
      }
      .wrap.hidden {
        opacity: 0;
        pointer-events: none;
        transform: translateX(-50%) translateY(6px);
      }
      .controls {
        display: flex;
        align-items: center;
        gap: 4px;
        padding: 4px 8px;
        border-radius: 999px;
        background: rgba(15, 23, 42, 0.88);
        border: 1px solid rgba(52, 211, 153, 0.4);
        box-shadow: 0 6px 20px rgba(0, 0, 0, 0.45);
        backdrop-filter: blur(8px);
        opacity: 0;
        transform: translateY(4px);
        transition: opacity 160ms ease, transform 160ms ease;
        pointer-events: none;
      }
      .wrap:hover .controls,
      .wrap.dragging .controls {
        opacity: 1;
        transform: translateY(0);
        pointer-events: auto;
      }
      .ctrl-btn {
        appearance: none;
        border: 0;
        background: transparent;
        color: #e2e8f0;
        font-size: 11px;
        font-weight: 600;
        line-height: 1;
        padding: 5px 8px;
        border-radius: 999px;
        cursor: pointer;
        white-space: nowrap;
        transition: background 120ms ease, color 120ms ease;
      }
      .ctrl-btn:hover {
        background: rgba(255, 255, 255, 0.14);
        color: #ffffff;
      }
      .ctrl-btn.active {
        background: rgba(16, 185, 129, 0.28);
        color: #6ee7b7;
      }
      .ctrl-btn.danger:hover {
        background: rgba(239, 68, 68, 0.28);
        color: #fecaca;
      }
      .ctrl-btn.drag {
        cursor: ns-resize;
        color: #94a3b8;
        letter-spacing: 1px;
      }
      .status-pill {
        display: none;
        align-items: center;
        gap: 8px;
        padding: 6px 12px;
        border-radius: 999px;
        background: rgba(15, 23, 42, 0.86);
        border: 1px solid rgba(52, 211, 153, 0.42);
        color: #e2e8f0;
        font-size: 12.5px;
        font-weight: 500;
        box-shadow: 0 6px 20px rgba(0, 0, 0, 0.4);
        backdrop-filter: blur(8px);
      }
      .status-pill.visible {
        display: inline-flex;
      }
      .status-pill.error {
        border-color: rgba(248, 113, 113, 0.65);
        color: #fecaca;
      }
      .dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: #34d399;
        box-shadow: 0 0 8px rgba(52, 211, 153, 0.9);
        flex-shrink: 0;
        animation: pulse 1.4s ease-in-out infinite;
      }
      .status-pill.error .dot {
        background: #f87171;
        box-shadow: 0 0 8px rgba(248, 113, 113, 0.9);
        animation: none;
      }
      @keyframes pulse {
        0%, 100% { opacity: 0.45; transform: scale(0.92); }
        50% { opacity: 1; transform: scale(1.1); }
      }
      .caption-box {
        display: none;
        flex-direction: column;
        align-items: center;
        text-align: center;
        gap: 4px;
        padding: 9px 16px;
        border-radius: 10px;
        background: rgba(0, 0, 0, 0.78);
        box-shadow: 0 8px 28px rgba(0, 0, 0, 0.52);
        text-wrap: balance;
        word-break: break-word;
        line-height: 1.32;
        user-select: text;
        cursor: default;
      }
      .caption-box.visible {
        display: flex;
      }
      .prev-ptbr {
        display: none;
        font-size: 0.84em;
        font-weight: 500;
        opacity: 0.76;
        line-height: 1.26;
        text-shadow: 0 1px 4px rgba(0, 0, 0, 0.95);
      }
      .prev-ptbr.visible {
        display: block;
      }
      .original-row {
        display: none;
        align-items: center;
        justify-content: center;
        flex-wrap: wrap;
        gap: 6px;
        font-size: 0.76em;
        font-weight: 500;
        opacity: 0.94;
        text-shadow: 0 1px 3px rgba(0, 0, 0, 0.95);
      }
      .original-row.visible {
        display: inline-flex;
      }
      .lang-badge {
        display: inline-block;
        padding: 1px 6px;
        border-radius: 5px;
        background: rgba(16, 185, 129, 0.25);
        border: 1px solid rgba(52, 211, 153, 0.5);
        color: #6ee7b7;
        font-size: 0.72em;
        font-weight: 700;
        letter-spacing: 0.04em;
        line-height: 1.4;
      }
      .ptbr-text {
        font-weight: 700;
        letter-spacing: -0.01em;
        text-shadow: 0 2px 5px rgba(0, 0, 0, 0.98), 0 0 2px rgba(0, 0, 0, 0.9);
      }
    `;

    const wrap = document.createElement('div');
    wrap.className = 'wrap hidden';

    const controls = document.createElement('div');
    controls.className = 'controls';

    const dragHandle = document.createElement('button');
    dragHandle.className = 'ctrl-btn drag';
    dragHandle.title = 'Arrastar para reposicionar verticalmente';
    dragHandle.textContent = '⋮⋮';
    dragHandle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      isDragging = true;
      dragStartY = e.clientY;
      dragStartBottom = styleSettings.bottomOffsetPx;
      wrap.classList.add('dragging');
      dragHandle.setPointerCapture(e.pointerId);
    });
    dragHandle.addEventListener('pointermove', (e) => {
      if (!isDragging) return;
      const deltaY = dragStartY - e.clientY;
      const next = Math.max(12, Math.min(Math.max(300, window.innerHeight - 100), Math.round(dragStartBottom + deltaY)));
      styleSettings.bottomOffsetPx = next;
      applyStyle();
    });
    dragHandle.addEventListener('pointerup', (e) => {
      if (!isDragging) return;
      isDragging = false;
      wrap.classList.remove('dragging');
      try {
        dragHandle.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore
      }
      void persistStylePartial({ bottomOffsetPx: styleSettings.bottomOffsetPx });
    });

    const toggleBilingual = document.createElement('button');
    toggleBilingual.className = 'ctrl-btn';
    toggleBilingual.title = 'Alternar idioma original + PT-BR';
    toggleBilingual.addEventListener('click', () => {
      styleSettings.bilingual = !styleSettings.bilingual;
      applyStyle();
      render();
      void persistStylePartial({ bilingual: styleSettings.bilingual });
    });

    const smallerBtn = document.createElement('button');
    smallerBtn.className = 'ctrl-btn';
    smallerBtn.title = 'Diminuir fonte';
    smallerBtn.textContent = 'A-';
    smallerBtn.addEventListener('click', () => {
      styleSettings.fontSize = Math.max(14, styleSettings.fontSize - 2);
      applyStyle();
      void persistStylePartial({ fontSize: styleSettings.fontSize });
    });

    const largerBtn = document.createElement('button');
    largerBtn.className = 'ctrl-btn';
    largerBtn.title = 'Aumentar fonte';
    largerBtn.textContent = 'A+';
    largerBtn.addEventListener('click', () => {
      styleSettings.fontSize = Math.min(42, styleSettings.fontSize + 2);
      applyStyle();
      void persistStylePartial({ fontSize: styleSettings.fontSize });
    });

    const stopBtn = document.createElement('button');
    stopBtn.className = 'ctrl-btn danger';
    stopBtn.title = 'Parar legendas';
    stopBtn.textContent = 'Parar';
    stopBtn.addEventListener('click', () => {
      chrome.runtime.sendMessage({ type: 'STOP_CAPTURE' } satisfies RuntimeMessage).catch(() => undefined);
    });

    controls.append(dragHandle, toggleBilingual, smallerBtn, largerBtn, stopBtn);

    const status = document.createElement('div');
    status.className = 'status-pill';
    const dot = document.createElement('span');
    dot.className = 'dot';
    const statusLabel = document.createElement('span');
    statusLabel.className = 'status-label';
    status.append(dot, statusLabel);

    const box = document.createElement('div');
    box.className = 'caption-box';

    const prevPtbr = document.createElement('div');
    prevPtbr.className = 'prev-ptbr';

    const origRow = document.createElement('div');
    origRow.className = 'original-row';
    const badge = document.createElement('span');
    badge.className = 'lang-badge';
    const origText = document.createElement('span');
    origRow.append(badge, origText);

    const ptbr = document.createElement('div');
    ptbr.className = 'ptbr-text';

    box.append(prevPtbr, origRow, ptbr);
    wrap.append(controls, status, box);

    wrap.addEventListener('mouseenter', () => {
      isHovering = true;
      clearHideTimer();
    });
    wrap.addEventListener('mouseleave', () => {
      isHovering = false;
      scheduleAutoHide();
    });

    shadow.append(css, wrap);

    const mountTarget = getMountTarget();
    mountTarget.appendChild(host);

    hostEl = host;
    rootWrap = wrap;
    controlsBar = controls;
    statusPill = status;
    captionBox = box;
    prevPtBrEl = prevPtbr;
    originalRow = origRow;
    langBadge = badge;
    originalTextEl = origText;
    ptBrTextEl = ptbr;
    bilingualBtn = toggleBilingual;

    applyStyle();
  }

  function getMountTarget(): Element {
    const fsEl = getFullscreenElement();
    if (fsEl && fsEl.tagName.toLowerCase() !== 'iframe') {
      return fsEl;
    }
    return document.documentElement || document.body;
  }

  function syncMountTarget(): void {
    if (!hostEl) {
      ensureOverlay();
      return;
    }
    const desired = getMountTarget();
    if (hostEl.parentElement !== desired) {
      desired.appendChild(hostEl);
    }
  }

  function applyStyle(): void {
    if (!rootWrap || !captionBox || !prevPtBrEl || !ptBrTextEl || !originalRow || !bilingualBtn) return;
    rootWrap.style.bottom = `${styleSettings.bottomOffsetPx}px`;
    captionBox.style.fontSize = `${styleSettings.fontSize}px`;
    captionBox.style.background = `rgba(0, 0, 0, ${styleSettings.bgOpacity.toFixed(2)})`;
    prevPtBrEl.style.color = styleSettings.textColor;
    ptBrTextEl.style.color = styleSettings.textColor;
    originalRow.style.color = styleSettings.originalColor;

    bilingualBtn.textContent = styleSettings.bilingual ? 'Bilíngue: ON' : 'Só PT-BR';
    bilingualBtn.classList.toggle('active', styleSettings.bilingual);
  }

  function clearHideTimer(): void {
    if (hideTimer !== null) {
      window.clearTimeout(hideTimer);
      hideTimer = null;
    }
  }

  function scheduleAutoHide(): void {
    clearHideTimer();
    if (!lastEntry || styleSettings.autoHideSeconds <= 0 || isHovering || isDragging) {
      return;
    }
    hideTimer = window.setTimeout(() => {
      if (!isHovering && !isDragging) {
        lastEntry = null;
        previousEntry = null;
        render();
      }
    }, styleSettings.autoHideSeconds * 1000);
  }

  function render(): void {
    if (!shouldRenderInThisFrame()) {
      if (rootWrap) rootWrap.classList.add('hidden');
      return;
    }

    ensureOverlay();
    syncMountTarget();

    if (!rootWrap || !statusPill || !captionBox || !prevPtBrEl || !originalRow || !langBadge || !originalTextEl || !ptBrTextEl || !controlsBar) {
      return;
    }

    const showError = sessionPhase === 'error' && Boolean(lastError);
    const showStatus =
      showError ||
      (sessionActive &&
        (sessionPhase === 'loading-model' ||
          (!lastEntry && (sessionPhase === 'listening' || sessionPhase === 'transcribing'))));

    const showCaption = Boolean(lastEntry && lastEntry.ptBr.trim());

    if (!showStatus && !showCaption) {
      rootWrap.classList.add('hidden');
      statusPill.classList.remove('visible', 'error');
      captionBox.classList.remove('visible');
      return;
    }

    rootWrap.classList.remove('hidden');

    if (showStatus) {
      const label = statusPill.querySelector('.status-label');
      if (label) {
        if (showError) {
          label.textContent = lastError || 'Erro nas legendas';
        } else if (sessionPhase === 'loading-model' && typeof modelProgress === 'number') {
          label.textContent = statusMessage || `Baixando modelo de voz... ${modelProgress}%`;
        } else {
          label.textContent = statusMessage || 'Ouvindo áudio da aba...';
        }
      }
      statusPill.classList.toggle('error', showError);
      statusPill.classList.add('visible');
    } else {
      statusPill.classList.remove('visible', 'error');
    }

    if (showCaption && lastEntry) {
      const showPrev = Boolean(
        previousEntry &&
          previousEntry.ptBr.trim() &&
          Date.now() - previousEntry.timestampMs <= 12000 &&
          previousEntry.ptBr.trim() !== lastEntry.ptBr.trim(),
      );
      if (showPrev && previousEntry) {
        prevPtBrEl.textContent = previousEntry.ptBr;
        prevPtBrEl.classList.add('visible');
      } else {
        prevPtBrEl.textContent = '';
        prevPtBrEl.classList.remove('visible');
      }

      ptBrTextEl.textContent = lastEntry.ptBr;
      const showOrig = styleSettings.bilingual && Boolean(lastEntry.original.trim());
      if (showOrig) {
        const lang = getLanguageByCode(lastEntry.sourceLanguage);
        langBadge.textContent = lang.shortBadge;
        originalTextEl.textContent = lastEntry.original;
        originalRow.classList.add('visible');
      } else {
        originalRow.classList.remove('visible');
      }
      captionBox.classList.add('visible');
    } else {
      prevPtBrEl.textContent = '';
      prevPtBrEl.classList.remove('visible');
      captionBox.classList.remove('visible');
    }

    controlsBar.style.display = sessionActive || showCaption ? 'flex' : 'none';
  }

  async function persistStylePartial(partial: Partial<SubtitleStyleSettings>): Promise<void> {
    try {
      await chrome.runtime.sendMessage({
        type: 'UPDATE_SETTINGS',
        partial: { style: partial },
      } satisfies RuntimeMessage);
    } catch {
      // Ignore if extension context reloaded
    }
  }

  function handleNativeTrackCue(track: TextTrack): void {
    if (!preferNativeTracks) return;
    if (!track.activeCues || track.activeCues.length === 0) return;
    const cue = track.activeCues[0] as VTTCue | undefined;
    const raw = (cue?.text ?? '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    if (!raw || raw === lastNativeCueText) return;
    lastNativeCueText = raw;

    chrome.runtime
      .sendMessage({
        type: 'TRANSLATE_NATIVE_CUE',
        text: raw,
        sourceLanguage,
      } satisfies RuntimeMessage)
      .then((resp: { ok?: boolean; entry?: SubtitleEntry } | undefined) => {
        if (resp?.ok && resp.entry && preferNativeTracks) {
          if (resp.entry.id !== lastEntry?.id && lastEntry?.ptBr.trim()) {
            previousEntry = lastEntry;
          }
          lastEntry = resp.entry;
          render();
          scheduleAutoHide();
        }
      })
      .catch(() => undefined);
  }

  function attachTrackListeners(video: HTMLVideoElement): void {
    if (!preferNativeTracks) return;
    const tracks = video.textTracks;
    if (!tracks) return;

    const targetIso = getLanguageByCode(sourceLanguage).iso6391.toLowerCase();
    for (let i = 0; i < tracks.length; i++) {
      const track = tracks[i];
      if (track.kind !== 'subtitles' && track.kind !== 'captions') continue;
      if (attachedTracks.has(track)) continue;

      const tLang = (track.language || '').toLowerCase();
      if (track.mode === 'showing' || (tLang && tLang.startsWith(targetIso))) {
        attachedTracks.add(track);
        track.addEventListener('cuechange', () => handleNativeTrackCue(track));
      }
    }
  }

  function scanVideos(): void {
    if (!preferNativeTracks) return;
    const videos = document.querySelectorAll('video');
    for (const video of videos) {
      if (!attachedVideos.has(video)) {
        attachedVideos.add(video);
        video.addEventListener('loadedmetadata', () => attachTrackListeners(video));
        video.addEventListener('play', () => attachTrackListeners(video));
      }
      attachTrackListeners(video);
    }
  }

  function updateVideoObserver(): void {
    if (preferNativeTracks) {
      scanVideos();
      if (!mutationObserver && document.documentElement) {
        mutationObserver = new MutationObserver(() => scanVideos());
        mutationObserver.observe(document.documentElement, { childList: true, subtree: true });
      }
    } else if (mutationObserver) {
      mutationObserver.disconnect();
      mutationObserver = null;
    }
  }

  chrome.runtime.onMessage.addListener((message: RuntimeMessage, _sender, sendResponse) => {
    if (message.type === 'PING') {
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === 'OVERLAY_SET_SUBTITLE') {
      if (message.entry.id !== lastEntry?.id && lastEntry?.ptBr.trim()) {
        previousEntry = lastEntry;
      }
      lastEntry = message.entry;
      sessionActive = true;
      render();
      if (message.entry.isPartial) {
        clearHideTimer();
      } else {
        scheduleAutoHide();
      }
      return false;
    }

    if (message.type === 'OVERLAY_SET_STATUS') {
      sessionActive = message.active;
      sessionPhase = message.phase;
      modelProgress = message.modelProgress;
      statusMessage = message.statusMessage;
      lastError = message.lastError;
      if (!sessionActive && message.phase === 'idle') {
        lastEntry = null;
        previousEntry = null;
        clearHideTimer();
      }
      render();
      return false;
    }

    if (message.type === 'OVERLAY_SET_STYLE') {
      styleSettings = { ...message.style };
      preferNativeTracks = message.preferNativeTracks;
      sourceLanguage = message.sourceLanguage;
      applyStyle();
      updateVideoObserver();
      render();
      return false;
    }

    return false;
  });

  const onFullscreenChange = (): void => {
    syncMountTarget();
    render();
  };
  document.addEventListener('fullscreenchange', onFullscreenChange);
  document.addEventListener('webkitfullscreenchange', onFullscreenChange);

  // Initialize from saved settings safely
  getSettings()
    .then((settings) => {
      styleSettings = { ...settings.style };
      sourceLanguage = settings.sourceLanguage;
      preferNativeTracks = settings.audio.preferNativeTracks;
      applyStyle();
      updateVideoObserver();
    })
    .catch(() => undefined);
})();
