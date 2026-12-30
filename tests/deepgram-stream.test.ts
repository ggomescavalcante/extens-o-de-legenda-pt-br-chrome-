import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildDeepgramWsUrl,
  DeepgramLiveSession,
  float32ToInt16Pcm,
  type DeepgramTranscriptEvent,
} from '../src/shared/deepgram-stream';
import { SUPPORTED_LANGUAGES } from '../src/shared/languages';

class MockWebSocket {
  static instances: MockWebSocket[] = [];
  readonly url: string;
  readonly protocols: string | string[] | undefined;
  binaryType = 'blob';
  readyState = 0; // CONNECTING
  sent: Array<string | ArrayBuffer> = [];
  closedWith: { code?: number; reason?: string } | null = null;
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;

  constructor(url: string | URL, protocols?: string | string[]) {
    this.url = String(url);
    this.protocols = protocols;
    MockWebSocket.instances.push(this);
  }

  send(data: string | ArrayBuffer): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.readyState = 3;
    this.closedWith = { code, reason };
  }

  emitOpen(): void {
    this.readyState = 1;
    this.onopen?.(new Event('open'));
  }

  emitMessage(data: unknown): void {
    this.onmessage?.({ data: JSON.stringify(data) } as MessageEvent);
  }

  emitClose(code: number): void {
    this.readyState = 3;
    this.onclose?.({ code } as CloseEvent);
  }
}

describe('deepgram-stream', () => {
  beforeEach(() => {
    MockWebSocket.instances = [];
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('builds Nova-3 WebSocket URLs for all 6 supported languages', () => {
    const expectedCodes = ['en-US', 'es', 'zh-CN', 'it', 'de', 'ja'];
    const actualCodes = SUPPORTED_LANGUAGES.map((lang) => {
      const url = new URL(buildDeepgramWsUrl(lang.code));
      expect(url.origin + url.pathname).toBe('wss://api.deepgram.com/v1/listen');
      expect(url.searchParams.get('model')).toBe('nova-3');
      expect(url.searchParams.get('encoding')).toBe('linear16');
      expect(url.searchParams.get('sample_rate')).toBe('16000');
      expect(url.searchParams.get('interim_results')).toBe('true');
      expect(url.searchParams.get('endpointing')).toBe('300');
      return url.searchParams.get('language');
    });
    expect(actualCodes).toEqual(expectedCodes);
  });

  it('converts Float32 samples into clamped little-endian Int16 PCM', () => {
    const buffer = float32ToInt16Pcm(new Float32Array([-2, -1, 0, 1, 2]));
    const view = new DataView(buffer);
    expect(buffer.byteLength).toBe(10);
    expect(view.getInt16(0, true)).toBe(-32768);
    expect(view.getInt16(2, true)).toBe(-32768);
    expect(view.getInt16(4, true)).toBe(0);
    expect(view.getInt16(6, true)).toBe(32767);
    expect(view.getInt16(8, true)).toBe(32767);
  });

  it('authenticates via token subprotocol, buffers connecting audio, emits interim/final, sends KeepAlive and CloseStream', () => {
    const transcripts: DeepgramTranscriptEvent[] = [];
    const session = new DeepgramLiveSession({
      apiKey: 'dg_fake_test_key',
      sourceLanguage: 'en-US',
      onTranscript: (ev) => transcripts.push(ev),
      WebSocketCtor: MockWebSocket as unknown as typeof WebSocket,
    });

    session.connect();
    const ws = MockWebSocket.instances[0];
    expect(ws.protocols).toEqual(['token', 'dg_fake_test_key']);

    // Audio pushed before open gets buffered and flushed on open
    session.sendAudio(new Float32Array([0.25, -0.25]));
    expect(ws.sent).toHaveLength(0);

    ws.emitOpen();
    expect(ws.sent).toHaveLength(1);
    expect(ws.sent[0]).toBeInstanceOf(ArrayBuffer);

    ws.emitMessage({
      type: 'Results',
      is_final: false,
      channel: { alternatives: [{ transcript: 'Hello wor' }] },
    });
    ws.emitMessage({
      type: 'Results',
      is_final: true,
      speech_final: true,
      channel: { alternatives: [{ transcript: 'Hello world.' }] },
    });
    expect(transcripts).toEqual([
      { text: 'Hello wor', isFinal: false },
      { text: 'Hello world.', isFinal: true },
    ]);

    // Idle > 8s triggers KeepAlive
    vi.advanceTimersByTime(8500);
    expect(ws.sent).toContain(JSON.stringify({ type: 'KeepAlive' }));

    session.close();
    expect(ws.sent).toContain(JSON.stringify({ type: 'CloseStream' }));
    expect(ws.closedWith?.code).toBe(1000);
  });

  it('stops without reconnect loop on auth rejection close codes', () => {
    const onError = vi.fn();
    const session = new DeepgramLiveSession({
      apiKey: 'dg_bad_key',
      sourceLanguage: 'en-US',
      onTranscript: vi.fn(),
      onError,
      WebSocketCtor: MockWebSocket as unknown as typeof WebSocket,
    });

    session.connect();
    const ws = MockWebSocket.instances[0];
    ws.emitClose(1008);
    expect(onError).toHaveBeenCalledWith(expect.stringMatching(/Deepgram/), true);

    vi.advanceTimersByTime(10000);
    expect(MockWebSocket.instances).toHaveLength(1);
  });
});
