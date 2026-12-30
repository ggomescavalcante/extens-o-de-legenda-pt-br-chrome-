import { getLanguageByCode, type SourceLanguageCode } from './languages';

export interface DeepgramTranscriptEvent {
  text: string;
  isFinal: boolean;
}

export interface DeepgramSessionOptions {
  apiKey: string;
  sourceLanguage: SourceLanguageCode;
  onTranscript: (event: DeepgramTranscriptEvent) => void;
  onStatus?: (message: string) => void;
  onError?: (message: string, fatal: boolean) => void;
  WebSocketCtor?: typeof WebSocket;
}

interface DeepgramMessagePayload {
  type?: string;
  is_final?: boolean;
  speech_final?: boolean;
  channel?: {
    alternatives?: Array<{
      transcript?: string;
    }>;
  };
}

const MAX_RECONNECT_ATTEMPTS = 3;
const RECONNECT_DELAYS_MS = [1000, 2000, 4000];
const MAX_CONNECTING_BUFFER_BLOCKS = 10; // ~500ms at 50ms/block
const KEEPALIVE_INTERVAL_MS = 8000;
const WS_OPEN = 1;

export function float32ToInt16Pcm(samples: Float32Array): ArrayBuffer {
  const buffer = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    const pcm = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    view.setInt16(i * 2, pcm, true);
  }
  return buffer;
}

export function buildDeepgramWsUrl(sourceLanguage: SourceLanguageCode): string {
  const lang = getLanguageByCode(sourceLanguage);
  const url = new URL('wss://api.deepgram.com/v1/listen');
  url.searchParams.set('model', 'nova-3');
  url.searchParams.set('language', lang.deepgramCode);
  url.searchParams.set('encoding', 'linear16');
  url.searchParams.set('sample_rate', '16000');
  url.searchParams.set('channels', '1');
  url.searchParams.set('interim_results', 'true');
  url.searchParams.set('smart_format', 'true');
  url.searchParams.set('punctuate', 'true');
  url.searchParams.set('endpointing', '300');
  url.searchParams.set('utterance_end_ms', '1000');
  url.searchParams.set('vad_events', 'true');
  return url.toString();
}

export class DeepgramLiveSession {
  private readonly apiKey: string;
  private readonly sourceLanguage: SourceLanguageCode;
  private readonly onTranscript: (event: DeepgramTranscriptEvent) => void;
  private readonly onStatus?: (message: string) => void;
  private readonly onError?: (message: string, fatal: boolean) => void;
  private readonly WebSocketCtor: typeof WebSocket;

  private ws: WebSocket | null = null;
  private closedByUser = false;
  private hasOpenedOnce = false;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private keepAliveTimer: ReturnType<typeof setInterval> | null = null;
  private pendingAudioBuffer: ArrayBuffer[] = [];
  private lastAudioSentAt = 0;

  constructor(options: DeepgramSessionOptions) {
    this.apiKey = options.apiKey.trim();
    this.sourceLanguage = options.sourceLanguage;
    this.onTranscript = options.onTranscript;
    this.onStatus = options.onStatus;
    this.onError = options.onError;
    this.WebSocketCtor = options.WebSocketCtor ?? WebSocket;
  }

