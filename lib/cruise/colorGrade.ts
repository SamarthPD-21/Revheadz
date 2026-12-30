import { smoothstep } from "./noise";

export interface Rgb { r: number; g: number; b: number }

export interface GradeInput {
  elevation: number;
  cloud: number;
  haze: number;
  wet: number;
  rain: number;
  winter: number;
}

export interface Grade {
  exposure: number;
  contrast: number;
  saturation: number;
  shadow: Rgb;
  highlight: Rgb;
  sun: Rgb;
  sky: Rgb;
  weights: { clear: number; rain: number; fog: number; winter: number; noon: number; golden: number; blue: number; night: number };
}

const white = (): Rgb => ({ r: 1, g: 1, b: 1 });

export function createGrade(): Grade {
  return {
    exposure: 1, contrast: 0, saturation: 1,
    shadow: white(), highlight: white(), sun: white(), sky: white(),
    weights: { clear: 1, rain: 0, fog: 0, winter: 0, noon: 1, golden: 0, blue: 0, night: 0 },
  };
}

// exposure, contrast, saturation, then shadow, highlight, sun and sky tints
const NOON = [1, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1];
const GOLDEN = [1, 0.08, 1.05, 0.97, 0.99, 1.05, 1.08, 1, 0.9, 1.08, 0.99, 0.88, 1.03, 0.99, 0.96];
const BLUE = [1.04, 0.04, 1.02, 0.91, 0.99, 1.11, 0.98, 0.99, 1.05, 0.96, 0.99, 1.06, 0.91, 0.99, 1.11];
const NIGHT = [1, 0.06, 0.92, 0.91, 0.99, 1.12, 1.03, 1, 0.96, 1, 1, 1, 0.94, 0.99, 1.09];

const CLEAR = NOON;
const RAIN = [0.97, -0.02, 0.87, 0.95, 1, 1.06, 0.97, 1, 1.03, 0.97, 1, 1.03, 0.96, 1, 1.05];
const FOG = [0.98, -0.1, 0.85, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1.01];
const WINTER = [0.95, 0.03, 0.93, 0.97, 1, 1.03, 1, 1, 1.01, 0.98, 1, 1.02, 0.96, 1, 1.05];

const time = new Float64Array(NOON.length);
const weather = new Float64Array(NOON.length);

const unit = (v: number) => (v > 0 ? Math.min(v, 1) : 0);
const clamp = (v: number, low: number, high: number) => Math.min(high, Math.max(low, v));

function tint(out: Rgb, at: number, clearness: number, keep: number): void {
  const r = (1 + (time[at] - 1) * clearness * keep) * (1 + (weather[at] - 1) * keep);
  const g = (1 + (time[at + 1] - 1) * clearness * keep) * (1 + (weather[at + 1] - 1) * keep);
  const b = (1 + (time[at + 2] - 1) * clearness * keep) * (1 + (weather[at + 2] - 1) * keep);
  const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  out.r = r / luma;
  out.g = g / luma;
  out.b = b / luma;
}

/** The colour grade for a sky and weather, written over `out` without allocating. */
export function resolveGrade(out: Grade, input: GradeInput): Grade {
  const elevation = Number.isFinite(input.elevation) ? input.elevation : 90;
  const dawn = smoothstep(-12, -6, elevation);
  const risen = smoothstep(-5, 1, elevation);
  const high = smoothstep(6, 20, elevation);
  const w = out.weights;
  w.night = 1 - dawn;
  w.blue = dawn * (1 - risen);
  w.golden = dawn * risen * (1 - high);
  w.noon = dawn * risen * high;

  const rain = Math.max(unit(input.rain), unit(input.wet) * 0.5);
  const fog = smoothstep(0.1, 0.9, unit(input.haze));
  const winter = unit(input.winter);
  const clear = (1 - rain) * (1 - fog) * (1 - winter);
  const total = clear + rain + fog + winter;
  w.clear = clear / total;
  w.rain = rain / total;
  w.fog = fog / total;
  w.winter = winter / total;

  for (let i = 0; i < time.length; i++) {
    time[i] = NOON[i] * w.noon + GOLDEN[i] * w.golden + BLUE[i] * w.blue + NIGHT[i] * w.night;
    weather[i] = CLEAR[i] * w.clear + RAIN[i] * w.rain + FOG[i] * w.fog + WINTER[i] * w.winter;
  }
  const clearness = 1 - 0.7 * unit(input.cloud);
  out.exposure = clamp(time[0] * weather[0], 0.9, 1.08);
  out.contrast = clamp(time[1] + weather[1], -0.15, 0.15);
  out.saturation = clamp(time[2] * weather[2], 0.75, 1.12);
  tint(out.shadow, 3, clearness, 1);
  // snow keeps its white
  tint(out.highlight, 6, clearness, 1 - 0.7 * winter);
  tint(out.sun, 9, clearness, 1);
  tint(out.sky, 12, clearness, 1);
  return out;
}

