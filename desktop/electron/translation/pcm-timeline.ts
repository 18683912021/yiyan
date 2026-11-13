/** Retains capture time across silence, pauses and dropped packets. */
export class TimedPcmAccumulator {
  private bytes = Buffer.alloc(0);
  private nextOffsetUs = 0;
  constructor(private readonly emit: (frame: Buffer, offsetUs: number) => void) {}

  push(bytes: Buffer, offsetUs: number): void {
    if (!bytes.length || bytes.length % 2) return;
    const expected = this.nextOffsetUs + this.bytes.length / 32 * 1000;
    if (this.bytes.length && Math.abs(offsetUs - expected) > 100_000) this.flush();
    if (!this.bytes.length) this.nextOffsetUs = offsetUs;
    this.bytes = Buffer.concat([this.bytes, bytes]);
    while (this.bytes.length >= 1280) {
      this.emit(Buffer.from(this.bytes.subarray(0, 1280)), Math.max(0, Math.round(this.nextOffsetUs)));
      this.bytes = this.bytes.subarray(1280);
      this.nextOffsetUs += 40_000;
    }
  }

  flush(): void {
    if (this.bytes.length) this.emit(Buffer.from(this.bytes), Math.max(0, Math.round(this.nextOffsetUs)));
    this.bytes = Buffer.alloc(0);
  }
}
