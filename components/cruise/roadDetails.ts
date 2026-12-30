import { streamGeometry, publishGeometry } from "./streamGeometry";
import { uploadUsed } from "../../lib/cruise/uploadRange";
import { installDecodeMaterial, syncMeshDecode } from "../../lib/cruise/meshPacking";
import type { CameraFade } from "./cameraFade";
import type { SurfaceDetail } from "./surfaceTextures";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { BufferPool } from "../../lib/cruise/streaming";
import { DECOR_RADIUS, FAMILY_TIER, SIMPLE_BEYOND, familyCapacity, type RoadsideFamily, type RoadsideProp } from "../../lib/cruise/roadsideProps";
import { JOINT_SPACING, RUMBLE_SPACING, rumbleContact } from "../../lib/cruise/roadFeel";
import { bankOf, surfaceY, type RoadPoint } from "../../lib/cruise/road";

export class RoadDetails {
  private readonly box = new THREE.BoxGeometry(1, 1, 1);
  private readonly joint = new THREE.MeshStandardMaterial({ color: 0x353739, roughness: 0.95 });
  private readonly strip = new THREE.MeshStandardMaterial({ color: 0xc8bb9a, roughness: 0.95 });
  private readonly metal = new THREE.MeshStandardMaterial({ color: 0x8c979c, roughness: 0.6, metalness: 0.5 });
  private readonly sign: THREE.MeshStandardMaterial;

  constructor(anisotropy: number, fade?: CameraFade, surface?: SurfaceDetail) {
    const canvas = document.createElement("canvas");
    canvas.width = 1024;
    canvas.height = 128;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#164b37";
    ctx.fillRect(0, 0, 1024, 128);
    ctx.fillStyle = "#f2efe1";
    ctx.font = "bold 76px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (let i = 0; i < 10; i++) ctx.fillText(String(i), i * 85 + 42.5, 64);
    ctx.font = "bold 42px sans-serif";
    ctx.fillText("km", 935, 64);
    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = anisotropy;
    this.sign = new THREE.MeshStandardMaterial({ map, roughness: 0.7, emissive: 0xffffff, emissiveMap: map, emissiveIntensity: 0.12, side: THREE.DoubleSide });
    fade?.apply(this.metal);
    fade?.apply(this.sign);
    surface?.apply(this.strip, "concrete", { scale: 1 / 0.6 });
    surface?.apply(this.metal, "metal", { scale: 1 / 0.8 });
  }

  shaderSamples(group: THREE.Group, geometry: THREE.BufferGeometry): void {
    for (const material of [this.joint, this.strip, this.metal]) {
      const mesh = new THREE.InstancedMesh(geometry, material, 1);
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      group.add(mesh);
    }
    const mesh = new THREE.Mesh(geometry, this.sign);
    mesh.frustumCulled = false;
    group.add(mesh);
  }

  build(group: THREE.Group, start: number, end: number, at: (s: number) => RoadPoint, bridge: (p: RoadPoint) => boolean): void {
    const work = this.buildSteps(group, start, end, at, bridge);
    while (!work.next().done) {}
  }

  createSlot(length: number) {
    return {
      joints: new THREE.InstancedMesh(this.box, this.joint, 6),
      strips: new THREE.InstancedMesh(this.box, this.strip, Math.ceil(length / RUMBLE_SPACING) + 1),
      frames: new THREE.InstancedMesh(this.box, this.metal, 12),
      labelMesh: new THREE.Mesh(streamGeometry(240, { position: 3, uv: 2, normal: 3 }), this.sign),
      matrix: new THREE.Matrix4(), rotation: new THREE.Quaternion(), position: new THREE.Vector3(),
      scale: new THREE.Vector3(), euler: new THREE.Euler(),
    };
  }

