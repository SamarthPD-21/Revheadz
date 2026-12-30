import * as THREE from "three";
import { fitHeadlamps, headlampMaterial } from "./carHeadlamps";
import type { ExhaustOutlet } from "./effects";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import type { VehicleConfig } from "../../lib/vehicles/types";
import { loftBody, type BodyOptions, type Part } from "./carBody";
import { cruiseShape, featuresOf } from "./carShapes";
import {
  FORMULA_WHEELS,
  LIVERY,
  area,
  bikeLayout,
  bikeParts,
  exhaustTips,
  formulaParts,
  hexRgb,
  rearXAt,
  type Solid,
  type V,
} from "../drag/scene25d";

/** How each body style is shaped: ride height, how round its nose is, how wide its roof. */
const BODY_STYLE: Record<string, BodyOptions> = {
  coupe: { clearance: 0.13, noseRound: 0.5, roofWidth: 0.7 },
  sport: { clearance: 0.12, noseRound: 0.6, roofWidth: 0.68 },
  rally: { clearance: 0.17, noseRound: 0.45, roofWidth: 0.72 },
  supercar: { clearance: 0.1, noseRound: 0.75, roofWidth: 0.62 },
  gtcar: { clearance: 0.09, noseRound: 0.7, roofWidth: 0.62 },
  muscle: { clearance: 0.14, noseRound: 0.2, roofWidth: 0.72 },
  gt: { clearance: 0.12, noseRound: 0.6, roofWidth: 0.66 },
  hatch: { clearance: 0.15, noseRound: 0.45, roofWidth: 0.74 },
};

let shadowTex: THREE.CanvasTexture | null = null;
/** A dark, soft-edged patch for under a vehicle (one texture shared by all). */
function contactShadow(): THREE.MeshBasicMaterial {
  if (!shadowTex) {
    const c = document.createElement("canvas");
    c.width = c.height = 64;
    const g = c.getContext("2d")!;
    const grad = g.createRadialGradient(32, 32, 2, 32, 32, 30);
    grad.addColorStop(0, "rgba(0,0,0,0.82)");
    grad.addColorStop(0.5, "rgba(0,0,0,0.58)");
    grad.addColorStop(0.78, "rgba(0,0,0,0.24)");
    grad.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
    shadowTex = new THREE.CanvasTexture(c);
  }
  return std("contact", () => new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 })) as THREE.MeshBasicMaterial;
}

/** A box with softened edges: nothing real has perfectly sharp corners, and the bevel catches light. */
function rbox(w: number, h: number, d: number, radius = 0.012): THREE.BufferGeometry {
  const r = Math.max(0, Math.min(radius, Math.min(w, h, d) / 2 - 1e-4));
  return r > 0 ? new RoundedBoxGeometry(w, h, d, 2, r) : new THREE.BoxGeometry(w, h, d);
}

export interface CarWheel {
  /** Moves with suspension and steering. */
  node: THREE.Group;
  /** Carries the tyre and rim. Brake calipers stay on the hub. */
  rotor: THREE.Group;
  r: number;
  restY: number;
  front: boolean;
}

export function mountWheel(root: THREE.Group, rotor: THREE.Group, r: number, front: boolean): CarWheel {
  const node = new THREE.Group();
  node.position.copy(rotor.position);
  node.name = rotor.name;
  rotor.position.set(0, 0, 0);
  node.add(rotor);
  root.add(node);
  return { node, rotor, r, restY: node.position.y, front };
}

/** Car space runs from the rear to the nose along +X, with +Y up and +Z to the right. */
export interface CarModel {
  root: THREE.Group;
  /** Pitches and rolls independently of the wheel hubs. */
  body: THREE.Group;
  /** Each turns about its own z axis; radius for working out its spin from the distance. */
  wheels: CarWheel[];
  tail: THREE.MeshStandardMaterial;
  reverseLenses?: readonly THREE.MeshStandardMaterial[];
  head: THREE.MeshStandardMaterial;
  /** Where the headlights sit, for the beams (car space). */
  headlights: THREE.Vector3[];
  exhausts: ExhaustOutlet[];
  length: number;
  width: number;
  /** Height of the axles' centre off the road. */
  wheelbaseMid: number;
  dispose(): void;
}

type RGB = [number, number, number];
const toColor = (c: RGB) => new THREE.Color().setRGB(c[0] / 255, c[1] / 255, c[2] / 255, THREE.SRGBColorSpace);

/** Collects triangles per material, then makes one mesh for each. */
class Builder {
  private readonly buckets = new Map<THREE.Material, number[]>();
  /** A triangle, wound so its front faces along `out` (whatever order the corners came in). */
  tri(m: THREE.Material, a: V, b: V, c: V, out: V) {
    let list = this.buckets.get(m);
    if (!list) this.buckets.set(m, (list = []));
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    if (n[0] * out[0] + n[1] * out[1] + n[2] * out[2] >= 0) list.push(...a, ...b, ...c);
    else list.push(...a, ...c, ...b);
  }
  /** A planar polygon as a fan (convex, or near enough). */
  poly(m: THREE.Material, pts: V[], out: V) {
    for (let i = 1; i + 1 < pts.length; i++) this.tri(m, pts[0], pts[i], pts[i + 1], out);
  }
  quad(m: THREE.Material, a: V, b: V, c: V, d: V, out: V) {
    this.tri(m, a, b, c, out);
    this.tri(m, a, c, d, out);
  }
  build(into: THREE.Object3D, smooth = false) {
    for (const [m, list] of this.buckets) {
      let g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(list, 3));
      if (smooth) {
        g = mergeClose(g);
        g.computeVertexNormals();
      } else g.computeVertexNormals();
      const mesh = new THREE.Mesh(g, m);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      into.add(mesh);
    }
    this.buckets.clear();
  }
}

