import type { Chassis } from "./handling";

// Longitudinal grip relative to the skidpad rating, before lateral transfer.
export const ALONG_DRIVE = 1.3;
export const ALONG_BRAKE = 1.15;
export const LOAD_SENSITIVITY = 0.2;

/** Normal loads (N), followed by the three peak forces (N) for this contact state. */
export function axle() {
  return { load: 0, effective: 0, driven: 0, lateral: 0, drive: 0, brake: 0 };
}
export type Axle = ReturnType<typeof axle>;

export function ellipseRemaining(used: number): number {
  return Math.sqrt(Math.max(0, 1 - used * used));
}

/** Round the transition to sliding over the last few percent of demand. */
export function lateralPeak(axle: Axle, demand: number, limit: number): number {
  const knee = limit - 0.06;
  const excess = Math.max(0, demand - knee);
  const used = Math.min(demand, knee) + 0.06 * Math.tanh(excess / 0.06);
  return axle.lateral * ellipseRemaining(used);
}

/** Equal loading is best. An open differential can only send equal torque to both sides. */
function contactAxle(out: Axle, left: number, right: number, aero: number, open: boolean) {
  const total = left + right;
  out.load = total > 0 ? total + aero : 0;
  const imbalance = total > 0 ? Math.abs(left - right) / total : 0;
  out.effective = out.load * (1 - LOAD_SENSITIVITY * imbalance * imbalance);
  out.driven = open ? out.load * (1 - imbalance) : out.effective;
}

/** Read each corner once, independent of mesh order. A bike has one central contact per axle. */
export function contactLoads(front: Axle, rear: Axle, c: Chassis, spots: readonly { front: boolean; z: number }[], loads: Float64Array, speed: number) {
  let fl = 0, fr = 0, rl = 0, rr = 0;
  for (let i = 0; i < spots.length; i++) {
    const spot = spots[i];
    const left = c.bike || spot.z === 0 ? loads[i] / 2 : spot.z < 0 ? loads[i] : 0;
    if (spot.front) {
      fl += left;
      fr += loads[i] - left;
    } else {
      rl += left;
      rr += loads[i] - left;
    }
  }
  const aero = c.downforce * speed * speed;
  contactAxle(front, fl, fr, aero * c.front, false);
  contactAxle(rear, rl, rr, aero * (1 - c.front), c.diff === "open");
}

export function capacities(out: Axle, c: Chassis, mu: number, front: boolean, loose = false) {
  const balance = front ? 0.97 : c.bike ? 1.1 : loose ? 1.12 : 1.06;
  const along = mu * (c.along ?? 1);
  out.drive = along * ALONG_DRIVE * out.driven;
  out.brake = along * ALONG_BRAKE * out.effective;
  out.lateral = mu * (c.bike ? 1.1 : 1) * balance * out.effective;
}

/** A pedal can displace some cornering force. The lateral solve spends only what remains. */
export function available(axle: Axle, sideForce: number, priority: number) {
  return ellipseRemaining(Math.min(priority, Math.abs(sideForce) / Math.max(1, axle.lateral)));
}

/** Relax over a contact patch length, fading to instantaneous response at walking pace. */
export function relaxSlip(previous: number, slip: number, speed: number, dt: number) {
  const length = Math.min(0.24, Math.max(0, speed - 4) * 0.024);
  return length === 0 ? slip : slip + (previous - slip) * Math.exp(-speed * dt / length);
}
