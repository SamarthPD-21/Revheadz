/** Resolution changes wait for sustained pressure; recovery takes several steady seconds. */
export class ResolutionGovernor {
  scale = 1;
  private ceiling = 1;
  private enabled = true;
  private average = 0;
  private gpu = 0;
  private slow = 0;
  private gpuBusy = 0;
  private headroom = 0;
  private steady = 0;
  private cooldown = 0;

  configure(ceiling: number, enabled: boolean): void {
    ceiling = Number.isFinite(ceiling) ? Math.max(0.5, Math.min(1.5, ceiling)) : 1;
    if (ceiling === this.ceiling && enabled === this.enabled) return;
    this.ceiling = ceiling;
    this.enabled = enabled;
    this.scale = enabled ? Math.min(this.scale, ceiling) : ceiling;
    this.average = this.gpu = this.slow = this.gpuBusy = this.headroom = this.steady = this.cooldown = 0;
  }

  /** gpuMs is the latest measured GPU frame time; NaN when no timer result is available. */
  sample(frameMs: number, targetMs: number, gpuMs = NaN): number {
    if (!this.enabled || !Number.isFinite(frameMs) || !Number.isFinite(targetMs) || frameMs <= 0 || frameMs > 5000 || targetMs <= 0) return this.scale;
    const dt = frameMs / 1000;
    this.average = this.average ? this.average + (frameMs - this.average) * (1 - Math.exp(-dt * 4)) : frameMs;
    this.cooldown = Math.max(0, this.cooldown - dt);
    this.slow = this.average > targetMs * 1.18 ? this.slow + dt : 0;
    this.steady = this.average < targetMs * 1.06 ? this.steady + dt : 0;
    if (Number.isFinite(gpuMs) && gpuMs >= 0) {
      // one rendered frame's weight and a capped sample, so a load stall or a compile/PMREM spike cannot dominate
      const g = Math.min(gpuMs, targetMs * 2);
      const gdt = Math.min(frameMs, targetMs) / 1000;
      this.gpu = this.gpu ? this.gpu + (g - this.gpu) * (1 - Math.exp(-gdt * 4)) : g;
      this.gpuBusy = this.gpu > targetMs * 0.8 ? this.gpuBusy + gdt : 0;
      // pixel cost goes with the square of the scale
      const atCeiling = this.gpu * (this.ceiling / this.scale) ** 2;
      this.headroom = atCeiling < targetMs * 0.75 ? this.headroom + gdt : 0;
    }
    // with GPU timing, missed frames only cost resolution when the GPU is the reason
    const gpuKnown = this.gpu > 0;
    const overloaded = this.slow > 0.4 && (!gpuKnown || this.gpuBusy > 1);
    if (!this.cooldown && overloaded) {
      this.scale = Math.max(Math.min(0.6, this.ceiling), Math.round((this.scale - 0.1) * 100) / 100);
      this.slow = this.steady = this.gpuBusy = this.headroom = 0;
      this.cooldown = 1;
    } else if (!this.cooldown && gpuKnown && this.scale < this.ceiling && this.headroom > 1) {
      this.scale = this.ceiling;
      this.steady = this.headroom = 0;
      this.cooldown = 2;
    } else if (!this.cooldown && this.steady > 5) {
      this.scale = Math.min(this.ceiling, Math.round((this.scale + 0.025) * 1000) / 1000);
      this.steady = 0;
      this.cooldown = 2;
    }
    return this.scale;
  }
}
