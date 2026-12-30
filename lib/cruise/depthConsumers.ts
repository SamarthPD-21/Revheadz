/**
 * Who reads the scene's resolved depth. The scene target carries one depth texture while anyone
 * holds a claim on it, and copies it out only on the frames where a holder says it will read it.
 * A new effect adds its name here and claims through the pipeline.
 */
export type DepthConsumer = "scattering" | "flare" | "occlusion" | "velocity";

const BIT: Record<DepthConsumer, number> = { scattering: 1, flare: 2, occlusion: 4, velocity: 8 };

export class DepthConsumers {
  private claims = 0;
  private reads = 0;

  claim(consumer: DepthConsumer): void {
    this.claims |= BIT[consumer];
  }

  release(consumer: DepthConsumer): void {
    this.claims &= ~BIT[consumer];
    this.reads &= ~BIT[consumer];
  }

  /** Whether the depth texture has to exist. */
  get held(): boolean {
    return this.claims !== 0;
  }

  /** Says whether this frame will read it; ignored without a claim. */
  read(consumer: DepthConsumer, on: boolean): void {
    if (on) this.reads |= BIT[consumer] & this.claims;
    else this.reads &= ~BIT[consumer];
  }

  /** Whether this frame has to copy the depth out. */
  get resolves(): boolean {
    return this.reads !== 0;
  }
}
