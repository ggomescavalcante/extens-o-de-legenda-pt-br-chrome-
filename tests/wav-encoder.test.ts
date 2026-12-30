import { describe, expect, it } from 'vitest';
import { arrayBufferToBase64, encodeWav } from '../src/shared/wav-encoder';

describe('wav-encoder', () => {
  it('produces valid 16-bit mono RIFF/WAVE header and clamps samples', () => {
    const samples = new Float32Array([-1.5, -1.0, 0, 0.5, 1.0, 2.0]);
    const buffer = encodeWav(samples, 16000);
    const view = new DataView(buffer);

    expect(buffer.byteLength).toBe(44 + samples.length * 2);

    const ascii = (start: number, len: number) =>
      String.fromCharCode(...new Uint8Array(buffer, start, len));

    expect(ascii(0, 4)).toBe('RIFF');
    expect(view.getUint32(4, true)).toBe(36 + samples.length * 2);
    expect(ascii(8, 4)).toBe('WAVE');
    expect(ascii(12, 4)).toBe('fmt ');
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(1); // Mono
    expect(view.getUint32(24, true)).toBe(16000);
    expect(view.getUint16(34, true)).toBe(16); // 16-bit
    expect(ascii(36, 4)).toBe('data');
    expect(view.getUint32(40, true)).toBe(samples.length * 2);

    // Clamped PCM checks
    expect(view.getInt16(44, true)).toBe(-32768);
    expect(view.getInt16(46, true)).toBe(-32768);
    expect(view.getInt16(48, true)).toBe(0);
    expect(view.getInt16(50, true)).toBe(16384);
    expect(view.getInt16(52, true)).toBe(32767);
    expect(view.getInt16(54, true)).toBe(32767);
  });

  it('encodes ArrayBuffer to valid base64', () => {
    const buffer = encodeWav(new Float32Array([0, 0.25, -0.25]), 16000);
    const b64 = arrayBufferToBase64(buffer);
    const decoded = Buffer.from(b64, 'base64');
    expect(decoded.equals(Buffer.from(buffer))).toBe(true);
  });
});