  *buildSteps(group: THREE.Group, start: number, end: number, at: (s: number) => RoadPoint, bridge: (p: RoadPoint) => boolean, pooled?: ReturnType<RoadDetails["createSlot"]>): Generator<void> {
    const { joints, strips, frames, matrix, rotation, position, scale, euler, labelMesh } = pooled ?? this.createSlot(end - start);
    const attrs = labelMesh.geometry.attributes;
    let vertices = 0;
    let nj = 0, nr = 0, nf = 0;
    const place = (mesh: THREE.InstancedMesh, index: number, p: RoadPoint, d: number, y: number, w: number, h: number, length: number) => {
      position.set(p.x - Math.sin(p.heading) * d - group.position.x, surfaceY(p, d) + y - group.position.y, p.z + Math.cos(p.heading) * d - group.position.z);
      euler.set(-Math.atan(p.grade), Math.PI / 2 - p.heading, Math.atan(p.bank ?? bankOf(p.curvature)), "YXZ");
      rotation.setFromEuler(euler);
      scale.set(w, h, length);
      mesh.setMatrixAt(index, matrix.compose(position, rotation, scale));
    };
    for (let s = Math.ceil(start / JOINT_SPACING) * JOINT_SPACING; s < end; s += JOINT_SPACING) {
      const p = at(s);
      if (bridge(p)) place(joints, nj++, p, 0, 0.008, (p.halfWidth ?? 4.2) * 2, 0.016, 0.12);
    }
    for (let n = Math.ceil(start / RUMBLE_SPACING); n * RUMBLE_SPACING < end; n++) {
      if (n % 32 === 0) yield;
      const p = at(n * RUMBLE_SPACING);
      const half = p.halfWidth ?? 4.2;
      const side = p.curvature > 0 ? -1 : 1;
      if (rumbleContact(p.curvature, side * (half - 0.8), half, 1.8) === 0) continue;
      place(strips, nr++, p, side * (half - 0.35), 0.014, 0.65, 0.028, 0.24);
    }
    const label = (p: RoadPoint, d: number, y: number, text: string, width: number) => {
      const angle = p.heading + Math.PI / 2;
      const dx = Math.cos(angle), dz = Math.sin(angle);
      const x = p.x - Math.sin(p.heading) * d - group.position.x;
      const z = p.z + Math.cos(p.heading) * d - group.position.z;
      const base = surfaceY(p, d) + y - group.position.y;
      const chars = text + "k";
      const cell = width / chars.length;
      for (let i = 0; i < chars.length; i++) {
        const left = -width / 2 + i * cell, right = left + cell;
        const u0 = chars[i] === "k" ? 850 / 1024 : Number(chars[i]) * 85 / 1024;
        const u1 = chars[i] === "k" ? 1 : u0 + 85 / 1024;
        for (let corner = 0; corner < 6; corner++) {
          const onRight = corner === 1 || corner === 3 || corner === 4;
          const top = corner === 2 || corner >= 4;
          const a = onRight ? right : left;
          attrs.position.setXYZ(vertices, x + dx * a, base + (top ? 0.65 : 0), z + dz * a);
          attrs.uv.setXY(vertices++, onRight ? u1 : u0, top ? 1 : 0);
        }
      }
    };
    for (let s = Math.max(1000, Math.ceil(start / 1000) * 1000); s < end; s += 1000) {
      const p = at(s);
      const d = (p.halfWidth ?? 4.2) + 3.6;
      place(frames, nf++, p, d, 0.7, 0.08, 1.4, 0.08);
      label(p, d, 1.2, String(Math.floor(s / 1000)), 1.5);
    }
    for (let s = Math.ceil(start / 1200) * 1200; s < end; s += 1200) {
      const p = at(s);
      const half = p.halfWidth ?? 4.2;
      if (half < 7.5) continue;
      for (const side of [-1, 1]) place(frames, nf++, p, side * (half + 3.6), 3.7, 0.25, 7.4, 0.3);
      place(frames, nf++, p, 0, 7.3, (half + 3.6) * 2, 0.3, 0.35);
      label(p, half * 0.5, 6.4, String(Math.floor(s / 1000)), 3.5);
    }
    joints.count = nj; strips.count = nr; frames.count = nf;
    joints.name = "expansion joints"; strips.name = "bend rumble strips"; frames.name = "distance markers and gantries";
    for (const mesh of [joints, strips, frames]) {
      if (mesh.count) { mesh.receiveShadow = true; mesh.userData.horizonOccludable = true; mesh.computeBoundingSphere(); group.add(mesh); }
      else if (!pooled) mesh.dispose();
    }
    if (vertices) {
      publishGeometry(labelMesh.geometry, vertices, 0, { pack: true, maxPositionError: 0.002, positionStep: [1 / 256, 1 / 256, 1 / 256], origin: [group.position.x, group.position.y, group.position.z] });
      const signMat = labelMesh.material as THREE.Material;
      installDecodeMaterial(signMat);
      labelMesh.onBeforeRender = (_r, _s, c, g, mat) => {
        syncMeshDecode(labelMesh, mat as THREE.Material);
        if (!(c as unknown as { userData?: { mainCamera?: boolean } }).userData?.mainCamera) return;
        const ud = labelMesh.userData as { horizonOccluded?: boolean; _drStart?: number; _drCount?: number };
        if (!ud.horizonOccluded) return;
        ud._drStart = (g as THREE.BufferGeometry).drawRange.start;
        ud._drCount = (g as THREE.BufferGeometry).drawRange.count;
        (g as THREE.BufferGeometry).setDrawRange(0, 0);
      };
      labelMesh.onAfterRender = (_r, _s, c, g) => {
        if (!(c as unknown as { userData?: { mainCamera?: boolean } }).userData?.mainCamera) return;
        const ud = labelMesh.userData as { horizonOccluded?: boolean; _drStart?: number; _drCount?: number };
        if (ud._drCount === undefined) return;
        (g as THREE.BufferGeometry).setDrawRange(ud._drStart ?? 0, ud._drCount);
        ud._drCount = undefined;
      };
      labelMesh.name = "kilometre signs";
      labelMesh.userData.horizonOccludable = true;
      (labelMesh.userData as { _horizonHooked?: boolean })._horizonHooked = true;
      group.add(labelMesh);
    } else if (!pooled) labelMesh.geometry.dispose();
  }

