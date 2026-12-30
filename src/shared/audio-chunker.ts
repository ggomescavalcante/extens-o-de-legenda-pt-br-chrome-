export interface AudioChunkerOptions {
  sampleRate?: number;
  vadThreshold?: number;
  silenceDurationMs?: number;
  minSpeechMs?: number;
  maxChunkDurationMs?: number;
  preRollMs?: number;
  overlapMs?: number;
  adaptiveNoiseFloor?: boolean;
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
  private readonly adaptiveNoiseFloor: boolean;

  private noiseFloor = 0;
  private hasNoiseFloor = false;

  private preRoll: Float32Array[] = [];
  private preRollLength = 0;

  private activeSegments: Float32Array[] = [];
  private activeLength = 0;
  private inSpeech = false;
  private trailingSilenceSamples = 0;

  constructor(options: AudioChunkerOptions = {}) {
    this.sampleRate = options.sampleRate ?? 16000;
    this.vadThreshold = options.vadThreshold ?? 0.012;
    this.silenceDurationMs = options.silenceDurationMs ?? 260;
    this.minSpeechMs = options.minSpeechMs ?? 450;
    this.maxChunkDurationMs = options.maxChunkDurationMs ?? 1800;
    this.preRollMaxSamples = Math.round((this.sampleRate * (options.preRollMs ?? 160)) / 1000);
    this.overlapSamples = Math.round((this.sampleRate * (options.overlapMs ?? 150)) / 1000);
    this.adaptiveNoiseFloor = options.adaptiveNoiseFloor ?? true;
  }

  public updateConfig(options: Partial<AudioChunkerOptions>): void {
    if (typeof options.vadThreshold === 'number') {
      this.vadThreshold = options.vadThreshold;
    }
    if (typeof options.silenceDurationMs === 'number') {
      this.silenceDurationMs = options.silenceDurationMs;
    }
    if (typeof options.minSpeechMs === 'number') {
      this.minSpeechMs = options.minSpeechMs;
    }
    if (typeof options.maxChunkDurationMs === 'number') {
      this.maxChunkDurationMs = options.maxChunkDurationMs;
    }
  }

  public push(samples: Float32Array, rms?: number): EmittedAudioChunk[] {
    if (samples.length === 0) return [];
    const energy = typeof rms === 'number' ? rms : computeRms(samples);
    const effectiveThreshold = this.getEffectiveThreshold();
    const isVoice = energy >= effectiveThreshold;

    // Update noise floor gently only when energy looks like background noise / pause
    if (this.adaptiveNoiseFloor) {
      this.updateNoiseFloor(energy, isVoice);
    }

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
    const minFlushSamples = Math.round(this.sampleRate * 0.25);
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
    this.noiseFloor = 0;
    this.hasNoiseFloor = false;
  }

  private getEffectiveThreshold(): number {
    if (!this.adaptiveNoiseFloor || !this.hasNoiseFloor) {
      return this.vadThreshold;
    }
    const adaptive = this.noiseFloor * 1.85;
    const ceiling = this.vadThreshold * 4;
    return Math.min(ceiling, Math.max(this.vadThreshold, adaptive));
  }

  private updateNoiseFloor(energy: number, isVoice: boolean): void {
    if (!this.hasNoiseFloor) {
      // Seed only from low/non-speech frames so opening speech doesn't spike floor
      if (energy <= this.vadThreshold * 2.5) {
        this.noiseFloor = energy;
        this.hasNoiseFloor = true;
      }
      return;
    }

    if (!isVoice || energy <= this.noiseFloor * 1.6) {
      const alpha = energy < this.noiseFloor ? 0.15 : 0.04;
      this.noiseFloor = this.noiseFloor * (1 - alpha) + energy * alpha;
    } else if (energy > this.vadThreshold && energy <= this.vadThreshold * 2.5) {
      // Allow very slow upward drift on steady background music beds
      this.noiseFloor = this.noiseFloor * 0.992 + energy * 0.008;
    }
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