/** Welds vertices that share a position (for smooth shading across a panel's strips). */
function mergeClose(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const pos = g.getAttribute("position");
  const map = new Map<string, number>();
  const verts: number[] = [];
  const index: number[] = [];
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const key = `${Math.round(x * 1000)},${Math.round(y * 1000)},${Math.round(z * 1000)}`;
    let k = map.get(key);
    if (k === undefined) {
      k = verts.length / 3;
      verts.push(x, y, z);
      map.set(key, k);
    }
    index.push(k);
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
  out.setIndex(index);
  return out;
}

const materialCache = new Map<string, THREE.Material>();
function std(key: string, make: () => THREE.Material) {
  let m = materialCache.get(key);
  if (!m) materialCache.set(key, (m = make()));
  return m;
}

function paint(rgb: RGB) {
  return new THREE.MeshPhysicalMaterial({ name: "paint", color: toColor(rgb), metalness: 0.35, roughness: 0.32, clearcoat: 1, clearcoatRoughness: 0.04, userData: { carPaint: true } });
}

let carbonTex: THREE.CanvasTexture | null = null;
/** A dark twill weave for carbon fibre wings, splitters and diffusers. */
function carbonMap(): THREE.CanvasTexture {
  if (!carbonTex) {
    const c = document.createElement("canvas");
    c.width = c.height = 128;
    const g = c.getContext("2d")!;
    g.fillStyle = "#1c1d21";
    g.fillRect(0, 0, 128, 128);
    g.strokeStyle = "#2c2d34";
    g.lineWidth = 2;
    for (let i = 0; i < 128; i += 10) {
      g.beginPath(); g.moveTo(i, 0); g.lineTo(i + 6, 12); g.stroke();
      g.beginPath(); g.moveTo(128 - i, 128); g.lineTo(128 - i - 6, 116); g.stroke();
    }
    g.strokeStyle = "#0f1014";
    g.lineWidth = 1;
    for (let i = 2; i < 128; i += 10) {
      g.beginPath(); g.moveTo(i + 6, 12); g.lineTo(i + 12, 0); g.stroke();
      g.beginPath(); g.moveTo(128 - i - 6, 116); g.lineTo(128 - i - 12, 128); g.stroke();
    }
    carbonTex = new THREE.CanvasTexture(c);
  }
  return carbonTex;
}

/** A solid from the drag strip's model kit, added face by face. */
function addSolid(b: Builder, s: Solid, mat: (s: Solid) => THREE.Material) {
  const m = mat(s);
  for (const f of s.faces) {
    // faces point away from the solid's middle
    const c = f.reduce<V>((acc, p) => [acc[0] + p[0] / f.length, acc[1] + p[1] / f.length, acc[2] + p[2] / f.length], [0, 0, 0]);
    b.poly(m, f, [c[0] - s.center[0], c[1] - s.center[1], c[2] - s.center[2]]);
  }
}

/**
 * A part from the strip's kit, rounded off: each four-cornered section becomes a rounded
 * rectangle (a superellipse inside its corners), lofted between the two ends and capped, so
 * fairings, tanks, limbs and wings come out moulded instead of boxy. Helmets become spheres.
 */