  dispose(): void {
    this.box.dispose();
    this.joint.dispose(); this.strip.dispose(); this.metal.dispose();
    this.sign.map?.dispose(); this.sign.dispose();
  }
}

/** One chunk's share of a family, with every instance kept aside so only those in reach are drawn. */
export interface DecorBatch {
  family: RoadsideFamily;
  /** Ascending. */
  stations: number[];
  matrices: Float32Array;
  colors: Float32Array;
  near: THREE.InstancedMesh;
  /** The simpler shapes; a fixture's batch has none, and its visibility is not ours to set. */
  far?: THREE.InstancedMesh;
  /** Fixture instances at the front of `near`, always drawn. */
  base: number;
  /** What is in the buffers now: drawn from `lo` to `hi`, in the full shape from `nearLo` to `nearHi`. */
  lo: number;
  nearLo: number;
  nearHi: number;
  hi: number;
}

export function decorBatch(family: RoadsideFamily, stations: number[], matrices: Float32Array, colors: Float32Array, near: THREE.InstancedMesh, far?: THREE.InstancedMesh, base = 0): DecorBatch {
  return { family, stations, matrices, colors, near, far, base, lo: -1, nearLo: -1, nearHi: -1, hi: -1 };
}

/** Copies the kept instances `from`..`to` into a mesh's slots from `at`; returns the next free slot. */
function copyInstances(batch: DecorBatch, from: number, to: number, mesh: THREE.InstancedMesh, at: number): number {
  const matrices = mesh.instanceMatrix.array, colors = mesh.instanceColor!.array;
  for (let i = from; i < to; i++, at++) {
    for (let k = 0; k < 16; k++) matrices[at * 16 + k] = batch.matrices[i * 16 + k];
    for (let k = 0; k < 3; k++) colors[at * 3 + k] = batch.colors[i * 3 + k];
  }
  return at;
}

function commit(mesh: THREE.InstancedMesh, count: number): void {
  mesh.count = count;
  uploadUsed(mesh.instanceMatrix, count);
  uploadUsed(mesh.instanceColor!, count);
}

/**
 * Draws the instances within the tier's reach of the car's station, ahead and behind, in the
 * simpler shape past `SIMPLE_BEYOND`. Buffers are rewritten only when that set changes. Allocates nothing.
 */
