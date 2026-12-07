/** Resolution changes wait for sustained pressure; recovery takes several steady seconds. */
export class ResolutionGovernor {
  scale = 1;
  private ceiling = 1;
  private enabled = true;
  private average = 0;
  private slow = 0;
  private steady = 0;
  private cooldown = 0;

  configure(ceiling: number, enabled: boolean): void {
    ceiling = Number.isFinite(ceiling) ? Math.max(0.5, Math.min(1.5, ceiling)) : 1;
    if (ceiling === this.ceiling && enabled === this.enabled) return;
    this.ceiling = ceiling;
    this.enabled = enabled;
    this.scale = enabled ? Math.min(this.scale, ceiling) : ceiling;
    this.average = this.slow = this.steady = this.cooldown = 0;
  }

  sample(frameMs: number, targetMs: number): number {
    if (!this.enabled || !Number.isFinite(frameMs) || !Number.isFinite(targetMs) || frameMs <= 0 || frameMs > 5000 || targetMs <= 0) return this.scale;
    const dt = frameMs / 1000;
    this.average = this.average ? this.average + (frameMs - this.average) * (1 - Math.exp(-dt * 4)) : frameMs;
    this.cooldown = Math.max(0, this.cooldown - dt);
    this.slow = this.average > targetMs * 1.18 ? this.slow + dt : 0;
    this.steady = this.average < targetMs * 1.06 ? this.steady + dt : 0;
    if (!this.cooldown && this.slow > 0.4) {
      this.scale = Math.max(Math.min(0.6, this.ceiling), Math.round((this.scale - 0.1) * 100) / 100);
      this.slow = this.steady = 0;
      this.cooldown = 1;
    } else if (!this.cooldown && this.steady > 5) {
      this.scale = Math.min(this.ceiling, Math.round((this.scale + 0.025) * 1000) / 1000);
      this.steady = 0;
      this.cooldown = 2;
    }
    return this.scale;
  }
}