/** How much of the display transform a frame takes: none until the glow is strong enough to compose it. */
export function fusedStrength(glow: number): number {
  return smoothstep(0.02, 0.2, glow);
}

/** The same transform as `GRADE_GLSL`, on a tone-mapped linear colour. Changes `color` and returns it. */
export function applyGrade(color: Rgb, grade: Grade, strength: number): Rgb {
  const r = unit(color.r), g = unit(color.g), b = unit(color.b);
  const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const lit = smoothstep(0.02, 0.5, l);
  const fade = smoothstep(0.6, 0.96, l);
  const { shadow, highlight, saturation, contrast } = grade;
  const mix = (a: number, z: number, t: number) => a + (z - a) * t;
  let x = r * mix(mix(shadow.r, highlight.r, lit), 1, fade);
  let y = g * mix(mix(shadow.g, highlight.g, lit), 1, fade);
  let z = b * mix(mix(shadow.b, highlight.b, lit), 1, fade);
  const keepLuma = l / Math.max(0.2126 * x + 0.7152 * y + 0.0722 * z, 1e-5);
  const curve = (l + contrast * l * (1 - l) * (l - 0.18)) / Math.max(l, 1e-5);
  x = Math.max(mix(l, x * keepLuma, saturation), 0) * curve;
  y = Math.max(mix(l, y * keepLuma, saturation), 0) * curve;
  z = Math.max(mix(l, z * keepLuma, saturation), 0) * curve;
  const top = Math.max(r, g, b);
  const keep = smoothstep(0.65, 0.95, (top - Math.min(r, g, b)) / Math.max(top, 1e-5)) * smoothstep(0.15, 0.4, top);
  color.r = mix(r, unit(mix(x, r, keep)), strength);
  color.g = mix(g, unit(mix(y, g, keep)), strength);
  color.b = mix(b, unit(mix(z, b, keep)), strength);
  return color;
}

/** `uGrade` is contrast, saturation and strength. Saturated bright colours (lamps) are left as they are. */
export const GRADE_GLSL = `uniform vec3 uGradeShadow;
      uniform vec3 uGradeHighlight;
      uniform vec3 uGrade;
      vec3 applyGrade(vec3 c) {
        if (uGrade.z <= 0.0) return c;
        const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
        float l = dot(c, LUMA);
        vec3 tint = mix(uGradeShadow, uGradeHighlight, smoothstep(0.02, 0.5, l));
        vec3 x = c * mix(tint, vec3(1.0), smoothstep(0.6, 0.96, l));
        x *= l / max(dot(x, LUMA), 1e-5);
        x = max(mix(vec3(l), x, uGrade.y), 0.0);
        x *= (l + uGrade.x * l * (1.0 - l) * (l - 0.18)) / max(l, 1e-5);
        float top = max(c.r, max(c.g, c.b));
        float low = min(c.r, min(c.g, c.b));
        float keep = smoothstep(0.65, 0.95, (top - low) / max(top, 1e-5)) * smoothstep(0.15, 0.4, top);
        return mix(c, clamp(mix(x, c, keep), 0.0, 1.0), uGrade.z);
      }`;

export function displayExposure(base: number, glare: number, aces: boolean): number {
  const adapted = base * (1 - 0.14 * unit(glare));
  return clamp(adapted * (aces ? 0.94 : 1), 0.45, 1.45);
}
