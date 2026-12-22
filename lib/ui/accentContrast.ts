/**
 * sRGB luminance and contrast helpers (WCAG 2.x), plus the accent palette each screen derives from
 * a vehicle's factory colour. The factory colour itself is never changed: it stays on artwork, glows
 * and fills. Text and indicators get a lightened copy that reads on the surface it actually sits on,
 * and anything printed on an accent fill gets black or white, whichever reads better.
 */

export type Rgb = readonly [number, number, number];

/** Ordinary text. */
export const AA_TEXT = 4.5;
/** Large text (24px, or 18.66px bold) and meaningful control boundaries, focus rings and indicators. */
export const AA_NON_TEXT = 3;

const BLACK = "#000000";
const WHITE = "#ffffff";

export function parseColor(color: string): Rgb {
  const hex = color.trim().replace(/^#/, "");
  if (!/^([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(hex)) throw new Error(`Not a hex colour: ${color}`);
  const full = hex.length === 3 ? hex.split("").map((c) => c + c).join("") : hex.slice(0, 6);
  return [parseInt(full.slice(0, 2), 16), parseInt(full.slice(2, 4), 16), parseInt(full.slice(4, 6), 16)];
}

export function toHex(rgb: Rgb): string {
  return `#${rgb.map((c) => Math.round(Math.min(255, Math.max(0, c))).toString(16).padStart(2, "0")).join("")}`;
}

function channel(c: number): number {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(color: string | Rgb): number {
  const [r, g, b] = typeof color === "string" ? parseColor(color) : color;
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function contrastRatio(a: string | Rgb, b: string | Rgb): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** `top` at `alpha` painted over an opaque `under`, as the browser composites it in sRGB. */
export function composite(top: string, alpha: number, under: string): string {
  const t = parseColor(top);
  const u = parseColor(under);
  return toHex([t[0] * alpha + u[0] * (1 - alpha), t[1] * alpha + u[1] * (1 - alpha), t[2] * alpha + u[2] * (1 - alpha)]);
}

/** Paints translucent layers, bottom first, over an opaque base. */
export function stack(base: string, layers: readonly (readonly [string, number])[]): string {
  return layers.reduce((under, [color, alpha]) => composite(color, alpha, under), base);
}

/** Black or white, whichever reads better on an accent fill. One of them always reaches 4.5:1. */
export function foregroundOn(fill: string): string {
  return contrastRatio(fill, BLACK) >= contrastRatio(fill, WHITE) ? BLACK : WHITE;
}

/** The hover and pressed shade of an accent fill: it moves away from its text, so contrast only grows. */
export function pressedFill(fill: string): string {
  return composite(foregroundOn(fill) === BLACK ? WHITE : BLACK, 0.12, fill);
}

function toHsl([r, g, b]: Rgb): [number, number, number] {
  const rn = r / 255, gn = g / 255, bn = b / 255;
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === rn ? (gn - bn) / d + (gn < bn ? 6 : 0) : max === gn ? (bn - rn) / d + 2 : (rn - gn) / d + 4;
  return [h / 6, s, l];
}

function fromHsl(h: number, s: number, l: number): Rgb {
  if (s === 0) return [l * 255, l * 255, l * 255];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue = (t: number) => {
    const x = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  return [hue(h + 1 / 3) * 255, hue(h) * 255, hue(h - 1 / 3) * 255];
}

/** Lowest contrast against every background, including the tint the colour itself lays on them. */
export function worstContrast(color: string, backgrounds: readonly string[], tint = 0): number {
  let worst = Infinity;
  for (const bg of backgrounds) {
    worst = Math.min(worst, contrastRatio(color, bg));
    if (tint > 0) worst = Math.min(worst, contrastRatio(color, composite(color, tint, bg)));
  }
  return worst;
}

/**
 * The accent, lightened in HSL (so hue and saturation hold) just far enough to reach `min` against
 * every dark background. A colour that already passes comes back unchanged.
 */
export function readableAccent(accent: string, backgrounds: readonly string[], min: number, tint = 0): string {
  const start = toHex(parseColor(accent));
  if (worstContrast(start, backgrounds, tint) >= min) return start;
  const [h, s, l] = toHsl(parseColor(start));
  let lo = l, hi = 1;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (worstContrast(toHex(fromHsl(h, s, mid)), backgrounds, tint) >= min) hi = mid;
    else lo = mid;
  }
  for (let step = 0; step <= 64; step++) {
    const candidate = toHex(fromHsl(h, s, Math.min(1, hi + step / 512)));
    if (worstContrast(candidate, backgrounds, tint) >= min) return candidate;
  }
  return WHITE;
}

/**
 * Bright daylight seen through the translucent HUD and menu panels. Panels are composited over
 * this rather than over black, so the check holds when the scene behind them is at its lightest.
 */
export const SCENE_BACKDROP = "#9aa7b0";

/** Glass used by the cruise HUD and menu panels: rgb(9 12 18). */
const GLASS = "#090c12";

export interface AccentSurfaces {
  /** Backgrounds behind accent-coloured ordinary text. */
  readonly text: readonly string[];
  /** Backgrounds behind accent focus rings, borders, indicators and large text. */
  readonly line: readonly string[];
  /** Strength of the accent tint some selected controls lay behind their own accent text. */
  readonly tint?: number;
}

/**
 * Menu section glass where its controls sit (the 85% to 50% gradient, 60% towards its far corner)
 * over the menu shade across the sheet (65% to 20%, 25% at the sheet's far edge).
 */
const cruiseMenu = stack(SCENE_BACKDROP, [[GLASS, 0.25], [GLASS, 0.6]]);
const dragHud = stack(SCENE_BACKDROP, [["#05050a", 0.78]]);

export const SURFACES = {
  /** Garage cards: the card, its hover state, a hovered button and the preview button. */
  garage: {
    text: ["#121217", "#15151b", "#1f1f26", "#0b0b0f"],
    line: ["#121217", "#15151b", "#1f1f26", "#0b0b0f"],
  },
  /** Playground drive screen: the night strip, header shade and the open "more" menu. */
  drive: {
    text: ["#07060d", "#18181d"],
    line: ["#07060d", "#18181d", stack(SCENE_BACKDROP, [["#07060d", 0.82]])],
  },
  /** Cruise: menu glass over daylight, selected-row tints, the gas pedal and the HUD readouts. */
  cruise: {
    text: [cruiseMenu, stack(cruiseMenu, [["#000000", 0.18]]), stack(cruiseMenu, [["#ffffff", 0.03]]), "#3f3f46", "#141419"],
    line: [
      cruiseMenu,
      "#3f3f46",
      stack(SCENE_BACKDROP, [["#08090d", 0.55]]),
      stack(SCENE_BACKDROP, [[GLASS, 0.675]]),
      stack(SCENE_BACKDROP, [[GLASS, 0.675], ["#ffffff", 0.12]]),
    ],
    tint: 0.16,
  },
  /** Drag race: the tree and key panels, the gear badge, the pads and the intro shade, over the strip. */
  drag: {
    text: [dragHud, "#05050a"],
    line: [dragHud, stack(SCENE_BACKDROP, [["#05050a", 0.7]]), stack(SCENE_BACKDROP, [["#0a0a10", 0.65]]), "#1e1e26", "#05050a"],
  },
} as const satisfies Record<string, AccentSurfaces>;

export type SurfaceName = keyof typeof SURFACES;

export interface AccentPalette {
  /** Factory colour, for fills, artwork, glows and other decoration. */
  readonly accent: string;
  /** Text and icons printed on an accent fill. */
  readonly on: string;
  /** Hover and pressed shade of an accent fill. */
  readonly press: string;
  /** Accent for ordinary text on the screen's dark surfaces (4.5:1). */
  readonly text: string;
  /** Accent for focus rings, borders, indicators and large text (3:1). */
  readonly line: string;
}

const cache = new Map<string, AccentPalette>();

export function accentPalette(accent: string, surface: SurfaceName): AccentPalette {
  const key = `${surface}|${accent}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const s: AccentSurfaces = SURFACES[surface];
  const tint = s.tint ?? 0;
  const palette: AccentPalette = {
    accent,
    on: foregroundOn(accent),
    press: pressedFill(accent),
    text: readableAccent(accent, s.text, AA_TEXT, tint),
    line: readableAccent(accent, s.line, AA_NON_TEXT, tint),
  };
  cache.set(key, palette);
  return palette;
}

/** The semantic custom properties a component root sets. `name` lets a second colour (`opp`) sit beside it. */
export function accentVars(accent: string, surface: SurfaceName, name = "accent"): Readonly<Record<string, string>> {
  const key = `${name}|${surface}|${accent}`;
  const hit = varsCache.get(key);
  if (hit) return hit;
  const p = accentPalette(accent, surface);
  const vars = Object.freeze({
    [`--${name}`]: p.accent,
    [`--${name}-on`]: p.on,
    [`--${name}-press`]: p.press,
    [`--${name}-text`]: p.text,
    [`--${name}-line`]: p.line,
  });
  varsCache.set(key, vars);
  return vars;
}

const varsCache = new Map<string, Readonly<Record<string, string>>>();