  public connect(): void {
    if (!this.apiKey) {
      this.onError?.('Configure sua chave da Deepgram nas Configurações.', true);
      return;
    }

    this.closedByUser = false;
    this.clearTimers();

    const url = buildDeepgramWsUrl(this.sourceLanguage);
    let socket: WebSocket;
    try {
      socket = new this.WebSocketCtor(url, ['token', this.apiKey]);
    } catch (err) {
      this.onError?.(
        err instanceof Error ? err.message : 'Falha ao abrir WebSocket da Deepgram.',
        true,
      );
      return;
    }

    socket.binaryType = 'arraybuffer';
    this.ws = socket;
    this.onStatus?.('Conectando streaming Deepgram...');

    socket.onopen = () => {
      if (this.closedByUser || this.ws !== socket) return;
      this.hasOpenedOnce = true;
      this.reconnectAttempts = 0;
      this.lastAudioSentAt = Date.now();

      // Flush buffered audio captured during handshake
      while (this.pendingAudioBuffer.length > 0 && socket.readyState === WS_OPEN) {
        const chunk = this.pendingAudioBuffer.shift()!;
        socket.send(chunk);
        this.lastAudioSentAt = Date.now();
      }

      this.startKeepAlive();
      this.onStatus?.('Streaming ao vivo ativo (Deepgram Nova-3)');
    };

    socket.onmessage = (event: MessageEvent) => {
      if (this.closedByUser || this.ws !== socket) return;
      if (typeof event.data !== 'string') return;
      let payload: DeepgramMessagePayload;
      try {
        payload = JSON.parse(event.data) as DeepgramMessagePayload;
      } catch {
        return;
      }
      if (payload.type !== 'Results') return;
      const transcript = payload.channel?.alternatives?.[0]?.transcript?.trim() ?? '';
      if (!transcript) return;
      const isFinal = Boolean(payload.is_final || payload.speech_final);
      this.onTranscript({ text: transcript, isFinal });
    };

    socket.onerror = () => {
      if (this.closedByUser || this.ws !== socket) return;
      // Wait for onclose to decide auth failure vs transient reconnect
    };

    socket.onclose = (event: CloseEvent) => {
      this.clearKeepAlive();
      if (this.closedByUser || this.ws !== socket) return;
      this.ws = null;

      // Auth / protocol rejection or immediate failure before opening -> do not retry endlessly
      if (event.code === 1002 || event.code === 1008 || (!this.hasOpenedOnce && event.code !== 1006)) {
        this.onError?.(
          'Conexão recusada pela Deepgram. Verifique sua chave de API nas Configurações.',
          true,
        );
        return;
      }

      if (this.reconnectAttempts < MAX_RECONNECT_ATTEMPTS) {
        const delay = RECONNECT_DELAYS_MS[this.reconnectAttempts] ?? 4000;
        this.reconnectAttempts++;
        this.onStatus?.(`Reconectando streaming Deepgram (${this.reconnectAttempts}/${MAX_RECONNECT_ATTEMPTS})...`);
        this.reconnectTimer = setTimeout(() => {
          this.reconnectTimer = null;
          if (!this.closedByUser) {
            this.connect();
          }
        }, delay);
      } else {
        this.onError?.(
          'Streaming Deepgram desconectado. Verifique sua conexão e tente reiniciar as legendas.',
          true,
        );
      }
    };
  }

  public sendAudio(samples: Float32Array): void {
    if (this.closedByUser || samples.length === 0) return;
    const pcm = float32ToInt16Pcm(samples);

    if (this.ws && this.ws.readyState === WS_OPEN) {
      try {
        this.ws.send(pcm);
        this.lastAudioSentAt = Date.now();
      } catch {
        // Ignore transient send error; onclose will handle reconnect
      }
      return;
    }

    // Buffer up to ~500ms while connecting/reconnecting
    this.pendingAudioBuffer.push(pcm);
    while (this.pendingAudioBuffer.length > MAX_CONNECTING_BUFFER_BLOCKS) {
      this.pendingAudioBuffer.shift();
    }
  }

  public close(): void {
    this.closedByUser = true;
    this.pendingAudioBuffer = [];
    this.clearTimers();

    const socket = this.ws;
    this.ws = null;
    if (!socket) return;

    try {
      if (socket.readyState === WS_OPEN) {
        socket.send(JSON.stringify({ type: 'CloseStream' }));
      }
      socket.close(1000, 'closed by user');
    } catch {
      // Ignore close errors
    }
  }

  private startKeepAlive(): void {
    this.clearKeepAlive();
    this.keepAliveTimer = setInterval(() => {
      if (this.closedByUser || !this.ws || this.ws.readyState !== WS_OPEN) return;
      if (Date.now() - this.lastAudioSentAt >= KEEPALIVE_INTERVAL_MS - 500) {
        try {
          this.ws.send(JSON.stringify({ type: 'KeepAlive' }));
        } catch {
          // Ignore
        }
      }
    }, KEEPALIVE_INTERVAL_MS);
  }

  private clearKeepAlive(): void {
    if (this.keepAliveTimer !== null) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
  }

  private clearTimers(): void {
    this.clearKeepAlive();
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}