export function showDecor(batches: readonly DecorBatch[], carS: number, tier: number): void {
  for (const batch of batches) {
    const { stations, near, far } = batch;
    const on = tier >= FAMILY_TIER[batch.family];
    const reach = DECOR_RADIUS[tier];
    let lo = 0;
    if (on) while (lo < stations.length && stations[lo] < carS - reach) lo++;
    let hi = lo;
    if (on) while (hi < stations.length && stations[hi] <= carS + reach) hi++;
    let nearLo = lo, nearHi = hi;
    if (far) {
      while (nearLo < hi && stations[nearLo] < carS - SIMPLE_BEYOND) nearLo++;
      nearHi = nearLo;
      while (nearHi < hi && stations[nearHi] <= carS + SIMPLE_BEYOND) nearHi++;
    }
    if (lo !== batch.lo || nearLo !== batch.nearLo || nearHi !== batch.nearHi || hi !== batch.hi) {
      batch.lo = lo; batch.nearLo = nearLo; batch.nearHi = nearHi; batch.hi = hi;
      commit(near, copyInstances(batch, nearLo, nearHi, near, batch.base));
      if (far) commit(far, copyInstances(batch, nearHi, hi, far, copyInstances(batch, lo, nearLo, far, 0)));
    }
    // set every time: the chunk's own distance rule shows all its meshes again
    if (far) {
      near.visible = near.count > 0;
      far.visible = far.count > 0;
    }
  }
}

/** Writes a prop into a slot of an instanced mesh whose chunk stands at `origin`. */
export function propWriter(origin: THREE.Vector3): (mesh: THREE.InstancedMesh, index: number, prop: RoadsideProp) => void {
  const matrix = new THREE.Matrix4();
  const lay = new THREE.Quaternion();
  const spin = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const position = new THREE.Vector3();
  const scale = new THREE.Vector3();
  const euler = new THREE.Euler();
  const color = new THREE.Color();
  return (mesh, index, prop) => {
    position.set(prop.x - origin.x, prop.y - origin.y, prop.z - origin.z);
    lay.setFromEuler(euler.set(prop.pitch, prop.yaw, prop.roll, "YXZ")).multiply(spin.setFromAxisAngle(up, prop.spin));
    mesh.setMatrixAt(index, matrix.compose(position, lay, scale.set(prop.scale, prop.height, prop.scale)));
    mesh.setColorAt(index, color.setRGB(...prop.color));
  };
}

type DecorKind = "stones" | "grates";
const DECOR_NAME: Record<DecorKind, string> = { stones: "verge stones", grates: "drainage grates" };
/** Idle batches kept per family: a few more than the road pieces alive at once. */
const DECOR_POOL = 24;

function stoneGeometry(): THREE.BufferGeometry {
  const stone = (radius: number, x: number, z: number, turn: number) =>
    new THREE.DodecahedronGeometry(radius, 0).scale(1, 0.62, 0.85).rotateY(turn).translate(x, radius * 0.18, z);
  const parts = [stone(0.27, 0, -0.12, 0.3), stone(0.18, 0.23, 0.25, 1.4), stone(0.13, -0.24, 0.27, 2.2)];
  const merged = mergeGeometries(parts);
  parts.forEach((part) => part.dispose());
  return merged;
}

function grateGeometry(): THREE.BufferGeometry {
  const box = (w: number, x: number, z: number, d: number) => new THREE.BoxGeometry(w, 0.035, d).translate(x, 0.018, z);
  const parts = [box(0.05, -0.185, 0, 0.8), box(0.05, 0.185, 0, 0.8), ...[-0.375, -0.225, -0.075, 0.075, 0.225, 0.375].map((z) => box(0.32, 0, z, 0.05))];
  const merged = mergeGeometries(parts);
  parts.forEach((part) => part.dispose());
  return merged;
}

interface DecorBuffers {
  kind: DecorKind;
  near: THREE.InstancedMesh;
  far: THREE.InstancedMesh;
  matrices: Float32Array;
  colors: Float32Array;
}

/** The small things along the verge: two families, each one shared shape and material, in pooled batches. */
export class RoadsideDecor {
  /** Batches ever made (the rest of the time they are reused). */
  created = 0;
  private readonly materials: Record<DecorKind, THREE.MeshStandardMaterial> = {
    stones: new THREE.MeshStandardMaterial({ color: 0x8d877b, roughness: 1, flatShading: true }),
    grates: new THREE.MeshStandardMaterial({ color: 0x4b4f50, roughness: 0.7, metalness: 0.45 }),
  };
  private readonly near: Record<DecorKind, THREE.BufferGeometry> = { stones: stoneGeometry(), grates: grateGeometry() };
  private readonly far: Record<DecorKind, THREE.BufferGeometry> = {
    stones: new THREE.TetrahedronGeometry(0.4, 0).scale(1, 0.55, 1).translate(0, 0.05, 0),
    grates: new THREE.BoxGeometry(0.42, 0.035, 0.8).translate(0, 0.018, 0),
  };
  private readonly pools: Record<DecorKind, BufferPool<DecorBuffers>> = { stones: this.pool("stones"), grates: this.pool("grates") };
  private readonly lent = new Map<THREE.InstancedMesh, DecorBuffers>();