function addRounded(b: Builder, s: Solid, m: THREE.Material, into: THREE.Object3D): boolean {
  // a helmet: the white solid round the rider's or driver's head
  const [r0, g0, b0] = s.color;
  if (r0 > 220 && g0 > 220 && b0 > 220 && !s.flat) {
    const pts = s.faces.flat();
    const ext = [0, 1, 2].map((k) => Math.max(...pts.map((p) => p[k])) - Math.min(...pts.map((p) => p[k])));
    const r = Math.max(0.12, Math.min(ext[0], ext[1]) / 2);
    const helmet = new THREE.Mesh(new THREE.SphereGeometry(r, 20, 14), m);
    helmet.position.set(s.center[0], s.center[1], s.center[2]);
    into.add(helmet);
    return true;
  }
  if (s.faces.length !== 6 || s.faces[0].length !== 4 || s.faces[1].length !== 4 || s.flat) return false;
  const A = s.faces[0];
  // the far end, its corners matched to the near end's: a loft keeps them in order; a box's far
  // face runs the other way round
  const F = s.faces[1];
  const B = s.faces[2][1] === A[1] ? F : [F[0], F[3], F[2], F[1]];
  const K = 16;
  const ring = (Q: V[]): V[] =>
    Array.from({ length: K }, (_, k) => {
      const t = (k / K) * Math.PI * 2;
      // a superellipse (power 4): squarish with round corners
      const c = Math.cos(t);
      const sn = Math.sin(t);
      const u = 0.5 + 0.5 * Math.sign(c) * Math.pow(Math.abs(c), 0.5);
      const v = 0.5 + 0.5 * Math.sign(sn) * Math.pow(Math.abs(sn), 0.5);
      // bilinear across the section's four corners
      return [0, 1, 2].map((i) => (1 - u) * (1 - v) * Q[0][i] + u * (1 - v) * Q[1][i] + u * v * Q[2][i] + (1 - u) * v * Q[3][i]) as V;
    });
  const ra = ring(A);
  const rb = ring(B);
  const out = (p: V): V => [p[0] - s.center[0], p[1] - s.center[1], p[2] - s.center[2]];
  for (let k = 0; k < K; k++) {
    const k1 = (k + 1) % K;
    const mid: V = [(ra[k][0] + rb[k1][0]) / 2, (ra[k][1] + rb[k1][1]) / 2, (ra[k][2] + rb[k1][2]) / 2];
    b.quad(m, ra[k], ra[k1], rb[k1], rb[k], out(mid));
  }
  for (const [r, end] of [[ra, A], [rb, B]] as const) {
    const c = end.reduce<V>((acc, p) => [acc[0] + p[0] / 4, acc[1] + p[1] / 4, acc[2] + p[2] / 4], [0, 0, 0]);
    for (let k = 0; k < K; k++) b.tri(m, c, r[k], r[(k + 1) % K], out(c));
  }
  return true;
}

const wheelGeo = new Map<string, THREE.BufferGeometry>();
/** Geometry shared between wheels of the same size. */
function cached(key: string, make: () => THREE.BufferGeometry) {
  let g = wheelGeo.get(key);
  if (!g) wheelGeo.set(key, (g = make()));
  return g;
}

/**
 * A wheel, turning about z: a tyre with rounded shoulders and sidewalls, a dished rim of
 * tapered spokes round a centre cap, and a brake disc behind it.
 */
export function makeWheel(r: number, width: number, accent: RGB, outward: 1 | -1, spokes = 7): THREE.Group {
  const g = new THREE.Group();
  const tyreM = std("tyre", () => new THREE.MeshStandardMaterial({ name: "tyre_rubber", color: 0x141416, roughness: 0.9 }));
  const rimM = std("rim", () => new THREE.MeshStandardMaterial({ name: "rim_alloy", color: 0xc4c8d0, metalness: 0.9, roughness: 0.22 }));
  const barrelM = std("barrel", () => new THREE.MeshStandardMaterial({ color: 0x2c2d33, metalness: 0.7, roughness: 0.45, side: THREE.DoubleSide }));
  const discM = std("disc", () => new THREE.MeshStandardMaterial({ name: "brake_disc", color: 0x6d6e74, metalness: 0.8, roughness: 0.38 }));
  const hw = width / 2;
  const rimR = r * 0.7;
  // the tyre: its cross-section turned round the axle (lathe turns about y; then laid on z)
  const tyre = new THREE.Mesh(
    cached(`tyre${r.toFixed(3)},${width.toFixed(3)}`, () => {
      const pts: THREE.Vector2[] = [];
      const shoulder = Math.min(0.045, hw * 0.4);
      pts.push(new THREE.Vector2(rimR, -hw * 0.92));
      for (let i = 0; i <= 6; i++) {
        const a = (i / 6) * Math.PI * 0.5;
        pts.push(new THREE.Vector2(r - shoulder + Math.sin(a) * shoulder, -hw + shoulder - Math.cos(a) * shoulder));
      }
      for (let i = 0; i <= 6; i++) {
        const a = (i / 6) * Math.PI * 0.5;
        pts.push(new THREE.Vector2(r - shoulder + Math.cos(a) * shoulder, hw - shoulder + Math.sin(a) * shoulder));
      }
      pts.push(new THREE.Vector2(rimR, hw * 0.92));
      return new THREE.LatheGeometry(pts, 36).rotateX(Math.PI / 2);
    }),
    tyreM,
  );
  g.add(tyre);
  const face = hw * 0.9 * outward;
  // the barrel inside the rim, and the disc behind the spokes
  const barrel = new THREE.Mesh(cached(`barrel${rimR.toFixed(3)},${width.toFixed(3)}`, () => new THREE.CylinderGeometry(rimR, rimR, width * 0.9, 28, 1, true).rotateX(Math.PI / 2)), barrelM);
  g.add(barrel);
  const disc = new THREE.Mesh(cached(`disc${rimR.toFixed(3)}`, () => new THREE.CylinderGeometry(rimR * 0.8, rimR * 0.8, 0.028, 28).rotateX(Math.PI / 2)), discM);
  disc.position.z = face * 0.25;
  g.add(disc);
  // the lip round the face and the spokes (wide at the hub, narrowing to the rim, dished back towards the hub), as one mesh
  const rim = new THREE.Mesh(
    cached(`rim${rimR.toFixed(3)},${spokes},${outward}`, () => {
      const parts = [new THREE.TorusGeometry(rimR - 0.008, 0.016, 8, 36).translate(0, 0, face).toNonIndexed()];
      const w0 = Math.min(0.07, (rimR * 2.2) / spokes);
      const sh = new THREE.Shape();
      sh.moveTo(rimR * 0.18, -w0 / 2);
      sh.lineTo(rimR * 0.98, -w0 * 0.28);
      sh.lineTo(rimR * 0.98, w0 * 0.28);
      sh.lineTo(rimR * 0.18, w0 / 2);
      sh.closePath();
      const spokeGeo = new THREE.ExtrudeGeometry(sh, { depth: 0.022, bevelEnabled: true, bevelThickness: 0.006, bevelSize: 0.005, bevelSegments: 1 });
      for (let i = 0; i < spokes; i++) {
        parts.push(spokeGeo.clone().rotateZ((i / spokes) * Math.PI * 2).translate(0, 0, face - (outward === 1 ? 0.03 : -0.008)));
      }
      spokeGeo.dispose();
      return mergeGeometries(parts)!;
    }),
    rimM,
  );
  g.add(rim);
  const cap = new THREE.Mesh(cached(`cap${rimR.toFixed(3)}`, () => new THREE.CylinderGeometry(rimR * 0.2, rimR * 0.22, 0.04, 18).rotateX(Math.PI / 2)), std(`cap${accent}`, () => new THREE.MeshStandardMaterial({ color: toColor(accent), metalness: 0.6, roughness: 0.3 })));
  cap.position.z = face;
  g.add(cap);
  g.traverse((o) => {
    if (o instanceof THREE.Mesh) o.castShadow = true;
  });
  return g;
}

