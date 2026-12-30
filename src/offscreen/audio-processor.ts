// Minimal ambient declarations for AudioWorkletGlobalScope
declare const sampleRate: number;
declare function registerProcessor(
  name: string,
  processorCtor: new () => AudioWorkletProcessorBase,
): void;

declare abstract class AudioWorkletProcessorBase {
  readonly port: MessagePort;
  constructor();
  abstract process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    parameters: Record<string, Float32Array>,
  ): boolean;
}

const BaseProcessor: typeof AudioWorkletProcessorBase =
  (globalThis as unknown as { AudioWorkletProcessor: typeof AudioWorkletProcessorBase })
    .AudioWorkletProcessor;

const TARGET_SAMPLE_RATE = 16000;
const BLOCK_SAMPLES = 1600; // 100ms at 16 kHz

class LegendaAudioProcessor extends BaseProcessor {
  private readonly ratio: number;
  private readPos = 0;
  private outBuffer = new Float32Array(BLOCK_SAMPLES);
  private outIndex = 0;
  private carryMono: number | null = null;

  constructor() {
    super();
    this.ratio = sampleRate / TARGET_SAMPLE_RATE;
  }

  public process(inputs: Float32Array[][]): boolean {
    const input = inputs[0];
    if (!input || input.length === 0 || !input[0] || input[0].length === 0) {
      return true;
    }

    const ch0 = input[0];
    const ch1 = input.length > 1 ? input[1] : null;
    const frameCount = ch0.length;

    // Mix down to mono
    const monoLength = this.carryMono !== null ? frameCount + 1 : frameCount;
    const mono = new Float32Array(monoLength);
    let writeOffset = 0;
    if (this.carryMono !== null) {
      mono[0] = this.carryMono;
      writeOffset = 1;
    }

    if (ch1) {
      for (let i = 0; i < frameCount; i++) {
        mono[writeOffset + i] = (ch0[i] + ch1[i]) * 0.5;
      }
    } else {
      mono.set(ch0, writeOffset);
    }

    // Continuous linear interpolation downsampling to 16 kHz without boundary clicks
    const maxIndex = monoLength - 1;
    while (this.readPos < maxIndex) {
      const idx = Math.floor(this.readPos);
      const frac = this.readPos - idx;
      const sample = mono[idx] + (mono[idx + 1] - mono[idx]) * frac;

      this.outBuffer[this.outIndex++] = sample;
      if (this.outIndex >= BLOCK_SAMPLES) {
        let sumSq = 0;
        for (let j = 0; j < BLOCK_SAMPLES; j++) {
          const v = this.outBuffer[j];
          sumSq += v * v;
        }
        const rms = Math.sqrt(sumSq / BLOCK_SAMPLES);
        const packet = this.outBuffer;
        this.outBuffer = new Float32Array(BLOCK_SAMPLES);
        this.outIndex = 0;
        this.port.postMessage({ samples: packet, rms }, [packet.buffer]);
      }

      this.readPos += this.ratio;
    }

    // Save last sample as continuity anchor for next render quantum
    this.carryMono = mono[maxIndex];
    this.readPos -= maxIndex;
    if (this.readPos < 0) this.readPos = 0;

    return true;
  }
}

registerProcessor('legenda-audio-processor', LegendaAudioProcessor);
