/** Which steering pads have a finger on them. */
export type SteerHeld = { readonly left: boolean; readonly right: boolean };

export const NO_STEER: SteerHeld = { left: false, right: false };

/** The pads after one is pressed (`down`) or let go of; `dir` is -1 for left and 1 for right. */
export function steerHold(held: SteerHeld, dir: -1 | 1, down: boolean): SteerHeld {
  return dir < 0 ? { ...held, left: down } : { ...held, right: down };
}

/** Steering from the pads, -1 to 1: both held cancel out, and letting go of one leaves the other steering. */
export function steerFrom(held: SteerHeld): number {
  return (held.right ? 1 : 0) - (held.left ? 1 : 0);
}
