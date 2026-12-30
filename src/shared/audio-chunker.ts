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
  reason: 'silence' | 'dip' | 'max-duration' | 'flush';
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
  private speechRmsAvg = 0;

  private preRoll: Float32Array[] = [];
  private preRollLength = 0;

  private activeSegments: Float32Array[] = [];
  private activeLength = 0;
  private inSpeech = false;
  private trailingSilenceSamples = 0;

  constructor(options: AudioChunkerOptions = {}) {
    this.sampleRate = options.sampleRate ?? 16000;
    this.vadThreshold = options.vadThreshold ?? 0.012;
    this.silenceDurationMs = options.silenceDurationMs ?? 320;
    this.minSpeechMs = options.minSpeechMs ?? 450;
    this.maxChunkDurationMs = options.maxChunkDurationMs ?? 3000;
    this.preRollMaxSamples = Math.round((this.sampleRate * (options.preRollMs ?? 180)) / 1000);
    this.overlapSamples = Math.round((this.sampleRate * (options.overlapMs ?? 220)) / 1000);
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

    if (this.adaptiveNoiseFloor) {
      this.updateNoiseFloor(energy, isVoice);
    }

    const emitted: EmittedAudioChunk[] = [];

    if (!this.inSpeech) {
      if (isVoice) {
        this.inSpeech = true;
        this.trailingSilenceSamples = 0;
        this.speechRmsAvg = energy;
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

    // Track running average of vocal energy so Smart Dip Splitting spots micro-pauses
    if (isVoice) {
      this.trailingSilenceSamples = 0;
      this.speechRmsAvg =
        this.speechRmsAvg > 0 ? this.speechRmsAvg * 0.85 + energy * 0.15 : energy;
    } else {
      this.trailingSilenceSamples += samples.length;
    }

    this.appendActive(samples);

    const silenceMs = (this.trailingSilenceSamples / this.sampleRate) * 1000;
    const activeMs = (this.activeLength / this.sampleRate) * 1000;
    const softMaxMs =
      this.maxChunkDurationMs >= 1600
        ? Math.round(this.maxChunkDurationMs * 0.78)
        : this.maxChunkDurationMs;

    // 1. Natural silence pause closes the phrase cleanly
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
      this.speechRmsAvg = 0;
      this.inSpeech = false;
      this.appendPreRoll(samples);
      return emitted;
    }

    // 2. Smart Dip Splitting: between softMax and hardMax, cut on a micro-pause/energy dip
    //    between words instead of slicing straight through a syllable.
    const isDip = !isVoice || (this.speechRmsAvg > 0 && energy < this.speechRmsAvg * 0.55);
    if (activeMs >= softMaxMs && activeMs < this.maxChunkDurationMs && isDip) {
      const merged = mergeSegments(this.activeSegments, this.activeLength);
      emitted.push({
        samples: merged,
        durationMs: Math.round((merged.length / this.sampleRate) * 1000),
        reason: 'dip',
      });

      const dipOverlapSamples = isVoice ? Math.min(this.overlapSamples, Math.round(this.sampleRate * 0.12)) : 0;
      this.carryTail(merged, dipOverlapSamples, isVoice);
      return emitted;
    }

    // 3. Hard ceiling fallback if speech never dips
    if (activeMs >= this.maxChunkDurationMs) {
      const merged = mergeSegments(this.activeSegments, this.activeLength);
      emitted.push({
        samples: merged,
        durationMs: Math.round((merged.length / this.sampleRate) * 1000),
        reason: 'max-duration',
      });
      this.carryTail(merged, this.overlapSamples, isVoice);
      return emitted;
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
    this.speechRmsAvg = 0;
    this.noiseFloor = 0;
    this.hasNoiseFloor = false;
  }

  private carryTail(merged: Float32Array, overlapCount: number, isVoice: boolean): void {
    if (overlapCount > 0 && merged.length > overlapCount) {
      const tail = merged.slice(merged.length - overlapCount);
      this.activeSegments = [tail];
      this.activeLength = tail.length;
    } else {
      this.activeSegments = [];
      this.activeLength = 0;
    }
    this.trailingSilenceSamples = 0;
    this.inSpeech = isVoice;
    if (!isVoice) {
      this.speechRmsAvg = 0;
      this.preRoll = this.activeSegments;
      this.preRollLength = this.activeLength;
      this.activeSegments = [];
      this.activeLength = 0;
    }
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
