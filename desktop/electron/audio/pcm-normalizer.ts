/**
 * PcmNormalizer —— 音频重采样和归一化
 *
 * 单/双声道与原有协议保持一致；桌面环绕输出需要包含中置等其他声道：
 *   - 线性插值重采样，sourceStep = inputRate / 16000
 *   - 立体声→单声道：(L + R) / 2
 *   - 输出：16kHz，mono，PCM16 LE
 */

export interface PcmFormat {
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
}

const TARGET_RATE = 16000;

/**
 * 线性插值重采样到 16kHz mono
 *
 * @param input PCM16 原始帧（Node.js Buffer）
 * @param inputRate 输入采样率
 * @param inputChannels 输入声道数
 * @returns 16kHz mono PCM16 Buffer
 */
export function normalizePcm(
  input: Buffer,
  inputRate: number,
  inputChannels: number,
): Buffer {
  if (!Number.isInteger(inputChannels) || inputChannels < 1 || !Number.isFinite(inputRate) || inputRate <= 0 || input.length < inputChannels * 2) {
    return Buffer.alloc(0);
  }

  const sampleCount = Math.floor(input.length / (2 * inputChannels));
  const sourceStep = inputRate / TARGET_RATE;
  const outputSamples = Math.floor(sampleCount / sourceStep);
  const output = Buffer.alloc(outputSamples * 2); // 16-bit mono

  for (let outIdx = 0; outIdx < outputSamples; outIdx++) {
    const srcIdxFloat = outIdx * sourceStep;
    const srcIdx = Math.floor(srcIdxFloat);
    const frac = srcIdxFloat - srcIdx;

    let sample: number;

    if (inputChannels === 1) {
      // Mono: 线性插值
      const idx0 = Math.min(srcIdx * 2, input.length - 2);
      const idx1 = Math.min((srcIdx + 1) * 2, input.length - 2);
      const s0 = input.readInt16LE(idx0);
      const s1 = input.readInt16LE(idx1);
      sample = s0 + (s1 - s0) * frac;
    } else {
      // Include every channel: dialogue on 5.1/7.1 center must not disappear.
      const byteIdx0 = Math.min(srcIdx * 2 * inputChannels, input.length - 2 * inputChannels);
      const byteIdx1 = Math.min((srcIdx + 1) * 2 * inputChannels, input.length - 2 * inputChannels);

      let sum0 = 0; let sum1 = 0;
      for (let channel = 0; channel < inputChannels; channel++) {
        sum0 += input.readInt16LE(byteIdx0 + channel * 2);
        sum1 += input.readInt16LE(byteIdx1 + channel * 2);
      }
      const m0 = Math.round(sum0 / inputChannels);
      const m1 = Math.round(sum1 / inputChannels);
      sample = Math.round(m0 + (m1 - m0) * frac);
    }

    // Clamp to int16
    const clamped = Math.max(-32768, Math.min(32767, Math.round(sample)));
    output.writeInt16LE(clamped, outIdx * 2);
  }

  return output;
}

/**
 * 快速重采样（无插值，用于性能敏感场景）
 */
export function normalizePcmFast(
  input: Buffer,
  inputRate: number,
  inputChannels: number,
): Buffer {
  if (!Number.isInteger(inputChannels) || inputChannels < 1 || !Number.isFinite(inputRate) || inputRate <= 0 || input.length < inputChannels * 2) return Buffer.alloc(0);
  if (inputChannels <= 1) {
    // 简单降采样：每 N 个样本取 1 个
    const sourceStep = inputRate / TARGET_RATE;
    const inputSamples = Math.floor(input.length / 2);
    const outputSamples = Math.floor(inputSamples / sourceStep);
    const output = Buffer.alloc(outputSamples * 2);

    for (let i = 0; i < outputSamples; i++) {
      const srcIdx = Math.floor(i * sourceStep) * 2;
      if (srcIdx + 1 < input.length) {
        const sample = input.readInt16LE(srcIdx);
        output.writeInt16LE(sample, i * 2);
      }
    }
    return output;
  }

  // All-channel downmix with nearest-neighbor sampling.
  const sourceStep = inputRate / TARGET_RATE;
  const frameSize = 2 * inputChannels;
  const inputFrames = Math.floor(input.length / frameSize);
  const outputFrames = Math.floor(inputFrames / sourceStep);
  const output = Buffer.alloc(outputFrames * 2);

  for (let i = 0; i < outputFrames; i++) {
    const srcFrame = Math.floor(i * sourceStep);
    const byteIdx = srcFrame * frameSize;
    if (byteIdx + 3 < input.length) {
      let sum = 0;
      for (let channel = 0; channel < inputChannels; channel++) sum += input.readInt16LE(byteIdx + channel * 2);
      const mono = Math.round(sum / inputChannels);
      const clamped = Math.max(-32768, Math.min(32767, mono));
      output.writeInt16LE(clamped, i * 2);
    }
  }
  return output;
}

/**
 * Float32 [-1, 1] → Int16LE
 */
export function floatToPcm16(samples: Float32Array): Buffer {
  const output = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i] ?? 0));
    const int16 = Math.round(clamped * 32767);
    output.writeInt16LE(int16, i * 2);
  }
  return output;
}