export function buildCar(cfg: VehicleConfig): CarModel {
  const acc = hexRgb(cfg.ui.accent);
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const own: THREE.Material[] = [];
  const paintM = paint(acc);
  own.push(paintM);
  const darkRoofM = paint(acc.map((v) => v * 0.42 + 10) as RGB);
  own.push(darkRoofM);
  const glassM = std("glass", () => new THREE.MeshPhysicalMaterial({ name: "glass_window", color: 0x0b0f17, metalness: 0.1, roughness: 0.04, clearcoat: 1, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 }));
  const trimM = std("trim", () => new THREE.MeshStandardMaterial({ color: 0x141418, roughness: 0.75 }));
  const wingM = std("wing", () => new THREE.MeshStandardMaterial({ color: 0x2c2c34, roughness: 0.55, metalness: 0.2 }));
  const chromeM = std("chrome", () => new THREE.MeshStandardMaterial({ color: 0xa8a8b0, metalness: 0.9, roughness: 0.25 }));
  const carbonM = std("carbon", () => new THREE.MeshStandardMaterial({ color: 0x1c1d21, metalness: 0.45, roughness: 0.28, map: carbonMap() }));
  const carbonDarkM = std("carbonDark", () => new THREE.MeshStandardMaterial({ color: 0x0e0f12, metalness: 0.4, roughness: 0.35, map: carbonMap() }));
  const tintedGlassM = std("tinted", () => new THREE.MeshPhysicalMaterial({ name: "glass_tinted", color: 0x05070a, metalness: 0.05, roughness: 0.03, clearcoat: 1, side: THREE.DoubleSide, transparent: true, opacity: 0.5, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 }));
  const wellM = std("well", () => new THREE.MeshStandardMaterial({ color: 0x0a0a0c, roughness: 0.95, side: THREE.DoubleSide }));
  const head = headlampMaterial();
  const tail = new THREE.MeshStandardMaterial({ color: 0x5a0606, emissive: 0xff1a12, emissiveIntensity: 0.5, roughness: 0.3 });
  own.push(head, tail);

  const kind = cfg.ui.silhouette;
  /** Where the exhausts come out (for the flames), when the body sets them. */
  const tips: THREE.Vector3[] = [];
  const wheels: CarModel["wheels"] = [];
  const headlights: THREE.Vector3[] = [];
  const b = new Builder();
  /** The panels round the profile: shaded smoothly across their strips, never into the flat sides. */
  const round = new Builder();
  let length: number;
  let width: number;

  const solidMat = (s: Solid) => {
    const [r, g, bl] = s.color;
    if (s.flat) return r > 150 ? head : glassM;
    if (r === acc[0] && g === acc[1] && bl === acc[2]) return paintM;
    const key = `solid${r},${g},${bl}`;
    return std(key, () => new THREE.MeshStandardMaterial({ color: toColor(s.color), roughness: 0.55, metalness: r > 100 && r === g ? 0.6 : 0.15 }));
  };

  if (kind === "formula") {
    for (const s of formulaParts(acc)) if (!addRounded(round, s, solidMat(s), body)) addSolid(b, s, solidMat);
    b.build(body);
    round.build(body, true);
    for (const w of FORMULA_WHEELS) {
      for (const side of [1, -1] as const) {
        const wh = makeWheel(w.r, w.z[1] - w.z[0], acc, side, 6);
        wh.position.set(w.x, w.r, ((w.z[0] + w.z[1]) / 2) * side);
        wheels.push(mountWheel(root, wh, w.r, w.x > 2));
      }
    }
    // rain light on the crash structure
    const rain = new THREE.Mesh(rbox(0.04, 0.08, 0.12), tail);
    rain.position.set(0.04, 0.42, 0);
    body.add(rain);
    length = 4.9;
    width = 2.0;
  } else if (cfg.type === "bike") {
    const sport = kind !== "cruiser";
    const { R, RX, FX } = bikeLayout(sport);
    for (const s of bikeParts(sport, acc)) if (!addRounded(round, s, solidMat(s), body)) addSolid(b, s, solidMat);
    b.build(body);
    round.build(body, true);
    for (const [x, front] of [[RX, false], [FX, true]] as const) {
      const wh = makeWheel(R, front ? 0.12 : 0.14, acc, 1, 5);
      wh.position.set(x, R, 0);
      wheels.push(mountWheel(root, wh, R, front));
    }
    const lampX = sport ? 1.96 : FX - 0.2;
    const lampY = sport ? 0.8 : 0.94;
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.07, 12, 8), head);
    lamp.position.set(lampX, lampY, 0);
    body.add(lamp);
    const tl = new THREE.Mesh(rbox(0.04, 0.05, 0.14), tail);
    tl.position.set(0.22, 0.98, 0);
    body.add(tl);
    headlights.push(new THREE.Vector3(lampX, lampY, 0));
    length = 2.2;
    width = 0.8;
  } else {
    const shape = cruiseShape(cfg);
    const feat = featuresOf(cfg);
    const W = shape.width;
    length = shape.len;
    width = W;
    const livery = LIVERY[kind] ?? {};
    const main = shape.bodies.reduce((a, c) => (Math.abs(area(c)) > Math.abs(area(a)) ? c : a));
    const style = BODY_STYLE[kind] ?? BODY_STYLE.coupe;
    const skin = loftBody(shape, main, style);
    const partMat: Record<Part, THREE.Material> = { paint: paintM, roof: livery.darkRoof ? darkRoofM : paintM, glass: feat.tinted ? tintedGlassM : glassM, dark: wellM };
    const wingMat = feat.carbon ? carbonM : wingM;
    const detailM = feat.carbon ? carbonDarkM : trimM;
    for (const [part, g] of skin.geometries) {
      const mesh = new THREE.Mesh(g, partMat[part]);
      mesh.castShadow = part !== "dark";
      mesh.receiveShadow = true;
      body.add(mesh);
    }
    // a rolled lip round each arch, out on the flare
    const FLARE = style.flare ?? 0.035;
    for (const w of shape.wheels) {
      const R = w.r + 0.075;
      for (const sz of [1, -1]) {
        const lip = new THREE.Mesh(new THREE.TorusGeometry(R, 0.016, 8, 32, Math.PI), paintM);
        lip.position.set(w.x, w.r, sz * (skin.halfWidth(w.x) * 0.975 + 0.6 * FLARE * skin.flareAt(w.x)));
        lip.castShadow = true;
        body.add(lip);
      }
    }
    // wings and spoilers: the strip's outlines, extruded thin and shaded smoothly
    for (const poly of feat.wing === "none" ? shape.wings : []) {
      const hw = W / 2 - 0.14;
      for (let i = 0; i < poly.length; i++) {
        const [ax, ay] = poly[i];
        const [bx, by] = poly[(i + 1) % poly.length];
        round.quad(wingMat, [ax, ay, hw], [bx, by, hw], [bx, by, -hw], [ax, ay, -hw], [by - ay, ax - bx, 0]);
      }
      const tris = THREE.ShapeUtils.triangulateShape(poly.map(([x, y]) => new THREE.Vector2(x, y)), []);
      for (const [i, j, k] of tris) {
        const P = (n: number, sz: number): V => [poly[n][0], poly[n][1], sz * hw];
        b.tri(wingMat, P(i, 1), P(j, 1), P(k, 1), [0, 0, 1]);
        b.tri(wingMat, P(i, -1), P(j, -1), P(k, -1), [0, 0, -1]);
      }
    }
    round.build(body, true);

    // twin stripes over the bonnet, roof and boot, laid on the skin
    if (feat.stripes) {
      const stripeM = std("stripe", () => new THREE.MeshPhysicalMaterial({ color: 0xececf0, roughness: 0.3, clearcoat: 1 }));
      const steps = 90;
      for (let i = 0; i < steps; i++) {
        const xa = skin.x0 + ((skin.x1 - skin.x0) * i) / steps;
        const xb = skin.x0 + ((skin.x1 - skin.x0) * (i + 1)) / steps;
        const ya = skin.topAt(xa) + 0.006;
        const yb = skin.topAt(xb) + 0.006;
        if (Math.abs(yb - ya) / (xb - xa) > 0.42 && skin.topAt((xa + xb) / 2) > shape.belt + 0.12) continue; // not over the glass
        for (const [z0, z1] of [[0.1, 0.28], [-0.28, -0.1]]) b.quad(stripeM, [xa, ya, z1], [xb, yb, z1], [xb, yb, z0], [xa, ya, z0], [0, 1, 0]);
      }
    }

    // lamps: lenses set into the nose, a light bar and clusters across the tail
    const frontXAt = (y: number) => {
      let best: number | null = null;
      for (let i = 0; i < main.length; i++) {
        const [ax, ay] = main[i];
        const [bx, by] = main[(i + 1) % main.length];
        if ((ay - y) * (by - y) > 0 || ay === by) continue;
        const x = ax + ((y - ay) / (by - ay)) * (bx - ax);
        if (best === null || x > best) best = x;
      }
      return best;
    };
    const hy = Math.min(skin.topAt(skin.x1 - 0.3) - 0.07, 0.66);
    const hx = (frontXAt(hy) ?? shape.len) - 0.2;
    const lensGeo = new THREE.SphereGeometry(1, 20, 12);
    for (const sz of [1, -1]) {
      const hz = skin.halfWidth(hx) * 0.7;
      if (feat.lamps === "popup") {
        // pop-ups folded flat into the bonnet: a painted lid with a dark seam round it, the
        // lamp just showing at its front edge
        const lx = hx - 0.05;
        const ly = skin.topAt(lx) + 0.004;
        const seam = new THREE.Mesh(rbox(0.34, 0.012, 0.3), trimM);
        seam.position.set(lx, ly, sz * hz);
        body.add(seam);
        const lid = new THREE.Mesh(rbox(0.32, 0.016, 0.28), paintM);
        lid.position.set(lx, ly + 0.004, sz * hz);
        body.add(lid);
        const lamp = new THREE.Mesh(rbox(0.02, 0.018, 0.22), head);
        lamp.position.set(lx + 0.17, ly, sz * hz);
        body.add(lamp);
        headlights.push(new THREE.Vector3(lx + 0.25, ly, sz * hz));
        continue;
      }
      const round = feat.lamps === "round";
      const lens = new THREE.Mesh(lensGeo, head);
      lens.scale.set(round ? 0.12 : 0.2, round ? 0.085 : 0.055, round ? 0.085 : 0.17);
      lens.position.set(hx + 0.08, hy, sz * hz);
      lens.rotation.y = sz * 0.35;
      body.add(lens);
      // the dark housing it sits in
      const bezel = new THREE.Mesh(lensGeo, trimM);
      bezel.scale.set(round ? 0.12 : 0.2, round ? 0.1 : 0.068, round ? 0.1 : 0.2);
      bezel.position.set(hx + 0.06, hy, sz * hz);
      bezel.rotation.y = sz * 0.35;
      body.add(bezel);
      headlights.push(new THREE.Vector3(hx + 0.2, hy, sz * hz));
    }
    // grille and splitter
    const gy = Math.max(style.clearance + 0.12, hy - 0.22);
    const gx = (frontXAt(gy) ?? shape.len) - 0.04;
    const gw = skin.halfWidth(gx) * 0.92;
    if (feat.grille !== "none") {
      const barM = detailM;
      if (feat.grille === "slat") {
        for (let i = 0; i < 5; i++) {
          const bar = new THREE.Mesh(rbox(0.04, 0.14, 0.05), barM);
          bar.position.set(gx, gy + 0.07, -gw + (gw * 2 / 4) * i);
          body.add(bar);
        }
      } else if (feat.grille === "mesh") {
        for (let i = 0; i < 4; i++) for (let j = 0; j < 3; j++) {
          const m = new THREE.Mesh(rbox(0.025, 0.025, 0.05), barM);
          m.position.set(gx, gy - 0.06 + j * 0.045, -gw + (gw * 2 / 3) * i);
          body.add(m);
        }
      } else if (feat.grille === "horse") {
        const oval = new THREE.Mesh(new THREE.CylinderGeometry(gw * 0.55, gw * 0.55, 0.06, 16), barM);
        oval.rotation.x = Math.PI / 2;
        oval.position.set(gx, gy + 0.03, 0);
        body.add(oval);
        const bar = new THREE.Mesh(rbox(0.04, gw * 1.1, 0.06), barM);
        bar.position.set(gx, gy, 0);
        body.add(bar);
      } else if (feat.grille === "kidney") {
        for (const sz of [1, -1]) {
          const k = new THREE.Mesh(rbox(0.05, 0.16, gw * 0.42), barM);
          k.position.set(gx, gy + 0.08, sz * gw * 0.55);
          body.add(k);
        }
      } else if (feat.grille === "big") {
        const mouth = new THREE.Mesh(rbox(0.05, 0.2, gw * 1.05), barM);
        mouth.position.set(gx, gy + 0.1, 0);
        body.add(mouth);
        const surround = new THREE.Mesh(rbox(0.03, 0.24, gw * 1.15), paintM);
        surround.position.set(gx - 0.015, gy + 0.12, 0);
        body.add(surround);
      } else if (feat.grille === "eggcrate") {
        for (let i = 0; i < 6; i++) for (let j = 0; j < 4; j++) {
          const c = new THREE.Mesh(rbox(0.02, 0.02, 0.05), barM);
          c.position.set(gx, gy - 0.08 + j * 0.045, -gw + (gw * 2 / 5) * i);
          body.add(c);
        }
      } else if (feat.grille === "intake") {
        const lip = new THREE.Mesh(rbox(0.06, 0.17, gw * 1.1), barM);
        lip.position.set(gx, gy + 0.085, 0);
        body.add(lip);
        const inner = new THREE.Mesh(rbox(0.02, 0.13, gw * 0.9), wellM);
        inner.position.set(gx + 0.04, gy + 0.085, 0);
        body.add(inner);
      }
    }
    // front splitter or lip under the nose
    if (feat.splitter === "lip") {
      const lip = new THREE.Mesh(rbox(0.55, 0.035, skin.halfWidth(skin.x0 + 0.3) * 1.15), detailM);
      lip.position.set(skin.x0 + 0.25, style.clearance, 0);
      body.add(lip);
    } else if (feat.splitter === "wing") {
      const wing = new THREE.Mesh(rbox(1.0, 0.05, skin.halfWidth(skin.x0 + 0.5) * 1.3), detailM);
      wing.position.set(skin.x0 + 0.5, style.clearance - 0.015, 0);
      body.add(wing);
    }
    // canards ahead of the front wheels
    if (feat.canards) {
      const fw = shape.wheels.slice().sort((a, b) => b.x - a.x)[0];
      const fx = fw.x + fw.r * 0.5;
      const fy = style.clearance + 0.14;
      for (const sz of [1, -1]) {
        const c = new THREE.Mesh(rbox(0.3, 0.07, 0.15), detailM);
        c.position.set(fx, fy, sz * (skin.halfWidth(fx) - 0.02));
        c.rotation.z = sz * -0.4;
        body.add(c);
      }
    }
    const ty = Math.min(skin.topAt(skin.x0 + 0.25) - 0.08, 0.78);
    const tx = (rearXAt(main, ty) ?? 0) - 0.005;
    const thw = skin.halfWidth(tx + 0.05);
    if (feat.tail === "quad") {
      // four round lamps, the way GT-Rs and the F40 wear them
      const disc = new THREE.CylinderGeometry(0.075, 0.075, 0.05, 20).rotateZ(Math.PI / 2);
      for (const sz of [1, -1]) {
        for (const off of [0.2, 0.46]) {
          const lamp = new THREE.Mesh(disc, tail);
          lamp.position.set(tx, ty - 0.01, sz * (thw - off));
          body.add(lamp);
          const ring = new THREE.Mesh(new THREE.TorusGeometry(0.078, 0.012, 6, 20).rotateY(Math.PI / 2), trimM);
          ring.position.set(tx - 0.02, ty - 0.01, sz * (thw - off));
          body.add(ring);
        }
      }
    } else {
      const bar = new THREE.Mesh(rbox(0.05, 0.035, thw * 1.75), tail);
      bar.position.set(tx, ty, 0);
      body.add(bar);
      for (const sz of [1, -1]) {
        const cluster = new THREE.Mesh(rbox(0.06, 0.09, 0.42), tail);
        cluster.position.set(tx + 0.01, ty - 0.02, sz * (thw - 0.27));
        body.add(cluster);
      }
    }

    // the rear wing
    const deckX = skin.x0 + 0.22;
    const deckY = skin.topAt(deckX);
    const span = skin.halfWidth(deckX) * 1.7;
    if (feat.wing === "lip" || feat.wing === "duck") {
      // a lip on the boot's edge, or a ducktail turned up from it
      const duck = feat.wing === "duck";
      const lip = new THREE.Mesh(rbox(duck ? 0.34 : 0.16, duck ? 0.05 : 0.025, span), paintM);
      lip.position.set(skin.x0 + (duck ? 0.2 : 0.1), deckY + (duck ? 0.04 : 0.015), 0);
      lip.rotation.z = duck ? -0.22 : -0.12;
      body.add(lip);
    } else if (feat.wing === "gt" || feat.wing === "tall") {
      // a full wing on two uprights, with endplates
      const tall = feat.wing === "tall";
      const lift = tall ? 0.22 : 0.3;
      const wx = skin.x0 + (tall ? 0.24 : 0.3);
      const wy = skin.topAt(wx) + lift;
      const plane = new THREE.Mesh(rbox(tall ? 0.24 : 0.34, 0.03, span * (tall ? 0.95 : 0.9)), tall ? paintM : wingMat);
      plane.position.set(wx, wy, 0);
      plane.rotation.z = 0.12;
      body.add(plane);
      for (const sz of [1, -1]) {
        const post = new THREE.Mesh(rbox(0.1, lift, 0.025), wingMat);
        post.position.set(wx + 0.02, wy - lift / 2, sz * span * 0.28);
        body.add(post);
        const plate = new THREE.Mesh(rbox(tall ? 0.26 : 0.38, 0.13, 0.012), wingMat);
        plate.position.set(wx, wy + 0.02, sz * span * (tall ? 0.475 : 0.45));
        body.add(plate);
      }
    }

    // intakes in the flanks ahead of the rear wheels (the mid-engined cars breathe there)
    if (feat.intakes) {
      const rearW = shape.wheels.reduce((a, w) => (w.x < a.x ? w : a));
      const ix = rearW.x + rearW.r + 0.38;
      for (const sz of [1, -1]) {
        const scoop = new THREE.Mesh(lensGeo, trimM);
        scoop.scale.set(0.32, 0.11, 0.05);
        scoop.position.set(ix, shape.belt - 0.12, sz * (skin.halfWidth(ix) - 0.015));
        scoop.rotation.y = sz * -0.12;
        body.add(scoop);
      }
    }
    // diffuser under the tail
    const dif = new THREE.Mesh(rbox(0.3, 0.1, thw * 1.4), feat.carbon ? carbonM : detailM);
    dif.position.set(skin.x0 + 0.17, style.clearance + 0.1, 0);
    body.add(dif);
    if (feat.diffuser === "fins") {
      for (let i = 0; i < 5; i++) {
        const fin = new THREE.Mesh(rbox(0.02, 0.14, 0.15), feat.carbon ? carbonM : detailM);
        fin.position.set(skin.x0 + 0.18 + i * 0.06, style.clearance + 0.17, -thw * 0.62 + i * 0.31);
        body.add(fin);
      }
    }

    // make-and-model lettering plates on the tail
    if (feat.badges) {
      const badgeM = std("badge", () => new THREE.MeshStandardMaterial({ color: 0xececf0, metalness: 0.3, roughness: 0.4 }));
      const plate = new THREE.Mesh(rbox(0.02, 0.05, 0.4), badgeM);
      plate.position.set(skin.x1 - 0.08, shape.belt + 0.2, 0);
      body.add(plate);
      const small = new THREE.Mesh(rbox(0.02, 0.03, 0.26), badgeM);
      small.position.set(skin.x1 - 0.08, shape.belt + 0.13, 0);
      body.add(small);
    }
    b.build(body);

    // exhaust tips: a pair at the corners, a pair in the middle, or four
    const ey = style.clearance + (feat.exhaust === "centre" ? 0.2 : 0.1);
    const pipes = feat.exhaust === "centre" ? [-0.09, 0.09] : feat.exhaust === "quad" ? [-0.55, -0.4, 0.4, 0.55] : [-0.42, 0.42];
    for (const ez of pipes) {
      tips.push(new THREE.Vector3(skin.x0 + 0.02, ey, ez));
      const tip = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.055, 0.14, 16, 1, true), chromeM);
      tip.rotation.z = Math.PI / 2;
      tip.position.set(skin.x0 + 0.06, ey, ez);
      body.add(tip);
    }

    for (const w of shape.wheels) {
      for (const s of [1, -1] as const) {
        const z0 = shape.wheelZ[0];
        const z1 = shape.wheelZ[1] - 0.04;
        const wh = makeWheel(w.r, z1 - z0, acc, s, kind === "muscle" ? 5 : kind === "rally" ? 6 : 10);
        wh.position.set(w.x, w.r, s * (z0 + z1) / 2);
        const assembly = mountWheel(root, wh, w.r, w.x > shape.len / 2);
        wheels.push(assembly);
        // the brake caliper, holding still while the wheel turns past it
        const caliper = new THREE.Mesh(rbox(0.16, 0.1, 0.07), std(`caliper${acc}`, () => new THREE.MeshStandardMaterial({ name: "brake_caliper", color: toColor(kind === "muscle" || kind === "coupe" ? [200, 30, 30] : acc), roughness: 0.4, metalness: 0.3 })));
        caliper.position.set(w.x - w.r * 0.42 * (w.x > shape.len / 2 ? -1 : 1), w.r + w.r * 0.3, s * ((z0 + z1) / 2 - s * 0.0 + (z1 - z0) * 0.12));
        root.add(caliper);
        assembly.node.attach(caliper);
      }
    }
  }

  // a soft shadow on the road under it, so it sits down even where the sun's shadow doesn't reach
  const blobMat = (contactShadow() as THREE.MeshBasicMaterial).clone();
  own.push(blobMat);
  const blob = new THREE.Mesh(new THREE.PlaneGeometry(length * 1.06, width * 1.2), blobMat);
  blob.name = "contact-shadow";
  blob.rotation.x = -Math.PI / 2;
  blob.position.set(length / 2, 0.01, 0);
  blob.renderOrder = -1;
  root.add(blob);

  root.traverse((o) => {
    if (o instanceof THREE.Mesh && o !== blob && o.material !== wellM) o.castShadow = true;
  });
  const exhausts = tips.length ? tips : exhaustTips(cfg).map(([x, y, z]) => new THREE.Vector3(x, y, z));
  const wheelbaseMid = wheels.length ? wheels.reduce((s, w) => s + w.r, 0) / wheels.length : 0.33;
  if (kind !== "formula") {
    const projectors = fitHeadlamps(body, head, headlights, length);
    if (projectors) own.push(projectors);
  }

  return {
    root,
    body,
    wheels,
    tail,
    head,
    headlights,
    exhausts: exhausts.map((position) => ({ position, direction: new THREE.Vector3(-1, 0, 0), radius: 0.045 })),
    length,
    width,
    wheelbaseMid,
    dispose() {
      root.traverse((o) => {
        if (o instanceof THREE.Mesh && ![...wheelGeo.values()].includes(o.geometry)) o.geometry.dispose();
      });
      own.forEach((m) => m.dispose());
    },
  };
}
