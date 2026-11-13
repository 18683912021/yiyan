/* Each packet carries its sample-clock start; flush acknowledges after emitting the tail. */
class TranslationCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super(); this.buffer = new Float32Array(640); this.count = 0; this.startFrame = 0; this.active = true;
    this.port.onmessage = e => { if (e.data?.type === 'flush') { this.active = false; this.emit(); this.port.postMessage({ type: 'flushed', id: e.data.id }); } };
  }
  emit() {
    if (!this.count) return;
    const samples = this.buffer.slice(0, this.count);
    this.port.postMessage({ type: 'frame', samples: samples.buffer, time: this.startFrame / sampleRate }, [samples.buffer]);
    this.count = 0;
  }
  process(inputs) {
    if (!this.active) return true;
    const input = inputs[0]?.[0]; if (!input) return true;
    let offset = 0;
    while (offset < input.length) {
      if (this.count === 0) this.startFrame = currentFrame + offset;
      const size = Math.min(640 - this.count, input.length - offset);
      this.buffer.set(input.subarray(offset, offset + size), this.count);
      this.count += size; offset += size;
      if (this.count === 640) this.emit();
    }
    return true;
  }
}
registerProcessor('translation-capture', TranslationCaptureProcessor);