  constructor() {
    this.pools.stones.prewarm();
    this.pools.grates.prewarm();
    for (const geometry of Object.values(this.far)) geometry.userData.simple = true;
  }

  get pooled(): number { return this.pools.stones.size + this.pools.grates.size; }

  private pool(kind: DecorKind): BufferPool<DecorBuffers> {
    const capacity = familyCapacity(kind, 100);
    const make = (geometry: THREE.BufferGeometry, name: string) => {
      const mesh = new THREE.InstancedMesh(geometry, this.materials[kind], capacity);
      mesh.name = name;
      mesh.receiveShadow = true;
      mesh.setColorAt(0, new THREE.Color(1, 1, 1));
      return mesh;
    };
    return new BufferPool<DecorBuffers>(() => {
      this.created++;
      return {
        kind,
        near: make(this.near[kind], DECOR_NAME[kind]),
        far: make(this.far[kind], `distant ${DECOR_NAME[kind]}`),
        matrices: new Float32Array(capacity * 16),
        colors: new Float32Array(capacity * 3),
      };
    }, ({ near, far }) => { near.dispose(); far.dispose(); }, DECOR_POOL);
  }

  /** Fills and adds this stretch's batches, hidden until `showDecor`. Props arrive in station order. */
  build(group: THREE.Group, start: number, end: number, props: readonly RoadsideProp[], write = propWriter(group.position)): DecorBatch[] {
    const batches: DecorBatch[] = [];
    for (const kind of ["stones", "grates"] as const) {
      const mine = props.filter((p) => p.family === kind && p.s >= start && p.s < end);
      if (!mine.length) continue;
      const buffers = this.pools[kind].acquire();
      const { near, far, matrices, colors } = buffers;
      mine.length = Math.min(mine.length, near.instanceMatrix.count);
      mine.forEach((prop, i) => write(near, i, prop));
      matrices.set(near.instanceMatrix.array);
      colors.set(near.instanceColor!.array);
      // bounds cover the whole stretch, whichever instances are drawn
      near.count = mine.length;
      near.computeBoundingSphere();
      near.boundingSphere!.radius += 0.5;
      (far.boundingSphere ??= new THREE.Sphere()).copy(near.boundingSphere!);
      near.count = far.count = 0;
      near.visible = far.visible = false;
      near.userData.horizonOccludable = true;
      far.userData.horizonOccludable = true;
      group.add(near, far);
      this.lent.set(near, buffers);
      batches.push(decorBatch(kind, mine.map((p) => p.s), matrices, colors, near, far));
    }
    return batches;
  }

  /** Takes a stretch's batches back for reuse (fixture batches are the chunk's own to free). */
  release(batches: readonly DecorBatch[]): void {
    for (const batch of batches) {
      const buffers = this.lent.get(batch.near);
      if (!buffers) continue;
      this.lent.delete(batch.near);
      buffers.near.removeFromParent();
      buffers.far.removeFromParent();
      this.pools[batch.family as DecorKind].release(buffers);
    }
  }

  shaderSamples(group: THREE.Group, geometry: THREE.BufferGeometry): void {
    for (const material of Object.values(this.materials)) {
      const mesh = new THREE.InstancedMesh(geometry, material, 1);
      mesh.setColorAt(0, new THREE.Color(1, 1, 1));
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      group.add(mesh);
    }
  }

  dispose(): void {
    for (const buffers of this.lent.values()) {
      buffers.near.removeFromParent();
      buffers.far.removeFromParent();
      this.pools[buffers.kind].release(buffers);
    }
    this.lent.clear();
    this.pools.stones.dispose();
    this.pools.grates.dispose();
    for (const kind of ["stones", "grates"] as const) {
      this.near[kind].dispose();
      this.far[kind].dispose();
      this.materials[kind].dispose();
    }
  }
}
