import { describe, expect, it } from 'vitest';
import { AudioChunker } from '../src/shared/audio-chunker';

function makeBlock(amplitude: number, samples = 1600): Float32Array {
  const arr = new Float32Array(samples);
  arr.fill(amplitude);
  return arr;
}

describe('AudioChunker', () => {
  it('emits chunk after trailing silence when speech meets minimum duration', () => {
    const chunker = new AudioChunker({
      sampleRate: 16000,
      vadThreshold: 0.02,
      silenceDurationMs: 500,
      minSpeechMs: 800,
      maxChunkDurationMs: 5000,
      preRollMs: 200,
    });

    // 300ms silence (pre-roll keeps 200ms)
    expect(chunker.push(makeBlock(0.001))).toHaveLength(0);
    expect(chunker.push(makeBlock(0.001))).toHaveLength(0);
    expect(chunker.push(makeBlock(0.001))).toHaveLength(0);

    // 800ms speech
    for (let i = 0; i < 8; i++) {
      expect(chunker.push(makeBlock(0.1))).toHaveLength(0);
    }

    // 400ms silence -> still below 500ms
    for (let i = 0; i < 4; i++) {
      expect(chunker.push(makeBlock(0.001))).toHaveLength(0);
    }

    // 5th silent block (500ms) -> emits chunk including 200ms pre-roll
    const emitted = chunker.push(makeBlock(0.001));
    expect(emitted).toHaveLength(1);
    expect(emitted[0].reason).toBe('silence');
    expect(emitted[0].durationMs).toBe(1500);
  });

  it('splits continuous speech at maxChunkDurationMs with overlap', () => {
    const chunker = new AudioChunker({
      sampleRate: 16000,
      vadThreshold: 0.02,
      silenceDurationMs: 600,
      minSpeechMs: 500,
      maxChunkDurationMs: 1000,
      overlapMs: 200,
      preRollMs: 0,
    });

    let emittedCount = 0;
    for (let i = 0; i < 10; i++) {
      const res = chunker.push(makeBlock(0.1));
      emittedCount += res.length;
      if (i === 9) {
        expect(res).toHaveLength(1);
        expect(res[0].reason).toBe('max-duration');
        expect(res[0].durationMs).toBe(1000);
      }
    }
    expect(emittedCount).toBe(1);

    // Flush should carry the 200ms overlap plus next 300ms voice
    expect(chunker.push(makeBlock(0.1))).toHaveLength(0);
    expect(chunker.push(makeBlock(0.1))).toHaveLength(0);
    expect(chunker.push(makeBlock(0.1))).toHaveLength(0);
    const flushed = chunker.flush();
    expect(flushed).not.toBeNull();
    expect(flushed?.reason).toBe('flush');
    expect(flushed?.durationMs).toBe(500);
  });

  it('discards short noise bursts below minSpeechMs', () => {
    const chunker = new AudioChunker({
      sampleRate: 16000,
      vadThreshold: 0.02,
      silenceDurationMs: 300,
      minSpeechMs: 900,
      preRollMs: 0,
    });

    chunker.push(makeBlock(0.1));
    chunker.push(makeBlock(0.1));
    for (let i = 0; i < 5; i++) {
      expect(chunker.push(makeBlock(0.001))).toHaveLength(0);
    }
  });
});
