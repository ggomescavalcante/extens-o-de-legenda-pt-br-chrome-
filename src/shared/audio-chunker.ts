export interface AudioChunkerOptions {
  sampleRate?: number;
  vadThreshold?: number;
  silenceDurationMs?: number;
  minSpeechMs?: number;
  maxChunkDurationMs?: number;
  preRollMs?: number;
  overlapMs?: number;
}

export interface EmittedAudioChunk {
  samples: Float32Array;
  durationMs: number;
  reason: 'silence' | 'max-duration' | 'flush';
}

export class AudioChunker {
  private readonly sampleRate: number;
  private vadThreshold: number;
  private silenceDurationMs: number;
  private minSpeechMs: number;
  private maxChunkDurationMs: number;
  private readonly preRollMaxSamples: number;
  private readonly overlapSamples: number;

  private preRoll: Float32Array[] = [];
  private preRollLength = 0;

  private activeSegments: Float32Array[] = [];
  private activeLength = 0;
  private inSpeech = false;
  private trailingSilenceSamples = 0;

  constructor(options: AudioChunkerOptions = {}) {
    this.sampleRate = options.sampleRate ?? 16000;
    this.vadThreshold = options.vadThreshold ?? 0.012;
    this.silenceDurationMs = options.silenceDurationMs ?? 550;
    this.minSpeechMs = options.minSpeechMs ?? 900;
    this.maxChunkDurationMs = options.maxChunkDurationMs ?? 5000;
    this.preRollMaxSamples = Math.round((this.sampleRate * (options.preRollMs ?? 300)) / 1000);
    this.overlapSamples = Math.round((this.sampleRate * (options.overlapMs ?? 350)) / 1000);
  }

  public updateConfig(options: Partial<AudioChunkerOptions>): void {
    if (typeof options.vadThreshold === 'number') this.vadThreshold = options.vadThreshold;
    if (typeof options.silenceDurationMs === 'number') {
      this.silenceDurationMs = options.silenceDurationMs;
    }
    if (typeof options.minSpeechMs === 'number') this.minSpeechMs = options.minSpeechMs;
    if (typeof options.maxChunkDurationMs === 'number') {
      this.maxChunkDurationMs = options.maxChunkDurationMs;
    }
  }

  public push(samples: Float32Array, rms?: number): EmittedAudioChunk[] {
    if (samples.length === 0) return [];
    const energy = typeof rms === 'number' ? rms : computeRms(samples);
    const isVoice = energy >= this.vadThreshold;
    const emitted: EmittedAudioChunk[] = [];

    if (!this.inSpeech) {
      if (isVoice) {
        this.inSpeech = true;
        this.trailingSilenceSamples = 0;
        // Include pre-roll so the start of the utterance is not clipped
        if (this.preRollLength > 0) {
          this.activeSegments = [...this.preRoll];
          this.activeLength = this.preRollLength;
          this.preRoll = [];
          this.preRollLength = 0;
        }
        this.appendActive(samples);
      } else {
        this.appendPreRoll(samples);
      }
      return emitted;
    }

    // Currently accumulating an utterance
    this.appendActive(samples);

    if (isVoice) {
      this.trailingSilenceSamples = 0;
    } else {
      this.trailingSilenceSamples += samples.length;
    }

    const silenceMs = (this.trailingSilenceSamples / this.sampleRate) * 1000;
    const activeMs = (this.activeLength / this.sampleRate) * 1000;

    if (activeMs >= this.maxChunkDurationMs) {
      const merged = mergeSegments(this.activeSegments, this.activeLength);
      emitted.push({
        samples: merged,
        durationMs: Math.round((merged.length / this.sampleRate) * 1000),
        reason: 'max-duration',
      });

      // Keep small overlap so words split on max-duration boundary stay intelligible
      if (this.overlapSamples > 0 && merged.length > this.overlapSamples) {
        const tail = merged.slice(merged.length - this.overlapSamples);
        this.activeSegments = [tail];
        this.activeLength = tail.length;
      } else {
        this.activeSegments = [];
        this.activeLength = 0;
      }
      this.trailingSilenceSamples = 0;
      this.inSpeech = isVoice;
      if (!isVoice) {
        // Carry tail into preRoll instead of keeping speech open on pure silence
        this.preRoll = this.activeSegments;
        this.preRollLength = this.activeLength;
        this.activeSegments = [];
        this.activeLength = 0;
      }
      return emitted;
    }

    if (silenceMs >= this.silenceDurationMs) {
      if (activeMs >= this.minSpeechMs) {
        const merged = mergeSegments(this.activeSegments, this.activeLength);
        emitted.push({
          samples: merged,
          durationMs: Math.round((merged.length / this.sampleRate) * 1000),
          reason: 'silence',
        });
      }
      this.activeSegments = [];
      this.activeLength = 0;
      this.trailingSilenceSamples = 0;
      this.inSpeech = false;
      this.appendPreRoll(samples);
    }

    return emitted;
  }

  public flush(): EmittedAudioChunk | null {
    if (!this.inSpeech || this.activeLength === 0) {
      this.reset();
      return null;
    }
    const minFlushSamples = Math.round(this.sampleRate * 0.4);
    if (this.activeLength < minFlushSamples) {
      this.reset();
      return null;
    }
    const merged = mergeSegments(this.activeSegments, this.activeLength);
    this.reset();
    return {
      samples: merged,
      durationMs: Math.round((merged.length / this.sampleRate) * 1000),
      reason: 'flush',
    };
  }

  public reset(): void {
    this.preRoll = [];
    this.preRollLength = 0;
    this.activeSegments = [];
    this.activeLength = 0;
    this.inSpeech = false;
    this.trailingSilenceSamples = 0;
  }

  private appendActive(samples: Float32Array): void {
    this.activeSegments.push(samples);
    this.activeLength += samples.length;
  }

  private appendPreRoll(samples: Float32Array): void {
    if (this.preRollMaxSamples <= 0) return;
    this.preRoll.push(samples);
    this.preRollLength += samples.length;
    while (this.preRollLength > this.preRollMaxSamples && this.preRoll.length > 0) {
      const excess = this.preRollLength - this.preRollMaxSamples;
      const first = this.preRoll[0];
      if (first.length <= excess) {
        this.preRoll.shift();
        this.preRollLength -= first.length;
      } else {
        this.preRoll[0] = first.slice(excess);
        this.preRollLength -= excess;
      }
    }
  }
}

export function computeRms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    sum += samples[i] * samples[i];
  }
  return Math.sqrt(sum / samples.length);
}

function mergeSegments(segments: Float32Array[], totalLength: number): Float32Array {
  const out = new Float32Array(totalLength);
  let offset = 0;
  for (const seg of segments) {
    out.set(seg, offset);
    offset += seg.length;
  }
  return out;
}
