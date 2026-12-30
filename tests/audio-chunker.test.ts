import { describe, expect, it } from 'vitest';
import { AudioChunker } from '../src/shared/audio-chunker';

function makeBlock(amplitude: number, samples = 800): Float32Array {
  const arr = new Float32Array(samples);
  arr.fill(amplitude);
  return arr;
}

describe('AudioChunker', () => {
  it('emits chunk after trailing silence when speech meets minimum duration', () => {
    const chunker = new AudioChunker({
      sampleRate: 16000,
      vadThreshold: 0.02,
      silenceDurationMs: 250,
      minSpeechMs: 450,
      maxChunkDurationMs: 1800,
      preRollMs: 150,
      adaptiveNoiseFloor: false,
    });

    // 250ms silence (pre-roll keeps 150ms)
    for (let i = 0; i < 5; i++) {
      expect(chunker.push(makeBlock(0.001))).toHaveLength(0);
    }

    // 500ms speech (10 blocks x 50ms)
    for (let i = 0; i < 10; i++) {
      expect(chunker.push(makeBlock(0.1))).toHaveLength(0);
    }

    // 200ms silence -> still below 250ms
    for (let i = 0; i < 4; i++) {
      expect(chunker.push(makeBlock(0.001))).toHaveLength(0);
    }

    // 5th silent block (250ms) -> emits chunk including 150ms pre-roll
    const emitted = chunker.push(makeBlock(0.001));
    expect(emitted).toHaveLength(1);
    expect(emitted[0].reason).toBe('silence');
    expect(emitted[0].durationMs).toBe(900);
  });

  it('splits continuous speech at maxChunkDurationMs with overlap', () => {
    const chunker = new AudioChunker({
      sampleRate: 16000,
      vadThreshold: 0.02,
      silenceDurationMs: 300,
      minSpeechMs: 400,
      maxChunkDurationMs: 1000,
      overlapMs: 150,
      preRollMs: 0,
      adaptiveNoiseFloor: false,
    });

    let emittedCount = 0;
    for (let i = 0; i < 20; i++) {
      const res = chunker.push(makeBlock(0.1));
      emittedCount += res.length;
      if (i === 19) {
        expect(res).toHaveLength(1);
        expect(res[0].reason).toBe('max-duration');
        expect(res[0].durationMs).toBe(1000);
      }
    }
    expect(emittedCount).toBe(1);

    // Flush should carry the 150ms overlap plus next 200ms voice (350ms >= 250ms min flush)
    for (let i = 0; i < 4; i++) {
      expect(chunker.push(makeBlock(0.1))).toHaveLength(0);
    }
    const flushed = chunker.flush();
    expect(flushed).not.toBeNull();
    expect(flushed?.reason).toBe('flush');
    expect(flushed?.durationMs).toBe(350);
  });

  it('discards short noise bursts below minSpeechMs', () => {
    const chunker = new AudioChunker({
      sampleRate: 16000,
      vadThreshold: 0.02,
      silenceDurationMs: 200,
      minSpeechMs: 450,
      preRollMs: 0,
      adaptiveNoiseFloor: false,
    });

    chunker.push(makeBlock(0.1));
    chunker.push(makeBlock(0.1));
    for (let i = 0; i < 6; i++) {
      expect(chunker.push(makeBlock(0.001))).toHaveLength(0);
    }
  });

  it('adapts threshold above steady background music floor while still detecting speech pauses', () => {
    const chunker = new AudioChunker({
      sampleRate: 16000,
      vadThreshold: 0.012,
      silenceDurationMs: 250,
      minSpeechMs: 400,
      maxChunkDurationMs: 1800,
      preRollMs: 100,
      adaptiveNoiseFloor: true,
    });

    // Steady background music bed slightly above base threshold (0.018)
    for (let i = 0; i < 80; i++) {
      chunker.push(makeBlock(0.018));
    }

    // Loud speech starts (0.12) for 500ms
    for (let i = 0; i < 10; i++) {
      chunker.push(makeBlock(0.12));
    }

    // Drop back to background music bed (0.018) -> adaptive floor treats it as pause and emits!
    let emittedReason: string | null = null;
    for (let i = 0; i < 10; i++) {
      const out = chunker.push(makeBlock(0.018));
      if (out.length > 0) {
        emittedReason = out[0].reason;
        break;
      }
    }
    expect(emittedReason).toBe('silence');
  });

  it('uses Smart Dip Splitting between 78% and 100% of maxChunkDurationMs on vocal energy dips', () => {
    const chunker = new AudioChunker({
      sampleRate: 16000,
      vadThreshold: 0.012,
      silenceDurationMs: 320,
      minSpeechMs: 450,
      maxChunkDurationMs: 3000,
      overlapMs: 220,
      preRollMs: 0,
      adaptiveNoiseFloor: false,
    });

    // 2350ms of strong speech (47 blocks x 50ms) -> right above softMaxMs = 2340ms (78% of 3000ms)
    for (let i = 0; i < 47; i++) {
      expect(chunker.push(makeBlock(0.12))).toHaveLength(0);
    }

    // Brief energy dip (0.04 < 0.12 * 0.55 = 0.066, yet still above vadThreshold 0.012)
    const emitted = chunker.push(makeBlock(0.04));
    expect(emitted).toHaveLength(1);
    expect(emitted[0].reason).toBe('dip');
    expect(emitted[0].durationMs).toBeGreaterThanOrEqual(2340);
    expect(emitted[0].durationMs).toBeLessThan(3000);
  });
});
