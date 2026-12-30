import * as THREE from "three";
import { createCover, stepCover, type CarDetailPreset, type LodCover } from "../../lib/cruise/carDetail";
import { vertex } from "./carCavity";
import type { CarModel } from "./carModel";
import { CAR_COVER_UNIFORM, setCarDetail, surfaceOf } from "./carSurfaces";

/** Which share of the screen a part's pixels belong to; read by the car shaders as `carLodClass`. */
export const LOD_ALWAYS = 0;
export const LOD_DETAIL = 1;
export const LOD_FULL = 2;
export const LOD_SIMPLE = 3;

/** Parts no bigger than this are small hardware, m. */
const SMALL_PART = 0.12;
/** The simplified geometry welds corners within this share of the car's length: about a pixel when it takes over. */
const CELL_SHARE = 1 / 110;

/**
 * A lighter copy of a geometry: corners that share a cell of space are welded and the triangles
 * that close up are dropped. Returns null when that saves too little or would move the outline.
 */
export function simplifyGeometry(source: THREE.BufferGeometry, cell: number): THREE.BufferGeometry | null {
  const position = source.getAttribute("position");
  if (!position || Object.keys(source.morphAttributes).length) return null;
  const count = position.count;
  const index = source.getIndex();
  const total = index?.count ?? count;
  const p = new THREE.Vector3();
  const cells = new Map<string, number>();
  /** The corner that stands for each cell. */
  const corner: number[] = [];
  const cellOf = new Int32Array(count);
  const outputOf = new Int32Array(count);
  const outputs = new Map<string, number>();
  // corners that sit apart in the atlas, or are painted apart, stay apart
  const seams = Object.entries(source.attributes).flatMap(([name, attribute]) =>
    name.startsWith("uv") ? [{ attribute, bins: 256 }] : name.startsWith("color") ? [{ attribute, bins: 32 }] : [],
  );
  /** The source vertex each output vertex takes its shading from, and the one it takes its place from. */
  const own: number[] = [];
  const place: number[] = [];
  const normal = source.getAttribute("normal");
  const before = new THREE.Box3();
  for (let i = 0; i < count; i++) {
    vertex(source, i, p);
    before.expandByPoint(p);
    const key = `${Math.floor(p.x / cell)},${Math.floor(p.y / cell)},${Math.floor(p.z / cell)}`;
    let at = cells.get(key);
    if (at === undefined) {
      cells.set(key, (at = corner.length));
      corner.push(i);
    }
    cellOf[i] = at;
    // faces looking different ways keep their own shading, at the same place
    const facing = normal ? (normal.getX(i) < 0 ? 1 : 0) | (normal.getY(i) < 0 ? 2 : 0) | (normal.getZ(i) < 0 ? 4 : 0) : 0;
    let shade = `${at * 8 + facing}`;
    for (const { attribute, bins } of seams) {
      for (let k = 0; k < attribute.itemSize; k++) shade += `,${Math.floor(attribute.getComponent(i, k) * bins)}`;
    }
    let out = outputs.get(shade);
    if (out === undefined) {
      outputs.set(shade, (out = own.length));
      own.push(i);
      place.push(corner[at]);
    }
    outputOf[i] = out;
  }
  const groups = source.groups.length ? source.groups : [{ start: 0, count: total, materialIndex: 0 }];
  const kept: number[] = [];
  const result = new THREE.BufferGeometry();
  const after = new THREE.Box3();
  for (const group of groups) {
    const start = kept.length;
    const end = Math.min(total, group.start + group.count);
    for (let i = group.start; i + 2 < end; i += 3) {
      const a = index ? index.getX(i) : i;
      const b = index ? index.getX(i + 1) : i + 1;
      const c = index ? index.getX(i + 2) : i + 2;
      if (cellOf[a] === cellOf[b] || cellOf[b] === cellOf[c] || cellOf[c] === cellOf[a]) continue;
      for (const v of [a, b, c]) {
        kept.push(outputOf[v]);
        after.expandByPoint(vertex(source, corner[cellOf[v]], p));
      }
    }
    if (source.groups.length) result.addGroup(start, kept.length - start, group.materialIndex);
  }
  if (!kept.length || kept.length > total * 0.7) return null;
  for (const k of ["x", "y", "z"] as const) {
    if (Math.abs(after.min[k] - before.min[k]) > cell * 2 || Math.abs(after.max[k] - before.max[k]) > cell * 2) return null;
  }
  for (const [name, attribute] of Object.entries(source.attributes)) {
    const data = attribute instanceof THREE.InterleavedBufferAttribute ? attribute.data.array : attribute.array;
    const size = attribute.itemSize;
    const Store = data.constructor as new (length: number) => THREE.TypedArray;
    const copy = new THREE.BufferAttribute(new Store(own.length * size), size, attribute.normalized);
    const from = name === "position" ? place : own;
    for (let i = 0; i < from.length; i++) {
      for (let k = 0; k < size; k++) copy.setComponent(i, k, attribute.getComponent(from[i], k));
    }
    result.setAttribute(name, copy);
  }
  result.setIndex(kept);
  if (source.userData.meshDecode) result.userData.meshDecode = source.userData.meshDecode;
  return result;
}

function setClass(geometry: THREE.BufferGeometry, value: number): void {
  const count = geometry.getAttribute("position").count;
  let attribute = geometry.getAttribute("carLodClass") as THREE.BufferAttribute | undefined;
  if (!attribute) geometry.setAttribute("carLodClass", (attribute = new THREE.BufferAttribute(new Uint8Array(count), 1)));
  (attribute.array as Uint8Array).fill(value);
  attribute.needsUpdate = true;
}

const materialsOf = (mesh: THREE.Mesh) => (Array.isArray(mesh.material) ? mesh.material : [mesh.material]);

/**
 * A car's near, medium and far looks, built once when it is mounted. Small hardware (and the
 * cabin, when no glass shows it) goes first; then everything else changes to simplified geometry.
 * Lamps and whatever can't be simplified safely stay as they are. Each change is dithered.
 */
export class CarLod {
  readonly detail: THREE.Mesh[] = [];
  readonly full: THREE.Mesh[] = [];
  readonly simple: THREE.Mesh[] = [];
  readonly cover: LodCover = createCover();
  private readonly shadows: boolean[] = [];
  private readonly owned = new Set<THREE.BufferGeometry>();

  constructor(car: CarModel) {
    const lamps = new Set<THREE.Material>([car.head, car.tail, ...(car.reverseLenses ?? [])]);
    const inWheel = new Set<THREE.Object3D>();
    for (const wheel of car.wheels) wheel.node.traverse((o) => inWheel.add(o));
    const meshes: THREE.Mesh[] = [];
    let openGlass = false;
    car.root.updateWorldMatrix(true, true);
    car.root.traverse((o) => {
      if (!(o instanceof THREE.Mesh) || !materialsOf(o).every((m) => m instanceof THREE.MeshStandardMaterial)) return;
      meshes.push(o);
      for (const m of materialsOf(o) as THREE.MeshStandardMaterial[]) {
        if (m.transparent && surfaceOf(m, o.name) === "glass") openGlass = true;
      }
    });

    // one class for each geometry, the most careful that any mesh using it asks for
    const rank = [2, 0, 1];
    const classes = new Map<THREE.BufferGeometry, number>();
    const size = new THREE.Vector3();
    const p = new THREE.Vector3();
    const box = new THREE.Box3();
    for (const mesh of meshes) {
      const surfaces = (materialsOf(mesh) as THREE.MeshStandardMaterial[]).map((m) => (lamps.has(m) ? "lens" : surfaceOf(m, mesh.name)));
      let value = LOD_FULL;
      if (surfaces.includes("lens")) value = LOD_ALWAYS;
      else if (surfaces.every((s) => s === "brake" || (s === "interior" && !openGlass))) value = LOD_DETAIL;
      else if (!inWheel.has(mesh)) {
        box.makeEmpty();
        const count = mesh.geometry.getAttribute("position").count;
        for (let i = 0; i < count; i++) box.expandByPoint(vertex(mesh.geometry, i, p).applyMatrix4(mesh.matrixWorld));
        box.getSize(size);
        if (Math.max(size.x, size.y, size.z) < SMALL_PART) value = LOD_DETAIL;
      }
      const held = classes.get(mesh.geometry);
      if (held === undefined || rank[value] > rank[held]) classes.set(mesh.geometry, value);
    }

    const simplified = new Map<THREE.BufferGeometry, THREE.BufferGeometry | null>();
    const scale = new THREE.Vector3();
    for (const mesh of meshes) {
      let value = classes.get(mesh.geometry)!;
      if (value === LOD_FULL) {
        let lighter = simplified.get(mesh.geometry);
        if (lighter === undefined) {
          mesh.getWorldScale(scale);
          const unit = Math.max(Math.abs(scale.x), Math.abs(scale.y), Math.abs(scale.z)) || 1;
          lighter = simplifyGeometry(mesh.geometry, (car.length * CELL_SHARE) / unit);
          simplified.set(mesh.geometry, lighter);
          if (lighter) {
            this.owned.add(lighter);
            setClass(lighter, LOD_SIMPLE);
          }
        }
        if (lighter) {
          const copy = new THREE.Mesh(lighter, mesh.material);
          copy.name = mesh.name;
          copy.position.copy(mesh.position);
          copy.quaternion.copy(mesh.quaternion);
          copy.scale.copy(mesh.scale);
          copy.renderOrder = mesh.renderOrder;
          copy.layers.mask = mesh.layers.mask;
          copy.receiveShadow = mesh.receiveShadow;
          copy.customDepthMaterial = mesh.customDepthMaterial;
          // puts the packed positions' scale back before each draw, as for the full mesh
          copy.onBeforeRender = mesh.onBeforeRender;
          copy.visible = false;
          mesh.parent!.add(copy);
          this.full.push(mesh);
          this.simple.push(copy);
          this.shadows.push(mesh.castShadow);
        } else value = LOD_ALWAYS;
      } else if (value === LOD_DETAIL) this.detail.push(mesh);
      setClass(mesh.geometry, value);
    }
    CAR_COVER_UNIFORM.value.set(1, 1);
  }

  /** Once a frame, with the car's projected length. Allocates nothing. */
  update(pixels: number, dt: number, preset: CarDetailPreset): void {
    const cover = stepCover(this.cover, pixels, dt, preset.thresholds);
    CAR_COVER_UNIFORM.value.set(cover.detail, cover.full);
    setCarDetail(preset, cover.full);
    for (let i = 0; i < this.detail.length; i++) this.detail[i].visible = cover.detail > 0;
    for (let i = 0; i < this.full.length; i++) {
      this.full[i].visible = cover.full > 0;
      this.simple[i].visible = cover.full < 1;
      // the full mesh throws the shadow until it is gone altogether
      this.simple[i].castShadow = this.shadows[i] && cover.full <= 0;
    }
  }

  /** Takes the simplified copies out and frees them; the car's own geometry is the car's to free. */
  dispose(): void {
    for (const mesh of this.simple) mesh.removeFromParent();
    this.owned.forEach((g) => g.dispose());
    this.owned.clear();
  }
}
