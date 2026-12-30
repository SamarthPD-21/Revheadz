import { ContactMask, contactRadius, farCavity, fineAmbient, horizonPad, skyVisibility } from "../../lib/cruise/ambientBake";
import { carryDecode } from "./groundDecode";
import { streamGeometry, restoreStreamGeometry, publishGeometry, publishInstances, publishTriangles } from "./streamGeometry";
import { installDecodeMaterial, measureAttributeBytes, packedColorsAttribute, packedNormalsAttribute, packedPositionsAttribute, quantizePositionsFixedStep, syncMeshDecode, type DecodeUniform } from "../../lib/cruise/meshPacking";
import { grassTuft, meadowDetail } from "./grass";
import { CameraFade } from "./cameraFade";
import { RoadDetails, RoadsideDecor, decorBatch, propWriter, showDecor, type DecorBatch } from "./roadDetails";
import { DECOR_RADIUS, decorTier, familyCapacity, roadsideSteps, weathering, type RoadsideSite } from "../../lib/cruise/roadsideProps";
import type { Tier } from "../../lib/cruise/graphicsQuality";
import { LakeWater } from "./water";
import { RoadReflection } from "./roadReflection";
import { applyPlanar, PlanarUniforms, REFLECTION_LAYER } from "./planarReflection";
import { applyShadowFilter, type ShadowFilterConfig } from "./shadowFilter";
import { roadSurfaceAt } from "../../lib/cruise/roadFeel";
import { AcousticChunk, type AcousticSample } from "../../lib/cruise/acoustics";
import * as THREE from "three";
import { SEASONS, type Season } from "../../lib/cruise/seasons";
import { FOLIAGE_GLSL, NOON_SUN_INTENSITY } from "../../lib/cruise/foliage";
import { treeGeometry, treeMaterial, treeShape, type Tree } from "./trees";
import { barrierMaterial } from "./barrierMaterials";
import { ALBEDO_HEIGHT, ALBEDO_WIDTH, SurfaceDetail, detailTier } from "./surfaceTextures";
import { PARALLAX_DECLARATIONS, TERRAIN_RELIEF } from "./surfaceParallax";
import { cobbleAt } from "../../lib/cruise/surfaceRelief";
import { SURFACE_BLOCK, SURFACE_DECLARATIONS, SURFACE_NORMAL, SURFACE_ROUGHNESS } from "./surfaceTextures";
import { SURFACE_TIERS, surfaceTier } from "../../lib/cruise/surfaceNoise";
import { IMPOSTOR_SIZE, impostorMaterial, sceneryLod, sceneryTexture, sceneryTransition } from "./impostors";
import { PlantSectors, PlantSlab, type PlantCull, type SlabCell } from "../../lib/cruise/plantSlab";
import { drawnCount, selectPlantBatches, packPlantBatches, type BatchStats, type PlantBatch, type PlantSelection } from "../../lib/cruise/plantBatches";
import type { GraphicsDiagnostics } from "../../lib/cruise/graphicsDiagnostics";
import type { ViewMasks } from "../../lib/cruise/visibility";
import { aheadCost, BufferPool, runSlice, SCENERY_CELL, SCENERY_LOOKAHEAD, streamBudget, StreamMotion, UNDERFOOT } from "../../lib/cruise/streaming";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { gradientNoise, hash2, mulberry32, smoothstep } from "../../lib/cruise/noise";
import { barrierAt, Barriers } from "../../lib/cruise/barriers";
import type { Progress } from "../../lib/cruise/progress";
import { HIGHWAY_HALF, ROAD_HALF, ROAD_SECTION, STEP, WATER_Y, highwayAt, rightOf, roadHalfAt, surfaceY, type RoadPoint } from "../../lib/cruise/road";
import { abutmentBlend, bridgeAt, bridgeClearance, vergeSection, vergeHeight } from "../../lib/cruise/verge";
import { GroundProbe, GRID_M } from "../../lib/cruise/ground";
import { Landscape, RoadDistance, WILD_M, TERRAIN_VERSION, roadsideClearance } from "../../lib/cruise/terrain";
import { tileJob, type TileData, type TileJob } from "../../lib/cruise/tileJob";
import { TileQueue } from "../../lib/cruise/tileQueue";
import type { FarRequest, TileResponse, WorkerResponse } from "../../lib/cruise/tileWorker";
import { lin, sampleFarPoint, sampleHaloRow, sampleTileRow, tileHeight, createHeightBlocks, fillHeightBlocksFromGrid, finishHeightBlocks, addHeightSample, type HeightBlocks } from "../../lib/cruise/tileSample";
import { crownFor, readyPlants, shadeBase, type PlantBand } from "../../lib/cruise/plantPrep";
import { createInstanceBounds, refreshInstanceBounds, type InstanceBounds } from "../../lib/cruise/instanceBounds";
import { VIEW_KEY_SIZE, viewChanged } from "../../lib/cruise/visibility";
import { createHorizon, ensureHorizon, clearHorizon, invalidateHorizon, horizonNeedsReset, insertOccluder, occluderFromAABB, queryOcclusion, horizonBinsForTier, type OccluderBlock, type OcclusionQuery } from "../../lib/cruise/horizon";
import { FogTerrain, FOG_GRID } from "../../lib/cruise/heightFog";

/** Near ground comes in square tiles this wide, m, with this many quads a side (4 m apart). */
const TILE = 160;
const RES = TILE / GRID_M;
/** The far ground: a coarse lattice out to the horizon, centred on the camera. */
const FAR_STEP = 50;
/** The furthest the far ground ever reaches, in lattice steps either way. */
const FAR_MAX = 110;
/** Far lattice points kept (a few screens' worth); past that the cache starts again. */
const FAR_SLOTS = (FAR_MAX * 2 + 1) ** 2 * 2;
const farKey = (gx: number, gz: number) => (gx + 100000) * 200003 + (gz + 100000);
function hideHorizonOccluded(this: THREE.Object3D, _r: THREE.WebGLRenderer, _s: THREE.Scene, cam: THREE.Camera, geo: THREE.BufferGeometry): void {
  if (!(cam.userData as { mainCamera?: boolean } | undefined)?.mainCamera) return;
  const ud = this.userData as { horizonOccluded?: boolean; _drStart?: number; _drCount?: number; _savedCount?: number };
  if (!ud.horizonOccluded) return;
  const inst = this as unknown as { isInstancedMesh?: boolean; count?: number };
  if (inst.isInstancedMesh) {
    ud._savedCount = inst.count ?? 0;
    inst.count = 0;
    return;
  }
  ud._drStart = geo.drawRange.start;
  ud._drCount = geo.drawRange.count;
  geo.setDrawRange(0, 0);
}
function restoreHorizonOccluded(this: THREE.Object3D, _r: THREE.WebGLRenderer, _s: THREE.Scene, cam: THREE.Camera, geo: THREE.BufferGeometry): void {
  if (!(cam.userData as { mainCamera?: boolean } | undefined)?.mainCamera) return;
  const ud = this.userData as { horizonOccluded?: boolean; _drStart?: number; _drCount?: number; _savedCount?: number };
  const inst = this as unknown as { isInstancedMesh?: boolean; count?: number };
  if (ud._savedCount !== undefined) {
    inst.count = ud._savedCount;
    ud._savedCount = undefined;
    return;
  }
  if (ud._drCount === undefined) return;
  geo.setDrawRange(ud._drStart ?? 0, ud._drCount);
  ud._drCount = undefined;
}
/** How long the tile worker may sit on work (its first load included) before the main thread takes over. */
export const WORKER_STALL_MS = 5000;

/** How far the world is built out, and how thickly it's planted (the graphics settings). */
export interface Range {
  /** Tiles of detailed ground kept round the camera (a circle this many tiles across, either way). */
  ring: number;
  /** Trees grow only on tiles this close. */
  trees: number;
  /** Grass only this close (0: none). */
  grass: number;
  /** The far ground's reach, in 50 m lattice steps either way. */
  far: number;
  /** Share of the plants drawn (thinned evenly). */
  density: number;
}

export const RANGES = {
  near: { ring: 3, trees: 2, grass: 1.2, far: 44, density: 1 },
  medium: { ring: 4, trees: 3, grass: 1.6, far: 64, density: 1 },
  far: { ring: 5, trees: 4, grass: 2, far: 84, density: 1 },
  extreme: { ring: 7, trees: 5, grass: 2.4, far: FAR_MAX, density: 1 },
} satisfies Record<string, Range>;
// One staging tile beyond the entire retention disc.
function tileCapacity(ring: number): number {
  let count = 1;
  for (let x = -ring - 1; x <= ring + 1; x++)
    for (let z = -ring - 1; z <= ring + 1; z++)
      if (Math.hypot(x, z) <= ring + 1.2) count++;
  return count;
}

/** A plant cell this far outside a tile has no contact mark reaching into it (half a cell and the widest mark), m. */
const CONTACT_MARGIN = SCENERY_CELL / 2 + 16;

/** Road meshes are built 50 samples (100 m) at a time. */
const CHUNK = 50;

const beamProfiles = {
  steel: [[0.06, 0.46], [0, 0.52], [0.05, 0.6], [0, 0.68], [0.06, 0.74]],
  jersey: [[0.32, 0], [0.32, 0.2], [0.12, 0.58], [0.12, 0.95], [-0.12, 0.95], [-0.12, 0.58], [-0.32, 0.2], [-0.32, 0]],
  stone: [[0.22, 0], [0.2, 0.75], [-0.2, 0.75], [-0.22, 0]],
  timber: [[0.08, 0.44], [0.08, 0.7], [-0.08, 0.7], [-0.08, 0.44]],
};

function tileOffsets(ring: number) {
  const offsets = [];
  for (let z = -ring; z <= ring; z++) for (let x = -ring; x <= ring; x++) {
    const d = Math.hypot(x, z);
    if (d <= ring + 0.5) offsets.push({ dx: x, dz: z, distance: d, x: NaN, z: NaN, key: "", cost: d });
  }
  return offsets.sort((a, b) => a.distance - b.distance);
}
/** One dash and gap of the centre line, m (the road texture's length). */
const DASH_PERIOD = 12;

function paintRoadMarkings(ctx: CanvasRenderingContext2D, width: number, height: number, solid: boolean, highway: boolean): void {
  const edge = 0.1 + 0.8 * (0.42 / (2 * ROAD_HALF));
  const dash = height * (4.5 / DASH_PERIOD);
  ctx.fillRect(width * edge - 5, 0, 10, height);
  ctx.fillRect(width * (1 - edge) - 5, 0, 10, height);
  ctx.fillRect(width * 0.5 - 5, 0, 10, solid || highway ? height : dash);
  if (highway) {
    for (const lane of [0.3, 0.7]) ctx.fillRect(width * lane - 2.5, 0, 5, dash);
  }
}

export function roadMarkingMask(anisotropy: number, solid: boolean, highway: boolean): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 128;
  const ctx = canvas.getContext("2d", { alpha: false })!;
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#fff";
  paintRoadMarkings(ctx, canvas.width, canvas.height, solid, highway);
  const mask = new THREE.CanvasTexture(canvas);
  mask.anisotropy = Math.min(4, anisotropy);
  mask.wrapT = THREE.RepeatWrapping;
  return mask;
}

const SECTION = ROAD_SECTION;
const PLAIN_LOD = sceneryLod(false);
const DETAILED_LOD = sceneryLod(true);

type TreeKind = "pine" | "broad" | "bush" | "rock" | "grass" | "flower";

export const PLANT_RADIUS: Record<TreeKind, number> = { pine: 4, broad: 5, bush: 2.25, rock: 1.8, grass: 0.6, flower: 0.4 };
const KINDS: TreeKind[] = ["pine", "broad", "bush", "rock", "grass", "flower"];
/** How close new road has to come to built ground to make it rebuild (the road's verge and banks), m. */
const REACH = 180;
/** Instances per kind, at most. */
const CAP: Record<TreeKind, number> = { pine: 18000, broad: 18000, bush: 12000, rock: 12000, grass: 16000, flower: 1600 };

export type { TileData };

interface Tile {
  ix: number;
  iz: number;
  mesh: THREE.Mesh;
  /** Per kind: x, y, z, yaw, scale, r, g, b for each plant or rock. */
  plants: Record<TreeKind, number[]>;
  /** The same, ready to copy straight into the instanced meshes: 16-float matrices and linear colours. */
  ready?: Record<TreeKind, PlantBand[]>;
  bounds: HeightBlocks;
}

/** Lays the road's colour and markings: the generated base once it is ready, flat gravel and asphalt until then. */
function paintRoad(x: CanvasRenderingContext2D, base: Uint8ClampedArray | null, solid: boolean, highway: boolean): void {
  const W = ALBEDO_WIDTH;
  const H = ALBEDO_HEIGHT;
  if (base) {
    const image = x.createImageData(W, H);
    // the canvas is flipped on upload, so its top row is the last of the base
    for (let y = 0; y < H; y++) image.data.set(base.subarray((H - 1 - y) * W * 4, (H - y) * W * 4), y * W * 4);
    x.putImageData(image, 0, 0);
  } else {
    x.fillStyle = "#5b5447";
    x.fillRect(0, 0, W, H);
    x.fillStyle = "#38393d";
    x.fillRect(W * 0.1, 0, W * 0.8, H);
  }
  x.fillStyle = "rgba(235,235,228,0.92)";
  paintRoadMarkings(x, W, H, solid, highway);
}

/** The road's surface; `solid`: an unbroken centre line (no overtaking), as painted through bends. */
function roadTexture(solid = false, highway = false): { texture: THREE.CanvasTexture; repaint: (base: Uint8ClampedArray) => void } {
  const c = document.createElement("canvas");
  c.width = ALBEDO_WIDTH;
  c.height = ALBEDO_HEIGHT;
  const x = c.getContext("2d")!;
  paintRoad(x, null, solid, highway);
  const t = new THREE.CanvasTexture(c);
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.wrapS = THREE.ClampToEdgeWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  return {
    texture: t,
    repaint: (base) => {
      // a context without pixel access (no real canvas) keeps the flat surface
      if (!x.createImageData?.(1, 1)) return;
      paintRoad(x, base, solid, highway);
      t.needsUpdate = true;
    },
  };
}

/** A yellow board with black chevrons pointing one way (1 right, -1 left), as on a bend's outside. */
function chevronMaterial(dir: 1 | -1): THREE.MeshStandardMaterial {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d")!;
  g.fillStyle = "#f5c400";
  g.fillRect(0, 0, 128, 128);
  g.fillStyle = "#121212";
  for (const x0 of [18, 62]) {
    g.beginPath();
    const tip = (x: number) => (dir > 0 ? x : 128 - x);
    g.moveTo(tip(x0), 18);
    g.lineTo(tip(x0 + 22), 18);
    g.lineTo(tip(x0 + 52), 64);
    g.lineTo(tip(x0 + 22), 110);
    g.lineTo(tip(x0), 110);
    g.lineTo(tip(x0 + 30), 64);
    g.closePath();
    g.fill();
  }
  g.strokeStyle = "#121212";
  g.lineWidth = 6;
  g.strokeRect(3, 3, 122, 122);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  // a little retroreflective: the headlights pick it out at night
  return new THREE.MeshStandardMaterial({ map: t, emissive: 0xffffff, emissiveMap: t, emissiveIntensity: 0.14, roughness: 0.5, side: THREE.DoubleSide });
}

/**
 * Tiling detail for the ground, worked in world space by the terrain's shader so the land
 * isn't flat colour up close: fine grain (red), clumps (green) and broad patches (blue).
 * Periodic value noise, so it repeats without a seam.
 */
function groundDetail(): THREE.DataTexture {
  const N = 256;
  const rand = mulberry32(11);
  const lattices = new Map<number, Float32Array>();
  const lattice = (f: number) => {
    let l = lattices.get(f);
    if (!l) lattices.set(f, (l = Float32Array.from({ length: f * f }, () => rand())));
    return l;
  };
  const value = (x: number, y: number, f: number) => {
    const l = lattice(f);
    const fx = (x / N) * f;
    const fy = (y / N) * f;
    const i = Math.floor(fx);
    const j = Math.floor(fy);
    const u = fx - i;
    const v = fy - j;
    const su = u * u * (3 - 2 * u);
    const sv = v * v * (3 - 2 * v);
    const at = (a: number, b: number) => l[((b % f) * f) + (a % f)];
    const top = at(i, j) + (at(i + 1, j) - at(i, j)) * su;
    const bottom = at(i, j + 1) + (at(i + 1, j + 1) - at(i, j + 1)) * su;
    return top + (bottom - top) * sv;
  };
  const octaves = (x: number, y: number, fs: number[]) => {
    let s = 0;
    let a = 0.5;
    let w = 0;
    for (const f of fs) {
      s += value(x, y, f) * a;
      w += a;
      a *= 0.55;
    }
    return s / w;
  };
  const data = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const k = (y * N + x) * 4;
      data[k] = octaves(x, y, [32, 64, 128]) * 255;
      data[k + 1] = octaves(x, y, [6, 12, 24]) * 255;
      data[k + 2] = octaves(x, y, [2, 4, 8]) * 255;
      data[k + 3] = 128;
    }
  }
  // Mip-filtered blade strokes carry the tufts beyond the instance fade.
  for (let i = 0; i < 2900; i++) {
    const x = rand() * N, y = rand() * N, angle = rand() * Math.PI * 2;
    for (let blade = -1; blade <= 1; blade++) {
      const dx = Math.cos(angle + blade * 0.65), dy = Math.sin(angle + blade * 0.65);
      const length = 4 + Math.floor(rand() * 6);
      for (let j = 0; j < length; j++) {
        const u = Math.floor(x + dx * j + N) % N, v = Math.floor(y + dy * j + N) % N;
        data[(v * N + u) * 4 + 3] = 24 + 220 * j / length;
      }
    }
  }
  const t = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}

/** Small meadow plants and rocks share their colours across every instance. */
function plantGeometry(kind: TreeKind): THREE.BufferGeometry {
  if (kind === "pine" || kind === "broad" || kind === "bush") return treeGeometry(kind);
  const part = (g: THREE.BufferGeometry, color: [number, number, number], y: number, sx = 1, sy = 1, sz = 1, ox = 0, oz = 0) => {
    g.scale(sx, sy, sz);
    g.translate(ox, y, oz);
    const n = g.index ? g.toNonIndexed() : g;
    const cols = new Float32Array(n.getAttribute("position").count * 3);
    const pos = n.getAttribute("position");
    for (let i = 0; i < pos.count; i++) {
      const shade = 0.84 + 0.12 * Math.sin(pos.getX(i) * 5.3 + pos.getZ(i) * 3.7) + Math.min(0.14, pos.getY(i) * 0.025);
      cols.set([lin(color[0] * shade), lin(color[1] * shade), lin(color[2] * shade)], i * 3);
    }
    n.setAttribute("color", new THREE.Float32BufferAttribute(cols, 3));
    n.deleteAttribute("uv");
    return n;
  };
  let parts: THREE.BufferGeometry[];
  if (kind === "flower") {
    parts = [part(new THREE.CylinderGeometry(0.008, 0.013, 0.38, 3), [0.38, 0.48, 0.19], 0.19)];
    for (let k = 0; k < 5; k++) {
      const a = k * Math.PI * 0.4;
      parts.push(part(new THREE.PlaneGeometry(0.078, 0.078).rotateZ(Math.PI / 4).rotateX(-Math.PI / 2).rotateZ(0.32).rotateY(-a), [0.95, 0.85, 0.52], 0.38, 1, 1, 1, Math.cos(a) * 0.055, Math.sin(a) * 0.055));
    }
  } else if (kind === "grass") {
    return grassTuft();
  } else {
    parts = [part(new THREE.DodecahedronGeometry(1, 0), [0.45, 0.43, 0.41], 0.15, 1.4, 0.75, 1.1)];
  }
  const g = mergeGeometries(parts)!;
  g.computeVertexNormals();
  parts.forEach((p) => p.dispose());
  return g;
}

/**
 * Everything around the car that isn't the sky: the near ground in tiles that grow and fall
 * away as you drive, a coarse far ground out to the mountains, the road in 100 m pieces, posts
 * along it, trees, bushes and rocks, and water filling every hollow below sea level.
 */
export class World {
  readonly group = new THREE.Group();
  private readonly tiles = new Map<string, Tile>();
  private readonly staleTiles = new Set<string>();
  private readonly chunks = new Map<number, THREE.Group>();
  private readonly footing: GroundProbe;
  private readonly tileDist: RoadDistance;
  private readonly tileQuery: [number, number] = [0, 0];
  private readonly farQuery: [number, number] = [0, 0];
  private readonly farDist: RoadDistance;
  private readonly woodland: ReturnType<typeof gradientNoise>;
  private readonly snowCover = { value: 0 };
  private readonly terrainMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.96, metalness: 0, envMapIntensity: 0.35 });
  readonly cameraFade = new CameraFade();
  readonly roadReflection = new RoadReflection();
  /** The mirrored view that wet road and water show, filled in by the scene. */
  readonly planar = new PlanarUniforms();
  private readonly mirrored = { x: 0, z: 0, reach: 0 };
  private readonly roadPool: BufferPool<ReturnType<World["createRoadSlot"]>>;
  private readonly roadSlots = new WeakMap<THREE.Group, ReturnType<World["createRoadSlot"]>>();
  private readonly roadDetails: RoadDetails;
  private readonly decor = new RoadsideDecor();
  private readonly highwayMat: THREE.MeshStandardMaterial;
  private readonly roadMaterials: THREE.MeshStandardMaterial[];
  private readonly roadMat: THREE.MeshStandardMaterial;
  /** The same road with a solid centre line, for the bends. */
  private readonly roadMatSolid: THREE.MeshStandardMaterial;
  /** Yellow chevron boards pointing right and left. */
  private readonly chevronMats: [THREE.MeshStandardMaterial, THREE.MeshStandardMaterial];
  private readonly signGeo = new THREE.PlaneGeometry(1.0, 1.1).translate(0, 1.6, 0);
  private readonly signPostGeo = new THREE.CylinderGeometry(0.045, 0.045, 2.15, 6).translate(0, 1.07, 0);
  private readonly signPostMat = new THREE.MeshStandardMaterial({ color: 0x8a8d92, metalness: 0.6, roughness: 0.5 });
  /** Telegraph poles: a weathered timber pole with a cross-arm, and the sagging wires between them. */
  private readonly poleGeo = mergeGeometries([new THREE.CylinderGeometry(0.11, 0.14, 9, 7).translate(0, 4.5, 0), new THREE.BoxGeometry(0.12, 0.12, 1.7).translate(0, 8.4, 0)]);
  private readonly poleMat = new THREE.MeshStandardMaterial({ color: 0x5b4632, roughness: 0.95 });
  private readonly wireMat = new THREE.LineBasicMaterial({ color: 0x1b1b1f, transparent: true, opacity: 0.8 });
  private readonly postMat = new THREE.MeshStandardMaterial({ color: 0xe8e8e2, roughness: 0.6 });
  private readonly reflectorMat = new THREE.MeshStandardMaterial({ color: 0xe58c37, roughness: 0.3 });
  private readonly postGeo = new THREE.BoxGeometry(0.1, 1.05, 0.1).translate(0, 0.52, 0);
  /** Galvanised steel for the guardrails. */
  private readonly railMat = new THREE.MeshStandardMaterial({ color: 0xb8bdc4, metalness: 0.7, roughness: 0.42, envMapIntensity: 0.8, side: THREE.DoubleSide });
  /** Instanced posts and piers have materials of their own: sharing one with a plain mesh re-resolves its program at every switch. */
  private readonly railPostMat = this.railMat.clone();
  private readonly pierMat: THREE.MeshStandardMaterial;
  private readonly timberPostMat: THREE.MeshStandardMaterial;
  private readonly wallMats: Record<"jersey" | "stone" | "timber", THREE.MeshStandardMaterial>;
  private readonly surfaceDetail: SurfaceDetail;
  private readonly pierGeo = new THREE.BoxGeometry(1, 1, 1);
  private readonly railPostGeo = new THREE.BoxGeometry(0.1, 1, 0.14).translate(0, 0.2, 0);
  /**
   * How far along the road has been reached: the world more than a little way behind it is
   * closed (not built, and taken away), since the road only goes forward.
   */
  progress: Progress | null = null;
  /** Where the guardrails go (the scene asks it too, for crashing into them). */
  readonly barriers: Barriers;
  private readonly reflectorGeo = new THREE.BoxGeometry(0.11, 0.16, 0.06).translate(0, 0.86, 0);
  /** Every tile's triangles index the same way (each gets its own copy: buffers are freed per tile). */
  private readonly roadSample: [number, number, number] = [0, 0, 0];
  private readonly border: number[] = [];
  private readonly tilePool: BufferPool<THREE.Mesh>;
  private readonly vergeScratch = new Float32Array((RES + 1) ** 2);
  private readonly coarse = new Map<string, number>();
  private readonly farStage = {
    pos: new THREE.BufferAttribute(new Float32Array((2 * FAR_MAX + 1) ** 2 * 3), 3),
    col: new THREE.BufferAttribute(new Float32Array((2 * FAR_MAX + 1) ** 2 * 3), 3),
    normals: new Float32Array((2 * FAR_MAX + 1) ** 2 * 3),
    heights: new Float32Array((2 * FAR_MAX + 1) ** 2),
  };
  private readonly slabs = new Map<THREE.InstancedMesh, PlantSlab>();
  private readonly plantSlabs: PlantSlab[] = [];
  private readonly batchStats: BatchStats = { poolMisses: 0, rejectedBatches: 0 };
  private reportedUploads = 0;
  /** Optional fixed-size counters, active only on the debug/profiling path. */
  diagnostics: GraphicsDiagnostics | null = null;
  private viewMask: ViewMasks | null = null;
  private readonly lastViewKey = new Float64Array(VIEW_KEY_SIZE);
  private viewDirty = true;
  private readonly horizon = createHorizon(128);
  private readonly occluderBlock: OccluderBlock = { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0, nearDist: 0, farDist: 0 };
  private readonly occlusionQuery: OcclusionQuery = { elevation: 0, nearDist: 0, minAngle: 0, maxAngle: 0, occluded: false, uncertain: true };
  private horizonDirty = true;
  private horizonStableFrames = 0;
  private horizonCamX = 0; private horizonCamY = 0; private horizonCamZ = 0; private horizonYaw = 0;
  private horizonExcludeRadius = 60;
  /** The graphics preset, 0 (low) to 3 (ultra): sets the horizon's bins and what it may reject. */
  private horizonTier = 1;
  private cameraKnown = false;
  private readonly hiddenHorizon = new Map<object, number>();
  private readonly horizonTiles: Tile[] = [];
  private readonly plantCache = new Map<TreeKind, { near: PlantBatch<SlabCell>[]; nearTakes: number[]; nearShadowPrefix: number; far: PlantBatch<SlabCell>[]; farTakes: number[]; nearReady: boolean; farReady: boolean }>();
  setViewMask(mask: ViewMasks | null) { this.viewMask = mask; }
  setCamera(x: number, y: number, z: number, yaw: number): void {
    this.horizonCamX = x; this.horizonCamY = y; this.horizonCamZ = z; this.horizonYaw = yaw;
    this.cameraKnown = true;
    const h = this.horizon;
    // a cut drops the two-frame history; any smaller move rebuilds the horizon from where the camera
    // now is, so nothing is ever judged from where it used to be
    if (horizonNeedsReset(h, x, y, z, yaw)) this.invalidateHorizonState();
    else if (x !== h.camX || y !== h.camY || z !== h.camZ) {
      this.horizonDirty = true;
      this.viewDirty = true;
    }
  }
  private invalidateHorizonState(): void {
    this.horizonDirty = true;
    this.horizonStableFrames = 0;
    this.hiddenHorizon.clear();
    invalidateHorizon(this.horizon);
    // cull the cached plant batches again; what is planted has not changed
    this.viewDirty = true;
  }
  private readonly _nearCull: PlantCull = { main: undefined, shadow: undefined, reflection: undefined, perInstance: false, shadowPrefix: 0 };
  private readonly _farCull: PlantCull = { main: undefined, reflection: undefined, perInstance: false, shadowPrefix: 0 };
  private readonly plants = {} as Record<TreeKind, THREE.InstancedMesh>;
  private readonly distantPlants: Partial<Record<TreeKind, { material: THREE.Material; write(bands: PlantBatch<SlabCell>[], takes: number[], cull?: import("../../lib/cruise/plantSlab").PlantCull): void }>> = {};
  private plantsDirty = false;
  private distantDirty = true;
  private tilesPending = true;
  /** Bumped whenever the scenery that can cast shadows may have changed. */
  shadowEpoch = 0;
  private chunkWork: { index: number; work: Generator } | null = null;
  private tileWork: { key: string; work: Generator } | null = null;
  private farWork: { centre: string; tx: number; tz: number; work: Generator } | null = null;
  /** Ground came or went while the far ground was being laid: lay it again after. */
  private farDirty = false;
  /** The tile the far ground on show was centred on. */
  private farTx = NaN;
  private farTz = NaN;
  private readonly motion = new StreamMotion();
  /** Samples the ground of tiles beyond the car's own; null builds everything on the main thread. */
  private tileWorker: Worker | null = null;
  private readonly tileQueue = new TileQueue();
  /** Worker-sampled ground waiting to be built ("ix,iz" → the job and its buffers). */
  private readonly tileGround = new Map<string, { job: TileJob; data: TileResponse }>();
  /** Far lattice points out at the worker (one request at a time); null when none are. */
  private farAsk: { id: number; job: TileJob; points: Int32Array } | null = null;
  private farAsks = 0;
  /** When the worker last answered, or was handed work with none outstanding (performance.now() ms). */
  private workerHeard = 0;
  private readonly plantBands: PlantBatch<SlabCell>[] = [];
  private readonly plantPool: PlantBatch<SlabCell>[] = [];
  private readonly plantTakes: number[] = [];
  private readonly plantTile = { ix: 0, iz: 0, ready: [] as SlabCell[] };
  private readonly plantCentre = new THREE.Vector2(Infinity, Infinity);
  private readonly plantPacked = { takes: this.plantTakes, used: 0, shadowCount: 0 };
  /** One set of selection arguments, rewritten for every refill. */
  private readonly plantSelection: PlantSelection & { tiles: Iterable<{ ix: number; iz: number; ready: SlabCell[] }> } = {
    tiles: [], camTile: { x: 0, z: 0 }, centre: this.plantCentre, tileSize: TILE, ringLimit: 0, meadow: false, distant: false, start: 0, end: 0, density: 1, reach: 0, grassReach: 66,
  };
  private readonly sceneryCentre = { value: new THREE.Vector2() };
  private readonly sceneryReach = { value: (RANGES.medium.ring - 0.5) * TILE };
  private readonly sceneryShare = { value: 1 };
  private readonly shadowCaster = { value: 40 };
  private _shadowCasterDistance = 40;
  setShadowCasterDistance(m: number): void {
    const next = Math.max(20, Math.min(120, m));
    if (Math.abs(next - this._shadowCasterDistance) < 0.5) return;
    this._shadowCasterDistance = next;
    this.shadowCaster.value = next;
    this.plantsDirty = true;
  }
  get shadowCasterDistance(): number { return this._shadowCasterDistance; }
  setShadowFilter(config: ShadowFilterConfig): void {
    const mats: THREE.Material[] = [this.terrainMat, ...this.roadMaterials];
    for (const kind of KINDS) {
      const mesh = this.plants[kind];
      if (mesh?.material) mats.push(mesh.material as THREE.Material);
    }
    const seen = new Set<THREE.Material>(mats);
    for (const slab of this.plantSlabs) {
      const mat = slab.mesh.material as THREE.Material | THREE.Material[];
      if (Array.isArray(mat)) {
        for (const item of mat) if (!seen.has(item)) { seen.add(item); mats.push(item); }
      } else if (mat && !seen.has(mat)) {
        seen.add(mat);
        mats.push(mat);
      }
    }
    for (const m of mats) {
      if (applyShadowFilter(m, config)) m.needsUpdate = true;
    }
  }
  private readonly groundQuality = { value: 0 };
  private readonly season = { value: 1 };
  private readonly surfaces: THREE.Texture[] = [];
  private groundRelief = true;
  /** On, reach of the packed relief (m), ledges on cliffs. */
  private readonly surface = { value: new THREE.Vector3() };
  /** Wind for every swaying plant: time, and how hard it's blowing. */
  private readonly meadowReach = { value: 66 };
  private readonly wind = {
    uTime: { value: 0 },
    uWind: { value: 1 },
    uWindDir: { value: new THREE.Vector2(0.82, 0.57) },
    uSunDir: { value: new THREE.Vector3(0.3, 0.9, 0.2) },
    uSunColor: { value: new THREE.Color(1, 0.96, 0.86) },
    uHemisphere: { value: new THREE.Color(0.75, 0.84, 1) },
    uGroundLight: { value: new THREE.Color(0.2, 0.24, 0.17) },
    uNight: { value: 0 },
    uRain: { value: 0 },
    uFoliageQuality: { value: 1 },
  };
  private readonly detail = groundDetail();
  private far: THREE.Mesh;
  private previousFar: THREE.Mesh | null = null;
  private range: Range = RANGES.medium;
  private offsets = tileOffsets(this.range.ring);
  private readonly wanted: ReturnType<typeof tileOffsets> = [];
  private readonly tileCost = (job: TileJob) => aheadCost(job.ix - this.camTile.x, job.iz - this.camTile.z, this.motion.hx, this.motion.hz);
  private readonly byCost = (a: { cost: number }, b: { cost: number }) => a.cost - b.cost;
  private readonly keepJob = (job: TileJob) => {
    for (const tile of this.wanted) {
      if (tile.x === job.ix && tile.z === job.iz) return !this.roadNear(job.ix, job.iz, job.roadSamples);
    }
    return false;
  };
  /**
   * The far ground's lattice points, worked out once: a slot per point in one flat array
   * (height, then linear colour), so a long drive's worth of them is no work for the GC.
   */
  private readonly farSlot = new Map<number, number>();
  private readonly farData = new Float32Array(FAR_SLOTS * 4);
  private readonly roadWet = { value: 0 };
  private readonly roadMarkings: THREE.CanvasTexture[];
  private farNext = 0;
  private farCentre = "";
  private readonly water = new LakeWater(this.planar, TILE);
  private readonly fogTerrain = new FogTerrain();
  /** The coarse ground the low mist lies on, filled as the far ground is laid. */
  readonly fogField = {
    texture: new THREE.DataTexture(this.fogTerrain.data, FOG_GRID, FOG_GRID),
    origin: new THREE.Vector2(),
    ready: false,
  };

  /** Ground height and mist concentration under a world point, from the coarse fog field. */
  sampleFogTerrain(x: number, z: number): { groundY: number; concentration: number } {
    return this.fogTerrain.sample(x, z);
  }
  private camTile = { x: 0, z: 0 };
  private readonly pt: RoadPoint = { x: 0, y: 0, z: 0, heading: 0, curvature: 0, grade: 0 };

  constructor(private readonly land: Landscape, maxAnisotropy: number) {
    shadeBase(this.poleGeo);
    shadeBase(this.signPostGeo);
    this.signPostMat.vertexColors = true;
    this.poleMat.vertexColors = true;
    this.woodland = gradientNoise(land.seed + 401);
    this.footing = new GroundProbe(land);
    this.barriers = new Barriers(land);
    this.tileDist = new RoadDistance(land.road);
    this.farDist = new RoadDistance(land.road);
    const highwayRoad = roadTexture(false, true);
    const dashedRoad = roadTexture();
    const solidRoad = roadTexture(true);
    this.surfaceDetail = new SurfaceDetail(maxAnisotropy, [dashedRoad.repaint, solidRoad.repaint, highwayRoad.repaint]);
    this.wallMats = {
      jersey: new THREE.MeshStandardMaterial({ color: 0x9c9a90, roughness: 0.92, side: THREE.DoubleSide }),
      stone: barrierMaterial(false),
      timber: barrierMaterial(true, this.surfaceDetail),
    };
    this.pierMat = this.wallMats.jersey.clone();
    this.timberPostMat = barrierMaterial(true, this.surfaceDetail);
    for (const material of [this.wallMats.jersey, this.pierMat]) this.surfaceDetail.apply(material, "concrete", { scale: 1 / 0.6 });
    for (const material of [this.railMat, this.railPostMat]) this.surfaceDetail.apply(material, "metal", { scale: 1 / 0.8 });
    const highwayTex = highwayRoad.texture;
    this.roadDetails = new RoadDetails(maxAnisotropy, this.cameraFade, this.surfaceDetail);
    highwayTex.anisotropy = maxAnisotropy;
    this.highwayMat = new THREE.MeshStandardMaterial({ map: highwayTex, vertexColors: true, roughness: 0.88, metalness: 0, envMapIntensity: 0.25 });
    const tex = dashedRoad.texture;
    const solidTex = solidRoad.texture;
    solidTex.anisotropy = maxAnisotropy;
    this.roadMatSolid = new THREE.MeshStandardMaterial({ map: solidTex, vertexColors: true, roughness: 0.88, metalness: 0, envMapIntensity: 0.25 });
    this.chevronMats = [chevronMaterial(1), chevronMaterial(-1)];
    for (const material of [this.poleMat, this.signPostMat, this.postMat, this.reflectorMat, ...this.chevronMats]) this.cameraFade.apply(material);
    tex.anisotropy = maxAnisotropy;
    this.roadMat = new THREE.MeshStandardMaterial({ map: tex, vertexColors: true, roughness: 0.88, metalness: 0, envMapIntensity: 0.25 });
    this.roadMarkings = [
      roadMarkingMask(maxAnisotropy, false, false),
      roadMarkingMask(maxAnisotropy, true, false),
      roadMarkingMask(maxAnisotropy, false, true),
    ];
    this.roadReflection.apply(this.reflectorMat, 6);
    this.roadMaterials = [this.roadMat, this.roadMatSolid, this.highwayMat];
    for (const mat of this.roadMaterials) {
      mat.onBeforeCompile = (shader) => {
        shader.uniforms.uSeason = this.season;
        shader.uniforms.uFreshSnow = this.snowCover;
        shader.fragmentShader = shader.fragmentShader.replace("#include <common>", "#include <common>\nuniform float uSeason; uniform float uFreshSnow;")
          .replace("#include <color_fragment>", `#include <color_fragment>
            if (uSeason > 2.5) {
              float snowPatch = smoothstep(-0.4, 0.8, sin(vRetroWorld.x * 0.11) * sin(vRetroWorld.z * 0.037));
              diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.62, 0.70, 0.76), 0.28 + 0.48 * snowPatch + uFreshSnow);
            }`);
        shader.uniforms.uRoadWet = this.roadWet;
        shader.fragmentShader = shader.fragmentShader
          .replace("#include <common>", "#include <common>\nuniform float uRoadWet;")
          .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>
            float pool = sin(vRetroWorld.x * 0.21 + sin(vRetroWorld.z * 0.17)) * sin(vRetroWorld.z * 0.31);
            float puddle = smoothstep(0.35, 0.8, pool) * smoothstep(0.35, 1.0, uRoadWet);
            roughnessFactor = mix(roughnessFactor, 0.09, puddle);
          `);
      };
      mat.polygonOffset = true;
      mat.polygonOffsetFactor = -1;
      mat.polygonOffsetUnits = -1;
    }
    this.roadReflection.apply(this.roadMat, 3, this.roadMarkings[0]);
    this.roadReflection.apply(this.roadMatSolid, 3, this.roadMarkings[1]);
    this.roadReflection.apply(this.highwayMat, 3, this.roadMarkings[2]);
    this.roadMaterials.forEach((mat, i) => {
      this.surfaceDetail.apply(mat, "road", { season: this.season, markings: this.roadMarkings[i], wet: this.roadWet });
      applyPlanar(mat, this.planar, "road");
    });
    for (const mat of this.roadMaterials) installDecodeMaterial(mat);
    installDecodeMaterial(this.wallMats.jersey);
    installDecodeMaterial(this.wallMats.stone);
    installDecodeMaterial(this.wallMats.timber);
    installDecodeMaterial(this.railMat);

    const idx: number[] = [];
    const N = RES + 1;
    for (let j = 0; j < RES; j++) {
      for (let i = 0; i < RES; i++) {
        const a = j * N + i;
        idx.push(a, a + N, a + 1, a + 1, a + N, a + N + 1);
      }
    }
    const border = this.border;
    for (let i = 0; i < RES; i++) border.push(i);
    for (let j = 0; j < RES; j++) border.push(j * N + RES);
    for (let i = RES; i > 0; i--) border.push(RES * N + i);
    for (let j = RES; j > 0; j--) border.push(j * N);
    const vertices = N * N + border.length;
    for (let i = 0; i < border.length; i++) {
      const next = (i + 1) % border.length;
      idx.push(border[i], N * N + next, N * N + i, border[i], border[next], N * N + next);
    }
    const index = new Uint16Array(idx);
    this.tilePool = new BufferPool<THREE.Mesh>(() => {
      const geometry = new THREE.BufferGeometry();
      geometry.setIndex(new THREE.BufferAttribute(index, 1));
      const scratch = {
        position: new Float32Array(vertices * 3),
        normal: new Float32Array(vertices * 3),
        color: new Float32Array(vertices * 3),
        verge: new Float32Array(vertices),
        bakedLight: new Uint8Array(vertices * 3),
      };
      geometry.setAttribute("position", new THREE.Int16BufferAttribute(new Int16Array(vertices * 3), 3, true));
      geometry.setAttribute("normal", new THREE.Int16BufferAttribute(new Int16Array(vertices * 3), 3, true));
      geometry.setAttribute("color", new THREE.Uint8BufferAttribute(new Uint8Array(vertices * 3), 3, true));
      geometry.setAttribute("verge", new THREE.BufferAttribute(scratch.verge, 1));
      geometry.setAttribute("bakedLight", new THREE.BufferAttribute(scratch.bakedLight, 3, true));
      (geometry.userData as Record<string, unknown>).scratch = scratch;
      geometry.userData.meshDecode = { scale: [1, 1, 1], offset: [0, 0, 0] } satisfies DecodeUniform;
      geometry.setDrawRange(0, index.length);
      const mesh = new THREE.Mesh(geometry, this.terrainMat);
      mesh.layers.enable(REFLECTION_LAYER);
      mesh.receiveShadow = true;
      mesh.onBeforeRender = (_r, _s, camera, geometry) => {
        hideHorizonOccluded.call(mesh, _r as THREE.WebGLRenderer, _s as THREE.Scene, camera, geometry as THREE.BufferGeometry);
      };
      mesh.onAfterRender = (_r, _s, camera, geometry) => {
        restoreHorizonOccluded.call(mesh, _r as THREE.WebGLRenderer, _s as THREE.Scene, camera, geometry as THREE.BufferGeometry);
      };
      return mesh;
    }, mesh => mesh.geometry.dispose(), tileCapacity(RANGES.extreme.ring));
    this.tilePool.prewarm(tileCapacity(this.range.ring));

    for (const kind of KINDS) {
      const tree = kind === "pine" || kind === "broad" || kind === "bush";
      const mat = tree ? treeMaterial(kind as Tree) : new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: kind === "rock", roughness: 0.92, envMapIntensity: 0.3, side: kind === "grass" || kind === "flower" ? THREE.DoubleSide : THREE.FrontSide });
      if (tree) mat.vertexColors = true;
      if (kind !== "rock") this.sway(mat, kind === "grass" || kind === "flower" ? 0 : 0.8, kind === "grass" || kind === "flower" ? 0.16 : 0.035, kind === "grass" || kind === "flower", false, kind === "grass" || kind === "flower" ? 0 : 0.03, tree);
      if (tree) treeShape(mat, this.season, kind === "pine", false, this.wind);
      else if (kind === "grass" || kind === "flower") {
        mat.customProgramCacheKey = () => kind;
        const compile = mat.onBeforeCompile;
        mat.onBeforeCompile = (shader, renderer) => {
          compile.call(mat, shader, renderer);
          shader.uniforms.uSeason = this.season;
          if (kind === "grass") {
            shader.vertexShader = shader.vertexShader.replace("transformed *= fadeTuft;", `
              float habit = floor(fract(instanceMatrix[1].y * 13.0) * 3.0) - 1.0;
              transformed.xz *= 1.0 + habit * 0.18;
              transformed.y *= 1.0 - habit * 0.14;
              transformed *= fadeTuft;`);
            shader.fragmentShader = shader.fragmentShader
              .replace("#include <normal_fragment_begin>", "#include <normal_fragment_begin>\nnormal *= faceDirection;")
              .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
                #if NUM_DIR_LIGHTS > 0
                  float throughBlade = max(0.0, -dot(normalize(vViewPosition), directionalLights[0].direction));
                  totalEmissiveRadiance += diffuseColor.rgb * directionalLights[0].color * (0.08 * throughBlade * throughBlade);
                #endif`);
          }
          shader.fragmentShader = shader.fragmentShader.replace("#include <common>", "#include <common>\nuniform float uSeason;")
            .replace("#include <color_fragment>", "#include <color_fragment>\nif (uSeason < 0.5) diffuseColor.rgb *= vec3(1.12,1.42,0.88); else if (uSeason > 1.5 && uSeason < 2.5) diffuseColor.rgb *= vec3(1.48,0.93,0.64); else if (uSeason > 2.5) diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.7,0.79,0.83),0.85);");
        };
      }
      if (tree) this.cameraFade.apply(mat, true);
      if (kind in IMPOSTOR_SIZE) sceneryTransition(mat, this.groundQuality, false, this.sceneryReach, this.sceneryShare, this.wind);
      const slab = new PlantSlab(shadeBase(plantGeometry(kind)), mat, CAP[kind], false);
      const m = slab.mesh;
      this.slabs.set(m, slab);
      this.plantSlabs.push(slab);
      m.name = kind;
      if (kind === "grass") meadowDetail(m.geometry, this.range.ring);
      m.castShadow = kind === "pine" || kind === "broad";
      if (m.castShadow) {
        const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: mat.map, alphaTest: 0.4, side: THREE.DoubleSide });
        this.sway(depth, 0.8, 0.035, false, false, 0.03, true);
        treeShape(depth, this.season, kind === "pine", true, this.wind);
        const compile = depth.onBeforeCompile;
        depth.customProgramCacheKey = () => `near-tree-shadow:${kind}`;
        depth.onBeforeCompile = (shader, renderer) => {
          compile.call(depth, shader, renderer);
          shader.uniforms.uSceneryCentre = this.sceneryCentre;
          shader.uniforms.uCasterDistance = this.shadowCaster;
          shader.vertexShader = shader.vertexShader
            .replace("#include <common>", "#include <common>\nuniform vec2 uSceneryCentre; uniform float uCasterDistance; varying float vCasterDistance;")
            .replace("#include <project_vertex>", `#include <project_vertex>
              vCasterDistance = distance(uSceneryCentre, instanceMatrix[3].xz);
              if (vCasterDistance > uCasterDistance) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);`);
          shader.fragmentShader = shader.fragmentShader
            .replace("#include <common>", "#include <common>\nuniform float uCasterDistance; varying float vCasterDistance;")
            .replace("#include <alphatest_fragment>", `#include <alphatest_fragment>
              float door = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
              if (door < smoothstep(max(0.0, uCasterDistance - 8.0), uCasterDistance, vCasterDistance)) discard;`);
        };
        m.customDepthMaterial = depth;
        let count = 0;
        m.onBeforeShadow = () => {
          count = m.count;
          m.count = m.userData.shadowCount ?? 0;
        };
        m.onAfterShadow = () => { m.count = count; };
      }
      m.frustumCulled = true;
      m.userData.plant = "near";
      if (kind === "pine" || kind === "broad") m.layers.enable(REFLECTION_LAYER);
      if (tree) {
        const decode = (m.geometry.userData.meshDecode as DecodeUniform | undefined);
        if (decode) {
          const apply = (material: THREE.Material) => {
            const u = (material.userData as { decodeUniforms?: { uDecodeOffset?: { value: THREE.Vector3 }; uDecodeScale?: { value: THREE.Vector3 } } }).decodeUniforms;
            if (u?.uDecodeOffset && u?.uDecodeScale) {
              u.uDecodeOffset.value.set(decode.offset[0], decode.offset[1], decode.offset[2]);
              u.uDecodeScale.value.set(decode.scale[0], decode.scale[1], decode.scale[2]);
            }
          };
          const prev = m.onBeforeRender.bind(m);
          m.onBeforeRender = (r, s, c, g, material, group) => {
            prev(r, s, c, g, material, group);
            apply(material as THREE.Material);
            const depth = (m as unknown as { customDepthMaterial?: THREE.Material }).customDepthMaterial;
            if (depth) apply(depth);
          };
        }
      }
      this.plants[kind] = m;
      this.group.add(m);
      if (kind in IMPOSTOR_SIZE) {
        const cardKind = kind as keyof typeof IMPOSTOR_SIZE;
        const cardMat = impostorMaterial(cardKind, this.season);
        this.sway(cardMat, 0.8, kind === "rock" ? 0 : 0.035, false, true, kind === "rock" ? 0 : 0.02);
        sceneryTransition(cardMat, this.groundQuality, true, this.sceneryReach, this.sceneryShare, this.wind);
        const [width, height, bottom] = IMPOSTOR_SIZE[cardKind];
        const card = new THREE.PlaneGeometry(width, height).translate(0, bottom + height / 2, 0);
        // only the far trees are numerous enough to repay the extra draw calls of culling in parts
        const sectors = kind === "pine" || kind === "broad" ? new PlantSectors(card, cardMat, CAP[kind]) : undefined;
        const slabs = sectors?.slabs ?? [new PlantSlab(card, cardMat, CAP[kind], true)];
        for (const slab of slabs) {
          const far = slab.mesh;
          far.name = `${kind} distant`;
          far.userData.plant = "distant";
          far.frustumCulled = true;
          this.plantSlabs.push(slab);
          // the cards are the forest on the hills, and cheap enough to mirror
          if (kind === "pine" || kind === "broad") far.layers.enable(REFLECTION_LAYER);
          this.group.add(far);
        }
        this.distantPlants[kind] = { material: cardMat, write: sectors ? (bands, takes, cull) => sectors.write(bands, takes, (this.camTile.x + 0.5) * TILE, (this.camTile.z + 0.5) * TILE, Math.max(TILE, this.sceneryReach.value * 0.3), cull) : (bands, takes, cull) => { slabs[0].write(bands, takes, cull); } };
      }
    }

    this.detailGround(maxAnisotropy);
    this.updateSurface();
    // Inclusive 300 m behind and 1500 m ahead, plus staging and one overlapping build.
    this.roadPool = new BufferPool(() => this.createRoadSlot(), slot => {
      for (const mesh of slot.instances) mesh.dispose();
      for (const mesh of slot.surfaces) mesh.geometry.dispose();
    }, Math.ceil(1800 / (CHUNK * STEP)) + 3);
    this.roadPool.prewarm();
    this.far = this.makeFar();

    this.group.add(this.water.mesh);
  }

  /**
   * Gives the ground texture up close: the detail map's grain and clumps over the baked colours,
   * fading out with distance (where it would only shimmer), broad patches that drift the colour
   * a little, with photographed grass, soil and rock following the slope.
   */
  private detailGround(maxAnisotropy: number) {
    this.detail.anisotropy = maxAnisotropy;
    for (const name of ["grass", "dirt", "rock"]) {
      const tex = sceneryTexture(`/textures/cruise/${name}.webp`);
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = Math.min(4, maxAnisotropy);
      this.surfaces.push(tex);
    }
    const mat = this.terrainMat;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uFineShading = this.fineShading;
      shader.uniforms.uSeason = this.season;
      shader.uniforms.uDetail = { value: this.detail };
      shader.uniforms.uGrass = { value: this.surfaces[0] };
      shader.uniforms.uDirt = { value: this.surfaces[1] };
      shader.uniforms.uRock = { value: this.surfaces[2] };
      shader.uniforms.uGroundQuality = this.groundQuality;
      shader.uniforms.uSurface = this.surface;
      shader.uniforms.uSurfaceTile = this.surfaceDetail.ground;
      shader.uniforms.uRoadWet = this.roadWet;
      shader.uniforms.uRelief = this.surfaceDetail.relief;
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nattribute vec3 decodeOffset; attribute vec3 decodeScale;\nattribute vec3 bakedLight; varying vec3 vBake; attribute float verge; varying vec3 vGround; varying vec3 vSlope; varying float vVerge;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\ntransformed = transformed * decodeScale + decodeOffset;")
        .replace("#include <worldpos_vertex>", "#include <worldpos_vertex>\nvGround = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz; vSlope = normalize(mat3(modelMatrix) * normal); vVerge = verge; vBake = bakedLight;");
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vBake; uniform sampler2D uDetail, uGrass, uDirt, uRock; uniform float uGroundQuality; uniform float uSeason;\nvarying vec3 vGround; varying vec3 vSlope; varying float vVerge; uniform float uFineShading;\n" + SURFACE_DECLARATIONS + PARALLAX_DECLARATIONS)
        .replace("#include <aomap_fragment>", `#include <aomap_fragment>
          float contact = smoothstep(0.008, mix(0.31, 0.27, uFineShading), vBake.z) * smoothstep(0.5, 3.0, vVerge) * smoothstep(${WATER_Y.toFixed(2)}, ${(WATER_Y+1).toFixed(2)}, vGround.y);
          // Far plants are thinned out as cards, so their marks fade with them.
          contact *= 1.0 - smoothstep(220.0, 400.0, distance(vGround.xz, cameraPosition.xz));
          float cavity = min(0.68, vBake.x * 1.4 * (1.0 - 0.3*vBake.y));
          reflectedLight.indirectDiffuse *= (1.0 - cavity) * (1.0 - 0.84*contact);
          // The midday sun swamps the sky light, so hollows and footprints take some of it too.
          reflectedLight.directDiffuse *= (1.0 - mix(0.5, 0.8, uFineShading)*cavity) * (1.0 - 0.68*contact);`)
        .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>\n${SURFACE_ROUGHNESS}`)
        .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>\n${SURFACE_NORMAL}`)
        .replace(
          "#include <color_fragment>",
          `#include <color_fragment>
          float surfaceRough = -1.0;
          vec3 surfaceTilt = vec3(0.0);
          {
            float dist = length( vGround - cameraPosition );
            vec4 pasture = texture2D( uDetail, vGround.xz / 7.0 );
            float fine = pasture.r;
            float clump = texture2D( uDetail, vGround.xz / 41.0 ).g;
            float broad = texture2D( uDetail, vGround.xz / 480.0 ).b;
            float mottled = texture2D( uDetail, vGround.xz / 95.0 + vec2(0.37, 0.71) ).g;
            float dry = smoothstep(0.38, 0.64, broad * 0.65 + mottled * 0.35);
            float lush = max(1.0 - smoothstep(0.32, 0.52, broad), (1.0 - smoothstep(20.0, 90.0, vGround.y)) * 0.75);
            dry *= 1.0 - lush * 0.6;
            float near = 1.0 - smoothstep( 80.0, 480.0, dist );
            vec3 c = diffuseColor.rgb;
            float green = smoothstep(0.2, 0.55, 1.0 - c.b / max(c.g, 0.001)) * smoothstep(0.62, 0.99, c.g / max(c.r, 0.001));
            c *= mix( 1.0, 0.6 + 0.8 * fine, near );
            c *= 0.74 + 0.52 * clump;
            float tussock = texture2D(uDetail, vGround.xz / 21.0 + vec2(0.2, 0.6)).r;
            c *= 1.0 + near * (0.95 * (tussock - 0.5) + 0.65 * (fine - 0.5));
            // broad patches: greener and darker in some, sunnier in others
            c = mix(c, vec3(0.26, 0.205, 0.075), dry * green * 0.72);
            c = mix(c, c * vec3(0.61, 0.81, 0.72), lush * green * 0.8);
            vec3 gx = dFdx( vGround );
            vec3 gy = dFdy( vGround );
            float slope = 1.0 - abs(normalize(vSlope).y);
            // Soil thins first, then loose stone gives way to exposed faces.
            float alpine = smoothstep(125.0, 295.0, vGround.y + 65.0 * (broad - 0.5));
            float exposure = slope + 0.055 * alpine + dot(vec2(mottled, clump) - 0.5, vec2(0.095, 0.065));
            float bare = smoothstep(0.055, 0.145, exposure + 0.014 * dry);
            float bedrock = smoothstep(0.135, 0.245, exposure);
            float scree = smoothstep(0.075, 0.155, exposure) * (1.0 - bedrock);
            float stone = bedrock + 0.55 * scree;
            float verge = (1.0 - smoothstep(1.0, 6.5, vVerge + (fine - 0.5) * 2.2 + (clump - 0.5) * 3.0)) * smoothstep(-1.0, 1.0, vVerge);
            ${TERRAIN_RELIEF}
            c = mix(c, vec3(0.17, 0.116, 0.063), green * bare * 0.58);
            green *= 1.0 - bare;
            float turf = green * (1.0 - stone) * smoothstep(1.2, 3.8, vVerge + 4.0 * (tussock - 0.5));
            c *= mix(vec3(1.0), vec3(0.82, 1.22, 0.74), turf);
            c = mix(c, vec3(0.215, 0.188, 0.148) * (0.8 + 0.4 * clump), scree * 0.78);
            c = mix(c, mix(vec3(0.125, 0.119, 0.112), vec3(0.19, 0.156, 0.119), broad), bedrock * 0.82);
            c = mix(c, vec3(0.15, 0.125, 0.067), verge * 0.55);
            float bedding = dot(vGround, vec3(0.17, 0.73, -0.11)) + 16.0 * broad + 4.0 * mottled + clump;
            float layerFade = 1.0 - smoothstep(0.7, 2.5, fwidth(bedding));
            // the grain only counts while near > 0 (inside 480 m); explicit gradients keep the mips identical
            if (near > 0.0) {
              vec2 uv = reliefGround.xz / 9.0;
              vec2 uvx = gx.xz / 9.0, uvy = gy.xz / 9.0;
              mat2 rot = mat2(0.8, -0.6, 0.6, 0.8) * 4.3;
              vec2 turn = rot * uv + vec2(7.3, 2.1);
              vec3 blades = textureGrad(uGrass, turn * 1.85, rot * uvx * 1.85, rot * uvy * 1.85).rgb;
              vec3 meadow = mix(textureGrad(uGrass, uv, uvx, uvy).rgb, blades, 0.35 + 0.45 * smoothstep(0.25, 0.75, mottled));
              vec3 soil = textureGrad( uDirt, uv * 0.73, uvx * 0.73, uvy * 0.73 ).rgb;
              vec3 rock = textureGrad( uRock, reliefGround.xz / 18.0, gx.xz / 18.0, gy.xz / 18.0 ).rgb;
              vec3 weights = pow( abs( normalize(vSlope) ), vec3(4.0) );
              weights /= max(0.001, weights.x + weights.y + weights.z);
              if (weights.y < 0.95) {
                rock = rock * weights.y
                  + textureGrad( uRock, reliefGround.zy / 18.0, gx.zy / 18.0, gy.zy / 18.0 ).rgb * weights.x
                  + textureGrad( uRock, reliefGround.xy / 18.0, gx.xy / 18.0, gy.xy / 18.0 ).rgb * weights.z;
              }
              rock *= 1.0 + 0.055 * sin(bedding) * layerFade * bedrock * smoothstep(0.28, 0.7, mottled);
              float closeGrain = 1.0 - smoothstep(22.0, 85.0, dist);
              if (closeGrain > 0.0) {
                vec3 grit = textureGrad(uDirt, turn * 1.7, rot * uvx * 1.7, rot * uvy * 1.7).rgb;
                soil = mix(soil, grit, closeGrain * 0.55);
                c *= 1.0 + turf * closeGrain * clamp(3.2 * (blades.g - meadow.g), -0.38, 0.42);
                if (verge > 0.0) {
                  vec3 gravel = textureGrad(uRock, turn * 2.6, rot * uvx * 2.6, rot * uvy * 2.6).rgb;
                  float pebble = smoothstep(0.08, 0.36, gravel.g + 0.3 * (fine - 0.5));
                  verge += verge * (1.0 - verge) * clamp(pebble - meadow.g - 0.25, -1.0, 1.0) * closeGrain;
                  soil = mix(soil, gravel * vec3(1.05, 0.9, 0.72), verge * closeGrain * (0.35 + 0.6 * pebble));
                }
                green += green * (1.0 - green) * clamp((meadow.g - soil.g) * 3.0, -1.0, 1.0) * closeGrain;
                stone += stone * (1.0 - stone) * clamp((rock.g - soil.g) * 3.0, -1.0, 1.0) * closeGrain;
              }
              vec3 grain = mix(soil / vec3(0.24, 0.20, 0.14), meadow / vec3(0.16, 0.20, 0.10), green * (1.0 - verge * 0.8));
              grain = mix(grain, rock / vec3(0.25), stone);
              c *= mix(vec3(1.0), clamp(grain, vec3(0.25), vec3(2.4)), near * 0.92);
            }
            float fringe = smoothstep(1.6, 4.8, vVerge + 3.5 * (tussock - 0.5) + 1.8 * (fine - 0.5));
            c *= 1.0 + near * (pasture.a - 0.5) * (0.45 + green * fringe);
            c = mix(c, c * vec3(0.75, 1.21, 0.59), fringe * verge * (1.0 - stone));
            if (uSeason > 1.5 && uSeason < 2.5) c = mix(c, vec3(0.27, 0.105, 0.025) * (0.7 + fine * 0.6), green * (0.24 + verge * 0.3));
            if (uSeason < 0.5) {
              c = mix(c, c * vec3(1.12, 1.42, 0.88), green * (1.0 - stone) * (1.0 - verge));
              vec2 flowerCell = floor(vGround.xz * 2.0);
              float flowerSeed = fract(sin(dot(flowerCell, vec2(12.9898,78.233))) * 43758.5453);
              float flower = (1.0 - smoothstep(0.035, 0.075, length(fract(vGround.xz * 2.0) - vec2(0.5)))) * step(0.94, flowerSeed);
              c = mix(c, flowerSeed > 0.98 ? vec3(0.95,0.58,0.68) : vec3(0.95,0.91,0.65), flower * green * (1.0 - stone) * (1.0 - verge) * (1.0 - smoothstep(25.0, 65.0, dist)));
            }
            float snow = 0.0;
            if (uSeason > 2.5) {
              snow = smoothstep(0.45, 0.88, abs(normalize(vSlope).y)) * (0.88 + fine * 0.12);
              c = mix(c, vec3(0.73, 0.80, 0.86) * (0.86 + 0.16 * clump + 0.05 * fine), snow);
            }
            ${SURFACE_BLOCK}
            diffuseColor.rgb = c;
          }`,
        );
    };
  }

  /** Off: baked surfaces only, on the ground, the road and the barriers. */
  setSurfaceDetail(on: boolean): void {
    if (on === this.groundRelief) return;
    this.groundRelief = on;
    this.updateSurface();
  }

  /** Flattens the parallax relief for the length of a mirrored pass. */
  holdRelief(held: boolean): void {
    this.surfaceDetail.holdRelief(held);
  }

  private updateSurface(): void {
    const tier = surfaceTier(this.range.ring);
    const on = this.groundRelief;
    this.surface.value.set(on ? 1 : 0, on ? SURFACE_TIERS[tier].reach : 0, on && tier === "ultra" ? 1 : 0);
    this.surfaceDetail.setTier(on ? detailTier(this.range.ring) : 0);
    this.surfaceDetail.setRelief(on ? tier : "low");
  }

  /** The far ground's mesh at the current reach: positions and colours filled in when it's centred. */
  private makeFar(): THREE.Mesh {
    const F = this.range.far * 2 + 1;
    const fg = new THREE.BufferGeometry();
    fg.setAttribute("position", new THREE.Float32BufferAttribute(new Float32Array(F * F * 3), 3));
    fg.setAttribute("color", new THREE.Float32BufferAttribute(new Float32Array(F * F * 3), 3));
    const fi: number[] = [];
    for (let j = 0; j < F - 1; j++) {
      for (let i = 0; i < F - 1; i++) {
        const a = j * F + i;
        fi.push(a, a + F, a + 1, a + 1, a + F, a + F + 1);
      }
    }
    fg.setAttribute("bakedLight", new THREE.BufferAttribute(new Uint8Array(F * F * 3), 3, true));
    fg.setIndex(fi);
    fg.setAttribute("normal", new THREE.BufferAttribute(new Float32Array(F * F * 3), 3));
    fg.setAttribute("verge", new THREE.Float32BufferAttribute(new Float32Array(F * F).fill(1000), 1));
    carryDecode(fg);
    const far = new THREE.Mesh(fg, this.terrainMat);
    far.frustumCulled = false;
    far.layers.enable(REFLECTION_LAYER);
    far.onBeforeRender = (_r, _s, camera, geometry) => {
      hideHorizonOccluded.call(far, _r as THREE.WebGLRenderer, _s as THREE.Scene, camera, geometry as THREE.BufferGeometry);
    };
    far.onAfterRender = (_r, _s, camera, geometry) => {
      restoreHorizonOccluded.call(far, _r as THREE.WebGLRenderer, _s as THREE.Scene, camera, geometry as THREE.BufferGeometry);
    };
    this.group.add(far);
    return far;
  }

  /**
   * How far out to build and how thickly to plant. Changing it takes effect over the next
   * frames: tiles beyond the new reach go, missing ones are built nearest first.
   */
  setRange(range: Range, tier: Tier = "medium"): void {
    if (tier !== this.ambientTier) {
      this.ambientTier = tier;
      this.cancelTile();
      for (const key of this.tiles.keys()) this.staleTiles.add(key);
      this.tilesPending = true;
      this.fineShading.value = fineAmbient(tier) ? 1 : 0;
      for (const tile of this.tiles.values()) this.refreshContacts(tile.ix, tile.iz);
      this.cancelFar();
      this.farCentre = "";
    }
    this.water.setTier(tier);
    this.horizonTier = tier === "low" ? 0 : tier === "medium" ? 1 : tier === "high" ? 2 : 3;
    this.wind.uFoliageQuality.value = this.horizonTier;
    this.horizonDirty = true;
    if (typeof matchMedia !== "undefined" && matchMedia("(pointer: coarse)").matches) {
      range = { ...range, ring: Math.min(range.ring, 3), trees: Math.min(range.trees, 2), grass: Math.min(range.grass, 1), far: Math.min(range.far, 44), density: Math.min(range.density, 0.55) };
    }
    this.plantSelection.grassReach = this.meadowReach.value = meadowDetail(this.plants.grass.geometry, range.ring);
    this.groundQuality.value = range.ring > 3 ? 1 : 0;
    this.sceneryReach.value = (range.ring - 0.5) * TILE;
    this.sceneryShare.value = range.density;
    const old = this.range;
    if (old.ring === range.ring && old.trees === range.trees && old.grass === range.grass && old.far === range.far && old.density === range.density) return;
    this.tilePool.prewarm(tileCapacity(range.ring));
    this.cancelTile();
    this.cancelChunk();
    if (old.ring !== range.ring) this.offsets = tileOffsets(range.ring);
    this.range = range;
    // Contacts follow the plants drawn, so a new density lays them again.
    if (old.density !== range.density) for (const tile of this.tiles.values()) this.refreshContacts(tile.ix, tile.iz);
    this.updateSurface();
    this.shadowEpoch++;
    this.cancelFar();
    if (old.far !== range.far) {
      if (!this.previousFar) this.previousFar = this.far;
      else {
        this.hiddenHorizon.delete(this.far);
        this.group.remove(this.far);
        this.far.geometry.dispose();
      }
      this.far = this.makeFar();
      this.far.visible = false;
    }
    this.farCentre = "";
    this.plantsDirty = true;
    this.distantDirty = true;
    this.tilesPending = true;
  }

  /**
   * Makes a plant material sway in the wind: everything above `from` metres bends back and forth,
   * more the higher up, each plant on its own phase (from where it stands).
   */
  private sway(mat: THREE.Material, from: number, amount: number, meadow = false, billboard = false, flutter = 0, leafy = false) {
    const compile = mat.onBeforeCompile;
    mat.customProgramCacheKey = () => `${from}:${amount}:${meadow}:${billboard}:${flutter}:${leafy}:${!!mat.userData.seasonal}`;
    mat.onBeforeCompile = (shader, renderer) => {
      compile.call(mat, shader, renderer);
      shader.uniforms.uTime = this.wind.uTime;
      shader.uniforms.uMeadowReach = this.meadowReach;
      shader.uniforms.uWind = this.wind.uWind;
      shader.uniforms.uWindDir = this.wind.uWindDir;
      shader.uniforms.uFoliageQuality = this.wind.uFoliageQuality;
      shader.vertexShader = shader.vertexShader
        .replace("#include <beginnormal_vertex>", `#include <beginnormal_vertex>\n${billboard ? "vec2 normalEye = cameraPosition.xz - instanceMatrix[3].xz; objectNormal = vec3(normalize(mat2(instanceMatrix[0].x, instanceMatrix[2].x, instanceMatrix[0].z, instanceMatrix[2].z) * normalEye).x, 0.0, normalize(mat2(instanceMatrix[0].x, instanceMatrix[2].x, instanceMatrix[0].z, instanceMatrix[2].z) * normalEye).y);" : ""}`)
        .replace("#include <common>", `#include <common>
uniform float uTime;
uniform float uWind;
uniform float uMeadowReach;
uniform vec2 uWindDir;
uniform float uFoliageQuality;
${leafy ? "attribute float foliage;" : ""}
${FOLIAGE_GLSL}`)
        .replace(
          "#include <project_vertex>",
          `${billboard ? `vec3 toEye = cameraPosition - instanceMatrix[3].xyz;
          vec2 right = normalize(vec2(toEye.z, -toEye.x));
          transformed.xz = mat2(instanceMatrix[0].x, instanceMatrix[2].x, instanceMatrix[0].z, instanceMatrix[2].z) * right * position.x / max(0.001, length(instanceMatrix[0].xz));` : ""}
          ${meadow ? `float distanceToEye = length(cameraPosition.xz - instanceMatrix[3].xz);
          float fadeTuft = 1.0 - smoothstep(uMeadowReach * 0.48, uMeadowReach, distanceToEye);
          transformed *= fadeTuft;` : ""}
          vec3 windWorld = instanceMatrix[3].xyz;
          vec3 windOffset = foliageWindOffset(transformed, windWorld, uTime, uWind${meadow ? " * fadeTuft" : ""}, uWindDir, ${amount.toFixed(3)}, ${from.toFixed(2)}, ${flutter.toFixed(3)}${leafy ? " * foliage" : ""}, uFoliageQuality);
          transformed += foliageToLocal(windOffset, instanceMatrix[0].xyz, instanceMatrix[2].xyz);
          #include <project_vertex>`,
        );
    };
  }

  /** Moves the water's ripples and the plants in the wind. Gusty in the rain. */
  animate(time: number, windy: number): void {
    this.wind.uTime.value = time;
    this.wind.uWind.value = 1 + windy * 1.6;
    this.water.animate(time, windy);
  }

  setFoliageLighting(light: { sunDir: THREE.Vector3; sunColor: THREE.Color; sunIntensity: number; hemisphere: THREE.Color; ground: THREE.Color; night: number; rain: number }): void {
    this.wind.uSunDir.value.copy(light.sunDir).normalize();
    this.wind.uSunColor.value.copy(light.sunColor).multiplyScalar(THREE.MathUtils.clamp(light.sunIntensity / NOON_SUN_INTENSITY, 0, 1));
    this.wind.uHemisphere.value.copy(light.hemisphere);
    this.wind.uGroundLight.value.copy(light.ground);
    this.wind.uNight.value = light.night;
    this.wind.uRain.value = light.rain;
  }

  setFoliageQuality(quality: number): void {
    this.wind.uFoliageQuality.value = quality;
  }

  setSeason(season: Season): void {
    this.season.value = SEASONS.indexOf(season);
    this.shadowEpoch++;
    this.water.freeze(season === "winter");
  }

  setSnow(cover: number): void {
    this.snowCover.value = cover;
  }

  setLight(wet: number, horizon?: THREE.Color, elevation = 0): void {
    this.roadWet.value = wet;
    if (horizon) this.roadReflection.setSky(horizon, elevation);
    for (let i = 0; i < this.roadMaterials.length; i++) {
      const m = this.roadMaterials[i];
      m.roughness = 0.88 - 0.55 * wet;
      m.color.setScalar(1 - 0.35 * wet);
    }
  }

  /** Mirrors only the ground and roadside within `radius` of a point: the rest costs more than it shows. */
  limitReflection(x: number, z: number, radius: number): void {
    const near = this.mirrored;
    near.x = x;
    near.z = z;
    near.reach = radius;
    this.tiles.forEach(this.limitTile);
    this.chunks.forEach(this.limitChunk);
  }

  private readonly limitTile = ({ ix, iz, mesh }: Tile): void => {
    const { x, z, reach } = this.mirrored;
    if (Math.hypot((ix + 0.5) * TILE - x, (iz + 0.5) * TILE - z) < reach + TILE) mesh.layers.enable(REFLECTION_LAYER);
    else mesh.layers.disable(REFLECTION_LAYER);
  };

  private readonly limitChunk = (group: THREE.Group): void => {
    const { x, z, reach } = this.mirrored;
    const near = Math.hypot(group.position.x - x, group.position.z - z) < reach + CHUNK * STEP;
    const reflected = group.userData.reflected as THREE.Object3D[];
    for (let i = 0; i < reflected.length; i++) {
      if (near) reflected[i].layers.enable(REFLECTION_LAYER);
      else reflected[i].layers.disable(REFLECTION_LAYER);
    }
  };

  /** Builds everything around the camera at once (behind a loading screen). */
  warmUp(camX: number, camZ: number, carS: number): void {
    this.update(camX, camZ, carS, Infinity);
  }

  async prepareTextures(renderer: THREE.WebGLRenderer): Promise<void> {
    this.surfaceDetail.step(Infinity);
    const textures: THREE.Texture[] = [...this.surfaces, this.detail, this.water.ripples, this.water.bed, ...this.surfaceDetail.textures()];
    for (const mesh of Object.values(this.plants)) {
      const map = (mesh.material as THREE.MeshStandardMaterial).map;
      if (map) textures.push(map);
    }
    for (const { material } of Object.values(this.distantPlants)) {
      const mat = material as THREE.MeshStandardMaterial;
      if (mat.map) textures.push(mat.map);
      if (mat.normalMap) textures.push(mat.normalMap);
    }
    await Promise.all(textures.map((tex) => tex.userData.ready));
    for (const tex of textures) if (tex.image) renderer.initTexture(tex);
  }

  /** Road districts share these materials, including ones beyond the loading ring. */
  shaderSamples(): { group: THREE.Group; dispose: () => void } {
    const group = new THREE.Group();
    const geometry = new THREE.PlaneGeometry(0.01, 0.01);
    for (const material of [this.roadMat, this.roadMatSolid, this.highwayMat, this.railMat, ...Object.values(this.wallMats)]) {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      group.add(mesh);
    }
    for (const material of [...this.chevronMats, this.signPostMat, this.poleMat, this.postMat, this.reflectorMat, this.railPostMat, this.pierMat, this.timberPostMat]) {
      const mesh = new THREE.InstancedMesh(geometry, material, 1);
      // posts and poles are tinted one by one, which needs its own program
      if (material === this.poleMat || material === this.postMat) mesh.setColorAt(0, new THREE.Color(1, 1, 1));
      mesh.frustumCulled = false;
      group.add(mesh);
    }
    // Match the streamed batches' geometry, instance attributes and custom depth materials.
    // Three selects their programs even with zero instances, so these add no visible trees.
    for (const kind of Object.keys(IMPOSTOR_SIZE) as (keyof typeof IMPOSTOR_SIZE)[]) {
      const batch = this.plants[kind];
      const sample = new THREE.InstancedMesh(batch.geometry, batch.material, 1);
      sample.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(3), 3);
      sample.count = 0;
      sample.castShadow = batch.castShadow;
      sample.customDepthMaterial = batch.customDepthMaterial;
      sample.frustumCulled = false;
      group.add(sample);
    }
    // A plain front-sided mesh also warms Three's default depth program.
    const plainDepth = new THREE.Mesh(geometry, this.poleMat);
    plainDepth.castShadow = true;
    plainDepth.frustumCulled = false;
    group.add(plainDepth);
    this.roadDetails.shaderSamples(group, geometry);
    this.decor.shaderSamples(group, geometry);
    const wires = new THREE.LineSegments(geometry, this.wireMat);
    wires.frustumCulled = false;
    group.add(wires);
    return {
      group,
      dispose: () => {
        for (const mesh of group.children) if (mesh instanceof THREE.InstancedMesh) mesh.dispose();
        geometry.dispose();
      },
    };
  }

  /**
   * One slice of the warm-up: about `budgetMs` of building, so a loading screen can keep moving.
   * Returns how many pieces are still to build (0 once the start is ready).
   */
  warmStep(camX: number, camZ: number, carS: number, budgetMs: number): number {
    // texture slices are far quicker than tiles: count them in bunches so the loading bar stays even
    return this.update(camX, camZ, carS, budgetMs, true) + Math.ceil(this.surfaceDetail.pending / 32);
  }

  /**
   * Grows the world around the camera, spending about `budgetMs` on new ground this frame.
   * Returns how many tiles (and the far ground) are still to build.
   */
  update(camX: number, camZ: number, carS: number, budgetMs = 2, warming = budgetMs === Infinity): number {
    if (this.surfaceDetail.pending) {
      const start = performance.now();
      this.surfaceDetail.step(warming ? budgetMs : 1);
      if (warming) budgetMs = Math.max(1, budgetMs - (performance.now() - start));
    }
    this.sceneryCentre.value.set(camX, camZ);
    this.motion.track(camX, camZ, performance.now(), this.cameraKnown ? this.horizonYaw : undefined);
    this.water.move(camX, camZ);
    const road = this.land.road;
    const before = road.samples;
    // Small extensions stay well ahead without a kilometre's work landing in one frame.
    if (road.length < carS + 6500) road.ensure(carS + (warming ? 7500 : 6628));
    // and keep its end out past everything built, far ground included: ground worked out before
    // the road came near it would have mountains where the road then runs. (A winding road
    // covers less ground than its length, and driving freely the car can head anywhere.)
    const clear = Math.SQRT2 * this.range.far * FAR_STEP + WILD_M + 300;
    for (let k = 0; k < (warming ? 40 : 4); k++) {
      const [ex, , ez] = road.sample(road.samples - 1, this.roadSample);
      if (Math.hypot(ex - camX, ez - camZ) > clear) break;
      road.ensure(road.length + (warming ? 1000 : 128));
    }
    if (road.samples !== before) this.roadGrew(before);
    if (road.samples !== before) this.footing.reset();
    this.updateRoad(carS, warming);
    const tx = Math.floor(camX / TILE);
    const tz = Math.floor(camZ / TILE);
    if ((camX - this.plantCentre.x) ** 2 + (camZ - this.plantCentre.y) ** 2 > SCENERY_LOOKAHEAD ** 2) {
      this.plantCentre.set(camX, camZ);
      this.plantsDirty = true;
    }
    if (this.viewMask && viewChanged(this.viewMask, this.lastViewKey)) this.viewDirty = true;
    if (tx === this.camTile.x && tz === this.camTile.z && !this.plantsDirty && !this.tilesPending) {
      this.applyHorizonOcclusion();
      if (this.plantsDirty || this.viewDirty) this.fillPlants();
      return 0;
    }
    this.shadowEpoch++;
    const moved = tx !== this.camTile.x || tz !== this.camTile.z;
    if (moved) {
      this.distantDirty = true;
      this.water.resetBed(tx, tz);
    }
    this.camTile.x = tx;
    this.camTile.z = tz;

    // drop tiles that have fallen behind
    let prunedTile = false;
    const activeTiles = this.horizonTiles;
    for (let i = activeTiles.length - 1; i >= 0; i--) {
      const tile = activeTiles[i];
      const { ix, iz } = tile;
      if (Math.hypot(ix - tx, iz - tz) > this.range.ring + 1.2 || this.tileClosed(ix, iz)) {
        const key = `${ix},${iz}`;
        this.hiddenHorizon.delete(tile.mesh);
        this.group.remove(tile.mesh);
        this.tilePool.release(tile.mesh);
        this.tiles.delete(key);
        for (let j = iz - 1; j <= iz + 1; j++) for (let k = ix - 1; k <= ix + 1; k++) {
          const near = this.tiles.get(`${k},${j}`);
          if (near) this.unshaded.add(near);
        }
        activeTiles[i] = activeTiles[activeTiles.length - 1];
        activeTiles.pop();
        this.staleTiles.delete(key);
        this.relayFar();
        this.plantsDirty = true;
        this.distantDirty = true;
        prunedTile = true;
      } else if (moved) this.water.addTile(ix, iz, tile.mesh.geometry.getAttribute("position").array);
    }
    // once each, however many neighbours went (a tile dropped later in the loop is skipped)
    for (const { ix, iz } of this.unshaded) this.refreshContacts(ix, iz);
    this.unshaded.clear();
    if (prunedTile) this.invalidateHorizonState();
    // build the missing ones, nearest first
    const want = this.wanted;
    let count = 0;
    let keepWork = false;
    for (const tile of this.offsets) {
      const x = tx + tile.dx, z = tz + tile.dz;
      if (tile.x !== x || tile.z !== z) {
        tile.x = x;
        tile.z = z;
        tile.key = `${x},${z}`;
      }
      if ((this.tiles.has(tile.key) && !this.staleTiles.has(tile.key)) || this.tileClosed(x, z)) continue;
      if (this.tileWork?.key === tile.key) keepWork = true;
      tile.cost = warming ? tile.distance : aheadCost(tile.dx, tile.dz, this.motion.hx, this.motion.hz);
      want[count++] = tile;
    }
    want.length = count;
    want.sort(this.byCost);
    if (!warming && Number.isFinite(budgetMs)) budgetMs = streamBudget(budgetMs, this.motion.speed, this.fallingBehind());
    const t0 = performance.now();
    // a worker that stops answering would leave its tiles unbuilt for good: build them here instead
    if (this.workerWaiting() && t0 - this.workerHeard > WORKER_STALL_MS) this.dropTileWorker();
    const centre = `${tx},${tz}`;
    // a lay one tile out of date still beats none: only a jump, or a loading pass, drops it
    const far = this.farWork;
    if (far && (warming ? far.centre !== centre || this.farDirty : Math.max(Math.abs(far.tx - tx), Math.abs(far.tz - tz)) > 2)) this.cancelFar();
    if (this.tileWork && !keepWork) this.cancelTile();
    let built = 0;
    this.advanceFar(centre, warming, built, budgetMs, t0);
    // The worker only takes tiles past the car's own ring, so the ground underfoot never waits on it.
    const offload = this.tileWorker !== null && !warming;
    const spread = !warming && Number.isFinite(budgetMs);
    if (this.tileWorker) {
      this.tileQueue.retain(this.keepJob);
      for (const [key, { job }] of this.tileGround) if (!this.keepJob(job)) this.tileGround.delete(key);
    }
    // queued before any building, so the worker stays busy while a tile is being finished here
    if (offload) for (const { x: ix, z: iz, distance, key } of want) {
      if (distance > UNDERFOOT && this.tileWork?.key !== key && !this.tileGround.has(key) && !this.saved.has(key)) this.tileQueue.add(tileJob(this.land.seed, road.samples, ix, iz));
    }
    for (const { x: ix, z: iz, distance, key } of want) {
      if (this.tiles.has(key) && !this.staleTiles.has(key)) continue;
      if (!this.tileWork) {
        const ground = this.tileGround.get(key);
        if (!ground && offload && distance > UNDERFOOT && !this.saved.has(key)) continue;
        this.tileGround.delete(key);
        this.tileWork = { key, work: this.buildTileSteps(ix, iz, ground) };
      }
      if (!runSlice(this.tileWork.work, budgetMs - (performance.now() - t0))) break;
      this.cancelTile();
      // the far ground has to duck under this tile too
      this.relayFar();
      built++;
      this.plantsDirty = true;
      this.distantDirty = true;
      // Each new tile uploads its buffers on its first draw, so a budgeted frame publishes at most one
      // beyond the car's own ring; the rest follow a frame apart, long before the car gets near them.
      if (performance.now() - t0 >= budgetMs || (spread && distance > 1.5)) break;
    }
    if (!warming || built === want.length) {
      // The loading pass waits for complete coverage before lowering the far ground.
      this.advanceFar(centre, warming, built, budgetMs, t0);
    }
    if (this.tileWorker) {
      if (!this.workerWaiting()) this.workerHeard = t0;
      const pad = horizonPad(this.ambientTier);
      for (let r = this.tileQueue.next(this.tileCost); r; r = this.tileQueue.next(this.tileCost)) this.tileWorker.postMessage({ ...r, pad });
    }
    const left = want.length - built + (centre !== this.farCentre ? 1 : 0);
    this.applyHorizonOcclusion();
    if ((this.plantsDirty || this.viewDirty) && !(warming && left > 0)) this.fillPlants();
    this.tilesPending = left > 0;
    return left;
  }

  private advanceFar(centre: string, warming: boolean, built: number, budgetMs: number, start: number): void {
    const pending = this.wanted.length > built;
    if (this.farCentre === centre || (warming && pending)) return;
    const { x, z } = this.camTile;
    // two tiles out of date: it can't wait for the ground underfoot any longer (never true while unlaid)
    const lagging = Math.max(Math.abs(x - this.farTx), Math.abs(z - this.farTz)) >= 2;
    if (!warming && !lagging) for (const tile of this.wanted) {
      if (tile.distance <= 2.5 && !this.tiles.has(tile.key)) return;
    }
    if (!this.farWork && !warming && this.tileWorker && this.askFar(x, z)) return;
    if (!this.farWork) {
      this.farWork = { centre, tx: x, tz: z, work: this.buildFarSteps(x, z) };
      this.farDirty = false;
    }
    const work = this.farWork;
    const budget = Math.min(warming || !pending ? budgetMs : lagging ? 1 : 0.4, budgetMs - (performance.now() - start));
    if (runSlice(work.work, budget)) {
      this.farTx = work.tx;
      this.farTz = work.tz;
      this.farCentre = this.farDirty ? "" : work.centre;
      this.cancelFar();
    }
  }

  private relayFar(): void {
    this.farDirty = true;
    this.farCentre = "";
  }

  /** Is ground missing that the camera is heading into, more than just the newest rim of it? */
  private fallingBehind(): boolean {
    const { hx, hz } = this.motion;
    for (const tile of this.wanted) {
      if (tile.distance <= this.range.ring - 0.75 && tile.dx * hx + tile.dz * hz > 0) return true;
    }
    return false;
  }

  /**
   * Is a tile wholly in the closed part of the world behind the car? All of it well behind the
   * closed line, and no open road through it or near enough to shape it.
   */
  private tileClosed(ix: number, iz: number): boolean {
    const p = this.progress;
    if (!p) return false;
    const x0 = ix * TILE;
    const z0 = iz * TILE;
    if (!p.isBehind(x0, z0, NaN, 60) || !p.isBehind(x0 + TILE, z0, NaN, 60) || !p.isBehind(x0, z0 + TILE, NaN, 60) || !p.isBehind(x0 + TILE, z0 + TILE, NaN, 60)) return false;
    const near = this.land.road.samplesNear(x0 - REACH, z0 - REACH, x0 + TILE + REACH, z0 + TILE + REACH, 4);
    return !near.some((i) => i * STEP >= p.boundary - 60);
  }

  /**
   * Fresh road was laid. Normally that's far ahead of anything built; but if it came within
   * reach of ground already built (driving off the road and round to where it's going), that
   * ground was shaped without it: build it again.
   */
  private roadGrew(from: number) {
    // work in hand carries on unless the new road comes near enough to shape it
    if (this.tileWork) {
      const [ix, iz] = this.tileWork.key.split(",").map(Number);
      if (this.roadNear(ix, iz, from)) this.cancelTile();
    }
    const road = this.land.road;
    let stale = false;
    for (const [key, tile] of this.tiles) {
      const { ix, iz } = tile;
      // the new road reshapes the ground as far out as it calms the mountains, not just its banks
      if (!this.roadNear(ix, iz, from)) continue;
      this.staleTiles.add(key);
      this.saved.delete(key);
      stale = true;
    }
    // the far ground near it too: forget those lattice points, and lay the far ground again
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (let i = from; i < road.samples; i += 10) {
      const [x, , z] = road.sample(i, this.roadSample);
      x0 = Math.min(x0, x); z0 = Math.min(z0, z);
      x1 = Math.max(x1, x); z1 = Math.max(z1, z);
    }
    const reach = WILD_M + 10 * STEP + FAR_STEP;
    let farStale = false;
    for (const key of this.farSlot.keys()) {
      const x = (Math.floor(key / 200003) - 100000) * FAR_STEP; // farKey reversed
      const z = (key % 200003 - 100000) * FAR_STEP;
      if (x < x0 - reach || x > x1 + reach || z < z0 - reach || z > z1 + reach) continue;
      this.farSlot.delete(key);
      farStale = true;
    }
    if (this.farWork) {
      const half = this.range.far * FAR_STEP + TILE;
      const cx = (this.farWork.tx + 0.5) * TILE, cz = (this.farWork.tz + 0.5) * TILE;
      if (farStale || (cx + half > x0 - reach && cx - half < x1 + reach && cz + half > z0 - reach && cz - half < z1 + reach)) this.cancelFar();
    }
    this.fresh = this.fresh.filter(({ key }) => {
      const [ix, iz] = key.split(",").map(Number);
      return !this.roadNear(ix, iz, from);
    });
    if (farStale) this.farCentre = "";
    if (stale || farStale) this.invalidateHorizonState();
    if (stale) {
      this.plantsDirty = true;
      this.distantDirty = true;
    }
    this.onRoadGrew?.();
  }

  /** Tiles to use instead of building them ("ix,iz" → data), from an earlier visit. */
  private readonly saved = new Map<string, TileData>();
  /** Tiles built this visit that aren't saved yet. */
  private fresh: { key: string; data: TileData }[] = [];

  /** Hands over tiles saved on an earlier visit, to use instead of building them. */
  prime(tiles: Map<string, TileData>): void {
    for (const [k, v] of tiles) this.saved.set(k, v);
  }

  /** The tile keys within the ring around a point (to load from the cache before building). */
  static keysAround(x: number, z: number, RING = RANGES.medium.ring): string[] {
    const tx = Math.floor(x / TILE);
    const tz = Math.floor(z / TILE);
    const out: string[] = [];
    for (let dz = -RING - 1; dz <= RING + 1; dz++) for (let dx = -RING - 1; dx <= RING + 1; dx++) out.push(`${tx + dx},${tz + dz}`);
    return out;
  }

  /** Tiles built since last asked, to save. */
  takeFresh(): { key: string; data: TileData }[] {
    const out = this.fresh;
    this.fresh = [];
    return out;
  }

  /** Has road been laid within reach of a tile since sample `from`? (Then its saved ground is out of date.) */
  private roadNear(ix: number, iz: number, from: number): boolean {
    const road = this.land.road;
    for (let i = from; i < road.samples; i += 4) {
      const [x, , z] = road.sample(i, this.roadSample);
      if (x > ix * TILE - WILD_M && x < (ix + 1) * TILE + WILD_M && z > iz * TILE - WILD_M && z < (iz + 1) * TILE + WILD_M) return true;
    }
    return false;
  }

  /** Told when built ground had to be redone (anything caching heights should forget them). */
  onRoadGrew: (() => void) | null = null;

  private ambientTier: Tier = "medium";
  private readonly mask = new ContactMask();
  private readonly unshaded = new Set<Tile>();
  private readonly fineShading = { value: 0 };

  private refreshAround(ix: number, iz: number) {
    for (let j = iz-1; j <= iz+1; j++) for (let i = ix-1; i <= ix+1; i++) this.refreshContacts(i, j);
  }

  private refreshContacts(ix: number, iz: number) {
    const tile = this.tiles.get(`${ix},${iz}`);
    const fine = fineAmbient(this.ambientTier);
    if (!tile) return;
    const mask = this.mask;
    mask.reset(this.ambientTier, RES+1);
    const x = ix*TILE, z = iz*TILE;
    for (let j = iz-1; j <= iz+1; j++) for (let i = ix-1; i <= ix+1; i++) {
      const other = this.tiles.get(`${i},${j}`);
      if (!other) continue;
      for (const kind of ["pine","broad","rock","bush"] as const) {
        for (const band of other.ready![kind]) {
          const bx = band.x - x, bz = band.z - z;
          if (bx < -CONTACT_MARGIN || bz < -CONTACT_MARGIN || bx > TILE + CONTACT_MARGIN || bz > TILE + CONTACT_MARGIN) continue;
          const m = band.mats;
          const drawn = drawnCount(band.cols.length/3, this.range.density, band.fraction);
          for (let k = 0; k < drawn*16; k += 16) {
            mask.stamp(m[k+12]-x, m[k+14]-z, contactRadius(Math.hypot(m[k], m[k+2])*PLANT_RADIUS[kind], fine), TILE);
          }
        }
      }
    }
    for (const group of this.chunks.values()) {
      const a = group.userData.contacts as number[];
      if (a) for (let k = 0; k < a.length; k += 2) mask.stamp(a[k]-x, a[k+1]-z, fine ? 3 : 4.6, TILE, 0.6);
    }
    const attr = tile.mesh.geometry.getAttribute("bakedLight");
    for (let j = 0; j <= RES; j++) for (let i = 0; i <= RES; i++) {
      attr.setZ(j*(RES+1)+i, mask.sample(i/RES,j/RES));
    }
    attr.needsUpdate = true;
  }

  private refreshProps(group: THREE.Group) {
    const a = group.userData.contacts as number[];
    if (!a) return;
    const touched = new Set<Tile>();
    for (let k = 0; k < a.length; k += 2) {
      for (let j = Math.floor((a[k+1]-6)/TILE); j <= Math.floor((a[k+1]+6)/TILE); j++)
        for (let i = Math.floor((a[k]-6)/TILE); i <= Math.floor((a[k]+6)/TILE); i++) {
          const tile = this.tiles.get(`${i},${j}`);
          if (tile) touched.add(tile);
        }
    }
    for (const tile of touched) this.refreshContacts(tile.ix, tile.iz);
  }

  private buildTile(ix: number, iz: number) {
    for (const _ of this.buildTileSteps(ix, iz)) void _;
  }

  /** `ground` is the tile's sampling already done by the worker (the same numbers as done here). */
  private *buildTileSteps(ix: number, iz: number, ground?: { job: TileJob; data: TileResponse }): Generator<void> {
    const mesh = this.tilePool.acquire();
    mesh.visible = true;
    mesh.layers.enable(0);
    try {
      yield* this.fillTile(mesh, ix, iz, ground);
    } finally {
      if (!mesh.parent) this.tilePool.release(mesh);
    }
  }

  private *fillTile(mesh: THREE.Mesh, ix: number, iz: number, ground?: { job: TileJob; data: TileResponse }): Generator<void> {
    const dist = this.tileDist;
    const x0 = ix * TILE;
    const z0 = iz * TILE;
    const step = TILE / RES;
    const N = RES + 1;
    dist.prepare(x0, z0, x0 + TILE, z0 + TILE, WILD_M);
    // heights with a one-vertex border, so normals match across tile edges
    const B = N + 2;
    const key = `${ix},${iz}`;
    let saved = this.saved.get(key);
    if (saved && (saved.version !== TERRAIN_VERSION || saved.roadSamples > this.land.road.samples || saved.hs.length !== B * B || this.roadNear(ix, iz, saved.roadSamples))) saved = undefined;
    this.saved.delete(key);
    const sampled = saved ? undefined : ground;
    const hs = saved ? saved.hs : sampled ? sampled.data.hs : new Float32Array(B * B);
    const cols = saved ? saved.cols : sampled ? sampled.data.cols : new Float32Array(N * N * 3);
    const q = this.tileQuery;
    const vergeSamples = sampled ? sampled.data.verge : this.vergeScratch;
    for (let j = 0; j < (saved || sampled ? 0 : B); j++) {
      sampleTileRow(this.land, dist, x0, z0, step, N, j, hs, cols, vergeSamples, q);
      yield;
    }
    // Extend only the fine bake. Cached and worker heights retain their one-cell halo.
    const tier = this.ambientTier;
    const pad = horizonPad(tier);
    const stride = N + 2 * pad;
    const halo = sampled?.data.halo?.length === stride * stride ? sampled.data.halo : undefined;
    const horizon = pad === 1 ? hs : halo ?? new Float32Array(stride * stride);
    if (pad > 1 && !halo) {
      // The existing road query covers WILD_M beyond the tile, including this halo.
      for (let j = 0; j < stride; j++) {
        sampleHaloRow(this.land, dist, x0, z0, step, N, pad, j, hs, horizon, q);
        yield;
      }
    }
    const border = this.border;
    const geo = mesh.geometry;
    const scratch = (geo.userData as { scratch: { position: Float32Array; normal: Float32Array; color: Float32Array; verge: Float32Array } }).scratch;
    const pos = scratch.position;
    const nor = scratch.normal;
    const colors = scratch.color;
    const verge = scratch.verge;
    colors.set(cols);
    const light = (geo.getAttribute("bakedLight") as THREE.BufferAttribute).array as Uint8Array;
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const k = (j * N + i) * 3;
        const sky = skyVisibility(horizon, (j + pad) * stride + i + pad, stride, step, tier);
        light[k] = Math.round(255 * (1 - sky));
        light[k + 1] = Math.round(255 * Math.min(1, (cols[k] + cols[k + 1] + cols[k + 2]) / 3));
        light[k + 2] = 0;
        if (saved) {
          dist.terrainQuery(x0 + i * step, z0 + j * step, q);
          verge[j * N + i] = q[0] - (dist.lastIndex >= 0 ? roadHalfAt(dist.lastIndex * STEP) : ROAD_HALF);
        } else verge[j * N + i] = vergeSamples[j * N + i];
        const center = (j + 1) * B + i + 1;
        pos[k] = i * step;
        pos[k + 1] = hs[center];
        pos[k + 2] = j * step;
        const nx = hs[center - 1] - hs[center + 1];
        const nz = hs[center - B] - hs[center + B];
        const ny = 2 * step;
        const l = Math.hypot(nx, ny, nz);
        nor[k] = nx / l;
        nor[k + 1] = ny / l;
        nor[k + 2] = nz / l;
      }
      yield;
    }
    const blocks = ((mesh.userData.heightBlocks as HeightBlocks | undefined) ??= createHeightBlocks(4, 4));
    fillHeightBlocksFromGrid(blocks, hs, N, x0, z0, step, 16);
    // Sloped collars meet the coarse terrain; neighbouring tiles cover their inner joins.
    const coarse = this.coarse;
    coarse.clear();
    const coarseY = (x: number, z: number) => {
      const ix = Math.floor(x / FAR_STEP), iz = Math.floor(z / FAR_STEP);
      const u = x / FAR_STEP - ix, v = z / FAR_STEP - iz;
      const h = (a: number, b: number) => {
        const key = `${ix + a},${iz + b}`;
        let y = coarse.get(key);
        if (y === undefined) {
          const x = (ix + a) * FAR_STEP, z = (iz + b) * FAR_STEP;
          const [d, roadY] = dist.terrainQuery(x, z);
          y = this.land.height(x, z, d, roadY, FAR_STEP, dist.lastS);
          coarse.set(key, y);
        }
        return y;
      };
      return (u + v <= 1 ? h(0, 0) + u * (h(1, 0) - h(0, 0)) + v * (h(0, 1) - h(0, 0))
        : h(1, 1) + (1 - u) * (h(0, 1) - h(1, 1)) + (1 - v) * (h(1, 0) - h(1, 1))) - 0.6;
    };
    for (let i = 0; i < border.length; i++) {
      const top = border[i], bottom = N * N + i;
      const x = pos[top * 3], z = pos[top * 3 + 2];
      const bx = x + (x === 0 ? -16 : x === TILE ? 16 : 0);
      const bz = z + (z === 0 ? -16 : z === TILE ? 16 : 0);
      pos[bottom * 3] = bx;
      // Collar points lie on the footing lattice, so no interpolation or new road lookup is needed.
      dist.terrainQuery(x0 + bx, z0 + bz, q);
      const groundY = this.land.height(x0 + bx, z0 + bz, q[0], q[1], 4, dist.lastS);
      const by = Math.min(groundY, coarseY(x0 + bx, z0 + bz)) - 0.08;
      pos[bottom * 3 + 1] = by;
      pos[bottom * 3 + 2] = bz;
      addHeightSample(blocks, x0 + bx, z0 + bz, by);
      nor.copyWithin(bottom * 3, top * 3, top * 3 + 3);
      colors.copyWithin(bottom * 3, top * 3, top * 3 + 3);
      light.copyWithin(bottom * 3, top * 3, top * 3 + 3);
      verge[bottom] = verge[top];
      if (i % 8 === 7) yield;
    }
    const vertexCount = N * N + border.length;
    const tileStep = [TILE / 29788, 0.01, TILE / 29788];
    const fixedPos = quantizePositionsFixedStep(pos, 3, vertexCount, tileStep);
    const posPacked = fixedPos
      ? { attr: new THREE.Int16BufferAttribute(fixedPos.array, 3, true), decode: fixedPos.decode, maxError: fixedPos.maxError }
      : packedPositionsAttribute(pos, vertexCount);
    const norPacked = packedNormalsAttribute(nor, vertexCount);
    const colPacked = packedColorsAttribute(colors, vertexCount);
    geo.setAttribute("position", posPacked.attr);
    geo.setAttribute("normal", norPacked.attr);
    if (colPacked) geo.setAttribute("color", colPacked.attr);
    else geo.setAttribute("color", new THREE.BufferAttribute(colors.slice(0, vertexCount * 3), 3));
    geo.attributes.verge.needsUpdate = true;
    (geo.getAttribute("bakedLight") as THREE.BufferAttribute).needsUpdate = true;
    geo.userData.meshDecode = posPacked.decode;
    carryDecode(geo);
    geo.userData.packError = { position: posPacked.maxError, normal: norPacked.maxError, color: colPacked?.maxError ?? 0 };
    (geo.userData as Record<string, unknown>).originalAttributeBytes = vertexCount * (3 * 4 + 3 * 4 + 3 * 4 + 1 * 4);
    (geo.userData as Record<string, unknown>).packedAttributeBytes = measureAttributeBytes(geo);
    let minX=Infinity,minY=Infinity,minZ=Infinity,maxX=-Infinity,maxY=-Infinity,maxZ=-Infinity;
    for (let i = 0; i < vertexCount; i++) {
      const x=pos[i*3], y=pos[i*3+1], z=pos[i*3+2];
      if (x<minX) minX=x; if (y<minY) minY=y; if (z<minZ) minZ=z;
      if (x>maxX) maxX=x; if (y>maxY) maxY=y; if (z>maxZ) maxZ=z;
    }
    const box = geo.boundingBox ?? (geo.boundingBox = new THREE.Box3());
    box.min.set(minX,minY,minZ); box.max.set(maxX,maxY,maxZ);
    box.getBoundingSphere(geo.boundingSphere ?? (geo.boundingSphere = new THREE.Sphere()));
    mesh.layers.enable(REFLECTION_LAYER);
    mesh.position.set(x0, 0, z0);

    // Closer spacing inside groves, with open ground between them.
    const plants: Tile["plants"] = { pine: [], broad: [], bush: [], rock: [], grass: [], flower: [] };
    if (saved) for (const kind of ["pine", "broad", "bush", "rock"] as const) {
      const source = saved.plants[kind];
      for (let i = 0; i < source.length; i += 8) {
        dist.terrainQuery(source[i], source[i + 2], q);
        if (q[0] < roadsideClearance(dist.halfWidth, PLANT_RADIUS[kind] * source[i + 4])) continue;
        for (let j = 0; j < 8; j++) plants[kind].push(source[i + j]);
      }
    }
    const cells = saved ? 0 : Math.floor(TILE / 6);
    for (let j = 0; j < cells; j++) {
      for (let i = 0; i < cells; i++) {
        const rand = mulberry32(hash2(ix * cells + i, iz * cells + j, this.land.seed));
        const x = x0 + (i + rand()) * (TILE / cells);
        const z = z0 + (j + rand()) * (TILE / cells);
        dist.terrainQuery(x, z, q);
        if (q[0] < HIGHWAY_HALF + 6) continue;
        const g = this.land.ground(x, z, q[0], q[1], step, dist.lastS, dist.lastD);
        const roll = rand();
        let kind: TreeKind | null = null;
        const grove = smoothstep(-0.13, 0.18, this.woodland(x / 220, z / 220));
        const fx = (x - x0) / step, fz = (z - z0) / step;
        const ci = Math.floor(fx), cj = Math.floor(fz);
        const hi = (cj + 1) * B + ci + 1;
        const y = tileHeight(hs, hi, B, fx - ci, fz - cj);
        const slope = Math.hypot(hs[hi + 1] - hs[hi - 1], hs[hi + B] - hs[hi - B]) / (2 * step);
        const cover = Math.max(g.trees * 2.5, grove * (1 - g.dry * 0.9) * 0.92 * smoothstep(HIGHWAY_HALF + 10, HIGHWAY_HALF + 35, q[0])) * (1 - smoothstep(0.5, 1, slope));
        if (roll < Math.min(0.94, cover)) kind = g.dry > 0.55 ? "broad" : y > 100 || rand() < 0.35 ? "pine" : "broad";
        else if (roll > 0.985 - g.dry * 0.04) kind = g.dry > 0.6 && rand() < 0.6 ? "bush" : "rock";
        else if ((g.trees > 0.08 && roll > 0.96) || (q[0] < HIGHWAY_HALF + 15 && roll > 0.4)) kind = "bush";
        if (!kind || y < WATER_Y + 1 || ((kind === "pine" || kind === "broad") && y > 270)) continue;
        if (kind === "rock" && mulberry32(hash2(Math.floor(x / 90), Math.floor(z / 90), this.land.seed + 53))() > 0.35) continue;
        const scale = kind === "rock" ? 0.5 + rand() * 1.8 : 0.8 + rand() * rand() * 1.65;
        if (q[0] < roadsideClearance(dist.halfWidth, PLANT_RADIUS[kind] * scale)) continue;
        const tint = 0.82 + rand() * 0.36;
        const autumn = kind === "broad" ? g.dry : 0;
        // broadleaves turn gold in dry country
        plants[kind].push(x, y - 0.15, z, rand() * Math.PI * 2, scale, tint * (1 + autumn * 0.3), tint * (1 - autumn * 0.08), tint * (1 - autumn * 0.5));
      }
      yield;
    }
    // grass: a tuft every couple of metres where the ground is green, its height from the
    // tile's own lattice (the same triangles as the mesh), its colour from the ground's
    const toSrgb = (c: number) => Math.pow(c, 1 / 2.2);
    const gstep = 2.2;
    const gcells = Math.floor(TILE / gstep);
    const rand = mulberry32(hash2(ix, iz, this.land.seed + 99));
    for (let j = 0; j < gcells; j++) {
      for (let i = 0; i < gcells; i++) {
        const lx = (i + rand()) * gstep;
        const lz = (j + rand()) * gstep;
        const keep = rand();
        const fx = lx / step;
        const fz = lz / step;
        const ci = Math.min(RES - 1, Math.floor(fx));
        const cj = Math.min(RES - 1, Math.floor(fz));
        const u = fx - ci;
        const v = fz - cj;
        const y = tileHeight(hs, (cj + 1) * B + ci + 1, B, u, v);
        const k = (cj * N + ci) * 3;
        const r = cols[k], g = cols[k + 1], b = cols[k + 2];
        // Straw and verge grass also have little blue, even when red exceeds green.
        const green = g / Math.max(1e-4, r) - 1;
        const dryCover = verge[cj * N + ci] < 12 ? 0.68 : 0.42;
        const cover = b < g * 0.68 && y > WATER_Y + 1.9 ? dryCover : 0;
        if (keep > Math.max(cover, green >= 0.15 ? Math.min(0.75, green * 1.6) : 0) || y < WATER_Y + 0.8) continue;
        const x = x0 + lx;
        const z = z0 + lz;
        dist.query(x, z, q);
        const sc = 0.95 + rand() * 0.85;
        if (q[0] < roadsideClearance(dist.halfWidth, PLANT_RADIUS.grass * sc + 0.6)) continue;
        // Match the rendered triangle.
        const lower = u + v <= 1;
        const base = lower ? k : k + (N + 1) * 3;
        const a = Math.abs(1 - u - v), right = lower ? u : 1 - v, down = lower ? v : 1 - u;
        const red = cols[base] * a + cols[k + 3] * right + cols[k + N * 3] * down;
        const greenAtRoot = cols[base + 1] * a + cols[k + 4] * right + cols[k + N * 3 + 1] * down;
        const blue = cols[base + 2] * a + cols[k + 5] * right + cols[k + N * 3 + 2] * down;
        plants.grass.push(x, y - 0.02, z, rand() * Math.PI * 2, sc, toSrgb(red) * 1.05, toSrgb(greenAtRoot) * 1.09, toSrgb(blue));
        if (keep < 0.035) plants.flower.push(x + 0.2, y, z, rand() * Math.PI * 2, 0.7 + rand() * 0.6, 1, 0.95, 0.82 + rand() * 0.18);
      }
      yield;
    }
    const ready = {} as NonNullable<Tile["ready"]>;
    for (const kind of KINDS) {
      ready[kind] = yield* readyPlants(plants[kind], this.land.seed + KINDS.indexOf(kind), crownFor(kind));
      yield;
    }
    const previous = this.tiles.get(key);
    if (previous) {
      this.hiddenHorizon.delete(previous.mesh);
      this.group.remove(previous.mesh);
      this.tilePool.release(previous.mesh);
    }
    this.staleTiles.delete(key);
    this.group.add(mesh);
    finishHeightBlocks((mesh.userData.heightBlocks as HeightBlocks));
    const tile: Tile = { ix, iz, mesh, plants, ready, bounds: mesh.userData.heightBlocks as HeightBlocks };
    if (previous) {
      const list = this.horizonTiles;
      for (let i = 0; i < list.length; i++) { if (list[i] === previous) { list[i] = tile; break; } }
    } else {
      this.horizonTiles.push(tile);
    }
    this.tiles.set(key, tile);
    this.refreshAround(ix, iz);
    this.invalidateHorizonState();
    this.water.addTile(ix, iz, pos);
    if (!saved) {
      this.fresh.push({
        key,
        data: {
          version: TERRAIN_VERSION,
          hs,
          cols,
          plants: { pine: new Float32Array(plants.pine), broad: new Float32Array(plants.broad), bush: new Float32Array(plants.bush), rock: new Float32Array(plants.rock) },
          roadSamples: sampled ? sampled.job.roadSamples : this.land.road.samples,
        },
      });
    }
  }

  /** Hands the ground sampling of farther tiles to `worker`; if it ever fails, the main thread builds them all again. */
  useTileWorker(worker: Worker): void {
    this.tileWorker = worker;
    worker.onmessage = (e: MessageEvent<WorkerResponse>) => {
      this.workerHeard = performance.now();
      if ("far" in e.data) return this.takeFar(e.data);
      const job = this.tileQueue.accept(e.data.id, this.land.seed, this.land.road.samples);
      if (job && "hs" in e.data) this.tileGround.set(`${job.ix},${job.iz}`, { job, data: e.data });
    };
    // an answer that cannot be read never frees its slot, so treat it like a crash
    worker.onerror = worker.onmessageerror = () => this.dropTileWorker();
  }

  private workerWaiting(): boolean {
    return this.tileWorker !== null && (this.tileQueue.inFlight > 0 || this.farAsk !== null);
  }

  private dropTileWorker(): void {
    const worker = this.tileWorker;
    this.tileWorker = null;
    if (worker) {
      worker.onmessage = worker.onerror = worker.onmessageerror = null;
      worker.terminate();
    }
    this.tileQueue.clear();
    this.tileGround.clear();
    this.farAsk = null;
  }

  /**
   * Refills the instanced plants from the tiles near the camera. Each tile's matrices were worked
   * out when it was built; only the close meadow and solid trees need their distance checked.
   */
  private *tilePlants(kind: TreeKind) {
    const out = this.plantTile;
    for (const tile of this.tiles.values()) {
      out.ix = tile.ix;
      out.iz = tile.iz;
      out.ready = tile.ready![kind];
      yield out;
    }
  }

  private copyPlantBatches(src: PlantBatch<SlabCell>[], dst: PlantBatch<SlabCell>[]): PlantBatch<SlabCell>[] {
    dst.length = src.length;
    for (let i = 0; i < src.length; i++) {
      const s = src[i];
      const d = dst[i] ?? (dst[i] = { src: s.src, distance: 0, count: 0 });
      d.src = s.src;
      d.distance = s.distance;
      d.count = s.count;
    }
    return dst;
  }

  private copyTakes(src: number[], dst: number[]): number[] {
    dst.length = src.length;
    for (let i = 0; i < src.length; i++) dst[i] = src[i];
    return dst;
  }

  private plantCacheEntry(kind: TreeKind) {
    let entry = this.plantCache.get(kind);
    if (!entry) {
      entry = { near: [], nearTakes: [], nearShadowPrefix: 0, far: [], farTakes: [], nearReady: false, farReady: false };
      this.plantCache.set(kind, entry);
    }
    return entry;
  }

  private rebuildHorizon(): void {
    const bins = horizonBinsForTier(this.horizonTier);
    ensureHorizon(this.horizon, bins);
    clearHorizon(this.horizon, this.horizonCamX, this.horizonCamY, this.horizonCamZ, this.horizonYaw);
    this.horizonDirty = false;

    const tiles = this.horizonTiles;
    const cx = this.horizonCamX;
    const cz = this.horizonCamZ;
    for (let i = 1; i < tiles.length; i++) {
      const t = tiles[i];
      const dx = (t.ix + 0.5) * TILE - cx;
      const dz = (t.iz + 0.5) * TILE - cz;
      const d = dx * dx + dz * dz;
      let j = i - 1;
      while (j >= 0) {
        const o = tiles[j];
        const ox = (o.ix + 0.5) * TILE - cx;
        const oz = (o.iz + 0.5) * TILE - cz;
        if (ox * ox + oz * oz <= d) break;
        tiles[j + 1] = o;
        j--;
      }
      tiles[j + 1] = t;
    }

    const block = this.occluderBlock;
    for (let i = 0; i < tiles.length; i++) {
      const b = tiles[i].bounds;
      // only the ground the tile really has hides anything: its padding would claim cover over gaps
      const m = b.margin;
      if (!occluderFromAABB(block, cx, this.horizonCamY, cz, b.minX + m, b.minY, b.minZ + m, b.maxX - m, b.maxY, b.maxZ - m)) continue;
      if (block.nearDist < this.horizonExcludeRadius) continue;
      insertOccluder(this.horizon, block);
    }
  }

  private horizonOccluded(obj: object, minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number): boolean {
    if (!this.horizon.valid) {
      this.hiddenHorizon.delete(obj);
      return false;
    }
    const h = this.horizon;
    const dx = Math.max(minX - h.camX, 0, h.camX - maxX);
    const dz = Math.max(minZ - h.camZ, 0, h.camZ - maxZ);
    const nearDist = Math.hypot(dx, dz);
    if (nearDist < this.horizonExcludeRadius) {
      this.hiddenHorizon.delete(obj);
      return false;
    }
    const q = queryOcclusion(h, h.camX, h.camY, h.camZ, minX, minY, minZ, maxX, maxY, maxZ, this.occlusionQuery);
    if (q.uncertain || !q.occluded) {
      this.hiddenHorizon.delete(obj);
      return false;
    }
    const n = (this.hiddenHorizon.get(obj) ?? 0) + 1;
    this.hiddenHorizon.set(obj, n);
    return n >= 2;
  }

  private horizonOccludedPlant(minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number): boolean {
    if (this.horizonStableFrames < 2 || !this.horizon.valid) return false;
    const h = this.horizon;
    const dx = Math.max(minX - h.camX, 0, h.camX - maxX);
    const dz = Math.max(minZ - h.camZ, 0, h.camZ - maxZ);
    const nearDist = Math.hypot(dx, dz);
    if (nearDist < this.horizonExcludeRadius) return false;
    const q = queryOcclusion(h, h.camX, h.camY, h.camZ, minX, minY, minZ, maxX, maxY, maxZ, this.occlusionQuery);
    return !q.uncertain && q.occluded;
  }
  private readonly occludePlant = (minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number): boolean => this.horizonOccludedPlant(minX, minY, minZ, maxX, maxY, maxZ);

  private readonly propBounds = { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0 };
  private ensureHorizonHook(mesh: THREE.Object3D): void {
    const m = mesh as THREE.Object3D & {
      onBeforeRender?: (renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, geometry: THREE.BufferGeometry, material: THREE.Material, group: THREE.Group) => void;
      onAfterRender?: (renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, geometry: THREE.BufferGeometry, material: THREE.Material, group: THREE.Group) => void;
    };
    const ud = m.userData as { _horizonHooked?: boolean };
    if (ud._horizonHooked) return;
    ud._horizonHooked = true;
    const prev = m.onBeforeRender?.bind(m);
    const prevAfter = m.onAfterRender?.bind(m);
    m.onBeforeRender = (r, s, cam, g, mat, grp) => {
      prev?.(r, s, cam, g, mat, grp);
      hideHorizonOccluded.call(m, r, s, cam, g);
    };
    m.onAfterRender = (r, s, cam, g, mat, grp) => {
      restoreHorizonOccluded.call(m, r, s, cam, g);
      prevAfter?.(r, s, cam, g, mat, grp);
    };
  }
  private meshWorldBounds(mesh: THREE.Object3D, gx: number, gy: number, gz: number): { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number } | null {
    if (mesh instanceof THREE.InstancedMesh) {
      if (mesh.count <= 0) return null;
      const model = mesh.geometry;
      if (!model.boundingSphere) model.computeBoundingSphere();
      const cache = ((mesh.userData.horizonBounds as InstanceBounds | undefined) ??= createInstanceBounds());
      refreshInstanceBounds(cache, mesh.instanceMatrix.array, mesh.count, mesh.instanceMatrix.version, model.boundingSphere!);
      const b = this.propBounds;
      b.minX = gx + cache.minX; b.minY = gy + cache.minY; b.minZ = gz + cache.minZ;
      b.maxX = gx + cache.maxX; b.maxY = gy + cache.maxY; b.maxZ = gz + cache.maxZ;
      return b;
    }
    const geo = (mesh as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
    if (!geo) return null;
    if (!geo.boundingSphere && geo.boundingBox === null) geo.computeBoundingSphere();
    if (!geo.boundingSphere) geo.computeBoundingSphere();
    const bs = geo.boundingSphere;
    if (bs && bs.radius > 0) {
      const r = bs.radius;
      const b = this.propBounds;
      b.minX = gx + bs.center.x - r; b.maxX = gx + bs.center.x + r;
      b.minY = gy + bs.center.y - r; b.maxY = gy + bs.center.y + r;
      b.minZ = gz + bs.center.z - r; b.maxZ = gz + bs.center.z + r;
      return b;
    }
    if (!geo.boundingBox) geo.computeBoundingBox();
    const box = geo.boundingBox;
    if (!box) return null;
    const b = this.propBounds;
    b.minX = gx + box.min.x; b.maxX = gx + box.max.x;
    b.minY = gy + box.min.y; b.maxY = gy + box.max.y;
    b.minZ = gz + box.min.z; b.maxZ = gz + box.max.z;
    return b;
  }

  private propsOccluded = false;
  private readonly occludeChunk = (group: THREE.Group): void => {
    const children = group.children;
    const gx = group.position.x, gy = group.position.y, gz = group.position.z;
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      const ud = child.userData as { horizonOccludable?: boolean; horizonOccluded?: boolean };
      if (!ud.horizonOccludable) continue;
      this.ensureHorizonHook(child);
      const b = this.propsOccluded && child.visible ? this.meshWorldBounds(child, gx, gy, gz) : null;
      if (!b) {
        ud.horizonOccluded = false;
        this.hiddenHorizon.delete(child);
        continue;
      }
      ud.horizonOccluded = this.horizonOccluded(child, b.minX, b.minY, b.minZ, b.maxX, b.maxY, b.maxZ);
    }
  };

  private applyHorizonOcclusion(): void {
    if (!this.cameraKnown) return;
    if (this.horizonDirty) this.rebuildHorizon();
    this.horizonStableFrames++;
    if (this.horizonStableFrames === 2) this.viewDirty = true;
    const terrainOcclusion = this.horizonTier >= 1;
    const tiles = this.horizonTiles;
    for (let i = 0; i < tiles.length; i++) {
      const tile = tiles[i];
      const b = tile.bounds;
      const occluded = terrainOcclusion && this.horizonOccluded(tile.mesh, b.minX, b.minY, b.minZ, b.maxX, b.maxY, b.maxZ);
      tile.mesh.visible = true;
      (tile.mesh.userData as { horizonOccluded?: boolean }).horizonOccluded = occluded;
    }
    if (this.far) {
      const far = this.far;
      const box = (far.userData.horizonBounds as { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number } | undefined);
      let occluded = false;
      if (box && terrainOcclusion) {
        occluded = this.horizonOccluded(far, box.minX, box.minY, box.minZ, box.maxX, box.maxY, box.maxZ);
      } else {
        this.hiddenHorizon.delete(far);
      }
      far.visible = true;
      (far.userData as { horizonOccluded?: boolean }).horizonOccluded = occluded;
    }
    this.propsOccluded = terrainOcclusion;
    this.chunks.forEach(this.occludeChunk);
  }

  private fillPlants() {
    const viewDirty = this.viewDirty;
    const contentDirty = this.plantsDirty;
    const distantContentDirty = this.distantDirty;
    const refreshDistant = distantContentDirty || viewDirty;
    this.plantsDirty = false;
    this.distantDirty = false;
    this.viewDirty = false;
    const [start, end] = this.groundQuality.value > 0.5 ? DETAILED_LOD : PLAIN_LOD;
    const selection = this.plantSelection;
    selection.camTile = this.camTile;
    selection.start = start;
    selection.end = end;
    selection.density = this.range.density;
    selection.reach = this.sceneryReach.value;
    const diag = this.diagnostics?.enabled ? this.diagnostics : null;
    if (diag) {
      this.batchStats.poolMisses = 0;
      this.batchStats.rejectedBatches = 0;
    }
    const stats = diag ? this.batchStats : undefined;
    for (const kind of KINDS) {
      const meadow = kind === "grass" || kind === "flower";
      selection.meadow = meadow;
      selection.ringLimit = meadow ? this.range.grass : this.range.ring + 0.5;
      const mesh = this.plants[kind];
      const slab = this.slabs.get(mesh)!;
      const cache = this.plantCacheEntry(kind);
      const main = this.viewMask?.main.planes;
      const shadow = this.viewMask?.shadow.planes;
      const reflection = this.viewMask?.reflection.planes;
      const perInstance = this.groundQuality.value > 0.5 && !meadow && (kind === "pine" || kind === "broad" || kind === "rock");
      if (contentDirty || !cache.nearReady) {
        selection.distant = false;
        selection.tiles = this.tilePlants(kind);
        const near = selectPlantBatches(selection, this.plantBands, this.plantPool, stats);
        const packedNear = packPlantBatches(near, mesh.instanceMatrix.count, mesh.castShadow, this.plantTakes, this.plantPacked, stats, this._shadowCasterDistance);
        this.copyPlantBatches(near, cache.near);
        this.copyTakes(this.plantTakes, cache.nearTakes);
        cache.nearShadowPrefix = packedNear.shadowCount;
        cache.nearReady = true;
      }
      mesh.userData.shadowCount = cache.nearShadowPrefix;
      let nearCull: PlantCull | undefined;
      if (main) {
        const c = this._nearCull;
        c.main = main; c.shadow = shadow; c.reflection = reflection; c.perInstance = perInstance; c.shadowPrefix = mesh.castShadow ? cache.nearShadowPrefix : 0;
        c.occluded = this.horizonTier >= 1 ? this.occludePlant : undefined;
        nearCull = c;
      }
      let cullAt = diag ? performance.now() : 0;
      slab.write(cache.near, cache.nearTakes, nearCull);
      if (diag) diag.add("cullMs", performance.now() - cullAt);
      if (nearCull) mesh.userData.shadowCount = slab.shadowCount;

      const distant = this.distantPlants[kind];
      if (!distant) continue;
      if (distantContentDirty || !cache.farReady) {
        selection.distant = true;
        selection.tiles = this.tilePlants(kind);
        const far = selectPlantBatches(selection, this.plantBands, this.plantPool, stats);
        packPlantBatches(far, CAP[kind], false, this.plantTakes, this.plantPacked, stats);
        this.copyPlantBatches(far, cache.far);
        this.copyTakes(this.plantTakes, cache.farTakes);
        cache.farReady = true;
      }
      if (!refreshDistant) continue;
      let farCull: PlantCull | undefined;
      if (main) {
        const c = this._farCull;
        c.main = main; c.reflection = reflection; c.perInstance = false; c.shadowPrefix = 0;
        c.occluded = this.occludePlant;
        farCull = c;
      }
      cullAt = diag ? performance.now() : 0;
      distant.write(cache.far, cache.farTakes, farCull);
      if (diag) diag.add("cullMs", performance.now() - cullAt);
    }
    if (diag) {
      diag.add("poolMisses", this.batchStats.poolMisses);
      diag.add("rejectedBatches", this.batchStats.rejectedBatches);
      let uploads = 0;
      for (let i = 0; i < this.plantSlabs.length; i++) uploads += this.plantSlabs[i].uploadedBytes;
      diag.add("uploadedBytes", Math.max(0, uploads - this.reportedUploads));
      this.reportedUploads = uploads;
    }
  }

  /** A slot in `farData` for lattice point `key`. */
  private farStore(key: number): number {
    if (this.farNext === FAR_SLOTS) {
      // full: start again (only points still in view get worked out again)
      this.farSlot.clear();
      this.farNext = 0;
    }
    this.farSlot.set(key, this.farNext);
    return this.farNext++;
  }

  /**
   * Sends the far window's unsampled lattice points round (tx, tz) to the worker. True while some
   * are out there, false when every point is already known and the far ground can be laid at once.
   */
  private askFar(tx: number, tz: number): boolean {
    if (this.farAsk) return true;
    const H = this.range.far, F = H * 2 + 1;
    const gx0 = Math.round(((tx + 0.5) * TILE) / FAR_STEP) - H;
    const gz0 = Math.round(((tz + 0.5) * TILE) / FAR_STEP) - H;
    const missing: number[] = [];
    for (let j = 0; j < F; j++) for (let i = 0; i < F; i++) if (!this.farSlot.has(farKey(gx0 + i, gz0 + j))) missing.push(gx0 + i, gz0 + j);
    if (!missing.length) return false;
    const job = tileJob(this.land.seed, this.land.road.samples, gx0, gz0);
    const ask: FarRequest = { far: true, id: ++this.farAsks, job, size: F, step: FAR_STEP, points: Int32Array.from(missing) };
    if (!this.workerWaiting()) this.workerHeard = performance.now();
    this.farAsk = { id: ask.id, job, points: ask.points };
    this.tileWorker!.postMessage(ask);
    return true;
  }

  /** Keeps the worker's far points unless the road grew since they were asked for (it may have reshaped them). */
  private takeFar(r: WorkerResponse): void {
    const ask = this.farAsk;
    if (!ask || ask.id !== r.id) return;
    this.farAsk = null;
    if (!("data" in r) || ask.job.roadSamples !== this.land.road.samples) return;
    const { points } = ask, d = this.farData;
    for (let k = 0; k < points.length; k += 2) {
      const key = farKey(points[k], points[k + 1]);
      if (this.farSlot.has(key)) continue;
      const o = this.farStore(key) * 4;
      d[o] = r.data[k * 2]; d[o + 1] = r.data[k * 2 + 1]; d[o + 2] = r.data[k * 2 + 2]; d[o + 3] = r.data[k * 2 + 3];
    }
  }

  private buildFar(tx: number, tz: number) {
    for (const _ of this.buildFarSteps(tx, tz)) void _;
  }

  private *buildFarSteps(tx: number, tz: number): Generator<void> {
    const FAR_HALF = this.range.far;
    const F = FAR_HALF * 2 + 1;
    const cx = Math.round(((tx + 0.5) * TILE) / FAR_STEP);
    const cz = Math.round(((tz + 0.5) * TILE) / FAR_STEP);
    const geo = this.far.geometry;
    const { pos, col, heights, normals } = this.farStage;
    // Duck only under tiles that have actually arrived, including on the circular rim.
    const covered = (x: number, z: number) => this.tiles.has(`${Math.floor(x / TILE)},${Math.floor(z / TILE)}`);
    let prepared = false;
    const q = this.farQuery;
    const ox = (cx - FAR_HALF) * FAR_STEP;
    const oz = (cz - FAR_HALF) * FAR_STEP;
    for (let j = 0; j < F; j++) {
      for (let i = 0; i < F; i++) {
        const gx = cx - FAR_HALF + i;
        const gz = cz - FAR_HALF + j;
        const key = farKey(gx, gz);
        let slot = this.farSlot.get(key);
        const x = gx * FAR_STEP;
        const z = gz * FAR_STEP;
        if (slot === undefined) {
          if (!prepared) {
            this.farDist.prepare(ox, oz, ox + F * FAR_STEP, oz + F * FAR_STEP, WILD_M);
            prepared = true;
          }
          slot = this.farStore(key);
          sampleFarPoint(this.land, this.farDist, x, z, FAR_STEP, this.farData, slot * 4, q);
        }
        const d = this.farData;
        const y = d[slot * 4];
        const inside = covered(x - FAR_STEP, z - FAR_STEP) && covered(x + FAR_STEP, z - FAR_STEP) && covered(x - FAR_STEP, z + FAR_STEP) && covered(x + FAR_STEP, z + FAR_STEP);
        const k = j * F + i;
        heights[k] = y;
        pos.setXYZ(k, x - ox, inside ? y - 14 : y - 0.6, z - oz);
        col.setXYZ(k, d[slot * 4 + 1], d[slot * 4 + 2], d[slot * 4 + 3]);
        if (i % 8 === 7) yield;
      }
      yield;
    }
    for (let j = 0; j < F; j++) {
      const back = Math.max(0, j - 1), front = Math.min(F - 1, j + 1);
      for (let i = 0; i < F; i++) {
        const left = Math.max(0, i - 1), right = Math.min(F - 1, i + 1);
        const nx = (heights[j * F + left] - heights[j * F + right]) / ((right - left) * FAR_STEP);
        const nz = (heights[back * F + i] - heights[front * F + i]) / ((front - back) * FAR_STEP);
        const length = Math.hypot(nx, 1, nz);
        const k = (j * F + i) * 3;
        normals[k] = nx / length;
        normals[k + 1] = 1 / length;
        normals[k + 2] = nz / length;
      }
      yield;
    }
    if (geo !== this.far.geometry) return;
    this.fogTerrain.load(heights, F, cx - FAR_HALF, cz - FAR_HALF);
    this.fogField.origin.set(this.fogTerrain.gx0, this.fogTerrain.gz0);
    this.fogField.texture.magFilter = this.fogField.texture.minFilter = THREE.LinearFilter;
    this.fogField.texture.needsUpdate = true;
    this.fogField.ready = true;
    const size = F * F * 3;
    geo.attributes.position.array.set(pos.array.subarray(0, size));
    geo.attributes.color.array.set(col.array.subarray(0, size));
    geo.attributes.normal.array.set(normals.subarray(0, size));
    geo.attributes.position.needsUpdate = geo.attributes.color.needsUpdate = geo.attributes.normal.needsUpdate = true;
    const light = geo.getAttribute("bakedLight") as THREE.BufferAttribute;
    const fine = fineAmbient(this.ambientTier);
    for (let j = 0; j < F; j++) {
      for (let i = 0; i < F; i++) light.setX(j * F + i, fine ? farCavity(heights, F, i, j, FAR_STEP) : 0);
    }
    light.needsUpdate = true;
    geo.computeBoundingSphere();
    let minY = Infinity, maxY = -Infinity;
    const pa = geo.attributes.position.array as Float32Array;
    for (let i = 0; i < F * F; i++) {
      const y = pa[i * 3 + 1];
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    this.far.userData.horizonBounds = { minX: ox, minY, minZ: oz, maxX: ox + (F - 1) * FAR_STEP, maxY, maxZ: oz + (F - 1) * FAR_STEP };
    this.far.position.set(ox, 0, oz);
    this.far.visible = true;
    this.far.layers.enable(0);
    this.hiddenHorizon.delete(this.far);
    if (this.previousFar) {
      this.hiddenHorizon.delete(this.previousFar);
      this.group.remove(this.previousFar);
      this.previousFar.geometry.dispose();
      this.previousFar = null;
    }
  }

  private cancelTile(): void {
    this.tileWork?.work.return(undefined);
    this.tileWork = null;
  }

  private cancelFar(): void {
    this.farWork?.work.return(undefined);
    this.farWork = null;
  }

  private cancelChunk(): void {
    this.chunkWork?.work.return(undefined);
    this.chunkWork = null;
  }

  private readonly roadWindow = { first: 0, last: 0, carS: 0 };

  private readonly updateChunk = (g: THREE.Group, c: number) => {
    const { first, last, carS } = this.roadWindow;
    if (c < first || c > last) {
      this.evictChunk(c, g);
      return;
    }
    const distant = Math.abs(c * CHUNK * STEP - carS) > (this.range.ring > 3 ? 1000 : 400);
    if (g.userData.distant === distant) return;
    g.userData.distant = distant;
    for (let i = 0; i < g.children.length; i++) {
      const child = g.children[i];
      if (child instanceof THREE.InstancedMesh || child instanceof THREE.LineSegments) child.visible = !distant;
    }
  };

  private updateRoad(carS: number, warming = false) {
    // (never behind the closed line: the road there is gone)
    const first = Math.max(0, Math.floor((carS - 300) / (CHUNK * STEP)), Math.floor((this.progress?.boundary ?? 0) / (CHUNK * STEP)));
    const last = Math.floor((carS + 1500) / (CHUNK * STEP));
    this.roadWindow.first = first;
    this.roadWindow.last = last;
    this.roadWindow.carS = carS;
    this.chunks.forEach(this.updateChunk);
    if (this.chunkWork && (this.chunkWork.index < first || this.chunkWork.index > last)) this.cancelChunk();
    const tier = decorTier(this.range.ring);
    if (warming) {
      this.cancelChunk();
      for (let c = this.nextChunk(first, last, carS, tier); c !== null; c = this.nextChunk(first, last, carS, tier)) this.buildChunk(c);
    } else {
      const c = this.chunkWork ? null : this.nextChunk(first, last, carS, tier);
      if (c !== null) this.chunkWork = { index: c, work: this.buildChunkSteps(c) };
      if (this.chunkWork && runSlice(this.chunkWork.work, 0.8)) this.cancelChunk();
    }
    for (let c = first; c <= last; c++) {
      const g = this.chunks.get(c);
      if (g) showDecor(g.userData.decor as DecorBatch[], carS, tier);
    }
  }

  /** The next piece of road to build: a missing one, else one in reach that lacks this tier's decoration. */
  private nextChunk(first: number, last: number, carS: number, tier: number): number | null {
    const length = CHUNK * STEP;
    // the road from the car onward first, then what is behind it
    const here = Math.min(last, Math.max(first, Math.floor(carS / length)));
    for (let c = here; c <= last; c++) if (!this.chunks.has(c)) return c;
    for (let c = here - 1; c >= first; c--) if (!this.chunks.has(c)) return c;
    for (let c = first; c <= last; c++) {
      if (this.chunks.get(c)!.userData.decorTier >= tier) continue;
      if (Math.max(c * length - carS, carS - (c + 1) * length) <= DECOR_RADIUS[tier]) return c;
    }
    return null;
  }

  private evictChunk(c: number, g: THREE.Group): void {
    this.group.remove(g);
    this.decor.release((g.userData.decor ?? []) as DecorBatch[]);
    this.releaseRoad(g);
    this.chunks.delete(c);
    this.refreshProps(g);
  }

  sampleAcoustics(x: number, y: number, z: number, out: AcousticSample): void {
    out.overhead = out.wall = out.passing = Infinity;
    for (let i = 0; i < this.group.children.length; i++) {
      const child = this.group.children[i];
      const acoustics = child.userData.acoustics as AcousticChunk | undefined;
      if (acoustics) acoustics.sample(x - child.position.x, y - child.position.y, z - child.position.z, out);
    }
  }

  private buildChunk(c: number): THREE.Group {
    const work = this.buildChunkSteps(c);
    let result = work.next();
    while (!result.done) result = work.next();
    return result.value;
  }

  private readonly hillsAt = (x: number, z: number) => this.land.hills(x, z);
  private readonly supportAt = (x: number, z: number) => this.land.supportHeight(x, z);
  private readonly terrainAt = (x: number, z: number) => this.footing.groundY(x, z).y;
  private readonly elevated = (p: RoadPoint) => bridgeAt(p, this.hillsAt, this.supportAt);

  private createRoadSlot() {
    const group = new THREE.Group();
    const details = this.roadDetails.createSlot(CHUNK * STEP);
    const piers = new THREE.InstancedMesh(this.pierGeo, this.pierMat, CHUNK + 5);
    const timberPosts = new THREE.InstancedMesh(this.railPostGeo, this.timberPostMat, CHUNK + 2);
    const railPosts = new THREE.InstancedMesh(this.railPostGeo, this.railPostMat, CHUNK + 2);
    const railRefl = new THREE.InstancedMesh(this.reflectorGeo, this.reflectorMat, CHUNK / 5 + 4);
    const signPosts = new THREE.InstancedMesh(this.signPostGeo, this.signPostMat, Math.ceil(CHUNK / 8) + 2);
    const poles = new THREE.InstancedMesh(this.poleGeo, this.poleMat, 4);
    const posts = new THREE.InstancedMesh(this.postGeo, this.postMat, 4 + familyCapacity("markers", CHUNK * STEP));
    const refl = new THREE.InstancedMesh(this.reflectorGeo, this.reflectorMat, 4);
    const boards: [THREE.InstancedMesh, THREE.InstancedMesh] = [
      new THREE.InstancedMesh(this.signGeo, this.chevronMats[0], Math.ceil(CHUNK / 8) + 2),
      new THREE.InstancedMesh(this.signGeo, this.chevronMats[1], Math.ceil(CHUNK / 8) + 2),
    ];
    const nb = [0, 0];
    const tint = new THREE.Color();
    posts.setColorAt(0, tint);
    poles.setColorAt(0, tint);
    const instances = [piers, timberPosts, railPosts, railRefl, signPosts, poles, posts, refl, ...boards, details.joints, details.strips, details.frames];
    for (const m of [posts, signPosts, poles, ...boards, details.joints, details.strips, details.frames]) m.userData.horizonOccludable = true;
    details.labelMesh.userData.horizonOccludable = true;
    const cols = SECTION.length;
    const geo = streamGeometry((CHUNK + 1) * cols, { position: 3, normal: 3, uv: 2, color: 3, bankBlend: 1, kerbBlend: 1, cobbleBlend: 1 });
    const idx: number[] = [];
    for (let i = 0; i < CHUNK; i++) {
      for (let k = 0; k < cols - 1; k++) {
        const a = i * cols + k;
        idx.push(a, a + 1, a + cols, a + 1, a + cols + 1, a + cols);
      }
    }
    geo.setIndex(idx);
    const mesh = new THREE.Mesh(geo, this.roadMat);
    const syncDecode = (m: THREE.Mesh, mat: THREE.Material) => {
      syncMeshDecode(m, mat);
      const depth = (m as unknown as { customDepthMaterial?: THREE.Material }).customDepthMaterial;
      if (depth) syncMeshDecode(m, depth);
    };
    mesh.onBeforeRender = (_r, _s, _c, _g, mat) => { syncDecode(mesh, mat as THREE.Material); };
    // At most one split per interval, eight points per bank ring on each side.
    const bank = new THREE.Mesh(streamGeometry(2 * (2 * CHUNK + 1) * 8, { position: 3, normal: 3, color: 3, verge: 1 }, 2 * CHUNK * 7 * 6), this.terrainMat);
    bank.geometry.setAttribute("bakedLight", new THREE.BufferAttribute(new Uint8Array(2 * (2 * CHUNK + 1) * 8 * 3), 3, true));
    bank.onBeforeRender = (_r, _s, _c, _g, mat) => { syncDecode(bank, mat as THREE.Material); };
    const edge = new THREE.Mesh(streamGeometry(CHUNK * 30, { position: 3, normal: 3 }), this.wallMats.jersey);
    edge.onBeforeRender = (_r, _s, _c, _g, mat) => { syncDecode(edge, mat as THREE.Material); };
    const barrier = (segments: number, mat: THREE.Material) => {
      const m = new THREE.Mesh(streamGeometry(CHUNK * 12 * segments, { position: 3, normal: 3, uv: 2 }), mat);
      m.onBeforeRender = (_r, _s, _c, _g, material) => { syncDecode(m, material as THREE.Material); };
      return m;
    };
    const barriers: Record<string, THREE.Mesh> = {
      steel: barrier(4, this.railMat), stone: barrier(3, this.wallMats.stone),
      timber: barrier(3, this.wallMats.timber), jersey: barrier(7, this.wallMats.jersey),
    };
    const lines = new THREE.LineSegments(streamGeometry(96, { position: 3 }), this.wireMat);
    const surfaces = [mesh, bank, edge, ...Object.values(barriers), lines, details.labelMesh];
    const deck: number[] = [], cutting: number[] = [], obstacles: number[] = [];
    const beamCounts: Record<string, number> = { steel: 0, jersey: 0, stone: 0, timber: 0 };
    const quad = new Array<number[]>(6);
    const rings = Array.from({ length: 2 }, () => Array.from({ length: 9 }, () => [0, 0, 0, 0, 0]));
    const slot = {
      deck, cutting, obstacles, acoustics: new AcousticChunk(deck, cutting, obstacles),
      writeProp: propWriter(group.position),
      markers: decorBatch("markers", [], new Float32Array(posts.instanceMatrix.count * 16),
        new Float32Array(posts.instanceMatrix.count * 3), posts),
      beamCounts, rings, quad, reflected: [] as THREE.Object3D[],
      group, nb, details, instances, surfaces, mesh, bank, edge, barriers, lines,
      piers, timberPosts, railPosts, railRefl, signPosts, poles, posts, refl, boards, tint,
      matrix: new THREE.Matrix4(), scale: new THREE.Vector3(), dist: new RoadDistance(this.land.road),
    };
    this.roadSlots.set(group, slot);
    return slot;
  }

  private releaseRoad(group: THREE.Group): void {
    const slot = this.roadSlots.get(group)!;
    group.clear();
    group.userData.distant = false;
    group.userData.acoustics = group.userData.reflected = group.userData.decor = undefined;
    for (const mesh of slot.instances) {
      this.hiddenHorizon.delete(mesh);
      const ud = mesh.userData as { horizonOccluded?: boolean; _savedCount?: number; _drStart?: number; _drCount?: number; horizonBounds?: unknown };
      ud.horizonOccluded = false;
      ud._savedCount = undefined;
      ud._drStart = undefined;
      ud._drCount = undefined;
      ud.horizonBounds = undefined;
      mesh.count = 0;
      mesh.visible = true;
    }
    for (const mesh of slot.surfaces) {
      this.hiddenHorizon.delete(mesh);
      const ud = mesh.userData as { horizonOccluded?: boolean; _savedCount?: number; _drStart?: number; _drCount?: number; horizonBounds?: unknown };
      ud.horizonOccluded = false;
      ud._savedCount = undefined;
      ud._drStart = undefined;
      ud._drCount = undefined;
      ud.horizonBounds = undefined;
      mesh.geometry.setDrawRange(0, 0);
      mesh.visible = true;
    }
    this.roadPool.release(slot);
  }

  private *buildChunkSteps(c: number): Generator<void, THREE.Group> {
    const slot = this.roadPool.acquire();
    try {
      return yield* this.fillChunk(c, slot);
    } finally {
      if (!slot.group.parent) this.releaseRoad(slot.group);
    }
  }

  private *fillChunk(c: number, slot: ReturnType<World["createRoadSlot"]>): Generator<void, THREE.Group> {
    for (const surface of slot.surfaces) restoreStreamGeometry(surface.geometry);
    const { group, mesh, bank, edge, lines, dist, piers, timberPosts, railPosts, railRefl, signPosts, poles, posts, refl, boards, tint } = slot;
    const elevated = this.elevated;
    const road = this.land.road;
    const i0 = c * CHUNK;
    const origin = road.at(i0 * STEP);
    const ox = origin.x;
    const oy = origin.y;
    const oz = origin.z;
    dist.prepare(ox - 30, oz - 30, ox + 130, oz + 130, WILD_M);
    const clear = (x: number, z: number, radius: number) => dist.terrainQuery(x, z)[0] >= roadsideClearance(dist.halfWidth, radius);
    const cols = SECTION.length;
    const geo = mesh.geometry;
    const { position, uv, color: roadColors, kerbBlend, bankBlend, cobbleBlend } = geo.attributes;
    let vertex = 0;
    for (let i = 0; i <= CHUNK; i++) {
      const s = (i0 + i) * STEP;
      const p = road.at(s, this.pt);
      const rx = -Math.sin(p.heading), rz = Math.cos(p.heading);
      const surface = roadSurfaceAt(s, elevated(p), p.halfWidth ?? ROAD_HALF);
      for (const [baseD, dy, u] of SECTION) {
        const half = p.halfWidth!;
        const d = Math.abs(baseD) <= ROAD_HALF ? baseD * half / ROAD_HALF : Math.sign(baseD) * (Math.abs(baseD) + half - ROAD_HALF);
        position.setXYZ(vertex, p.x + rx * d - ox, surfaceY(p, d) + dy - oy, p.z + rz * d - oz);
        uv.setXY(vertex, u, s / DASH_PERIOD);
        kerbBlend.setX(vertex, highwayAt(s));
        bankBlend.setX(vertex, surface === "bridge" ? 0 : 1);
        cobbleBlend.setX(vertex, surface === "bridge" ? 0 : cobbleAt(s));
        const phase = s / 37;
        const patch = 1 - 0.09 * Math.pow(Math.max(0, Math.sin(phase) * Math.sin(phase * 0.71 + u * 9)), 4);
        const tint = surface === "fresh" ? 0.82 : surface === "concrete" ? 1.4 : surface === "bridge" ? 1.18 : 1;
        const color = Math.abs(baseD) <= ROAD_HALF && u > 0.12 && u < 0.88 && Math.abs(u - 0.5) > 0.025 ? tint * patch : 1;
        roadColors.setXYZ(vertex++, color, color, color);
      }
    }
    publishGeometry(geo, (CHUNK + 1) * cols, geo.index!.count, { pack: true, maxPositionError: 0.002, positionStep: [1 / 256, 1 / 256, 1 / 256], origin: [ox, oy, oz] });
    yield;
    group.position.set(ox, oy, oz);
    // a solid centre line through the bends, dashed on the straights
    let kMax = 0;
    for (let i = 0; i <= CHUNK; i += 5) kMax = Math.max(kMax, Math.abs(road.curvatureAt((i0 + i) * STEP)));
    mesh.material = origin.halfWidth! > 6 ? this.highwayMat : kMax > 1 / 350 ? this.roadMatSolid : this.roadMat;
    mesh.receiveShadow = true;
    group.add(mesh);

    const { deck, cutting, obstacles, beamCounts, rings, reflected } = slot;
    deck.length = cutting.length = obstacles.length = reflected.length = 0;
    for (const kind in beamCounts) beamCounts[kind] = 0;
    const bg = bank.geometry;
    let bankVertices = 0, bankIndices = 0;
    const writeRing = (ring: number[][]) => {
      const first = bankVertices;
      for (const point of ring) {
        const x = point[0] + ox, z = point[2] + oz;
        const [d, y] = dist.terrainQuery(x, z);
        const color = this.land.ground(x, z, d, y, 4, dist.lastS, dist.lastD).color;
        bg.attributes.position.setXYZ(bankVertices, point[0], point[1], point[2]);
        bg.attributes.color.setXYZ(bankVertices, lin(color[0]), lin(color[1]), lin(color[2]));
        bg.attributes.verge.setX(bankVertices++, d - dist.halfWidth);
      }
      return first;
    };
    const details = group.children.length;
    yield* this.roadDetails.buildSteps(group, i0 * STEP, (i0 + CHUNK) * STEP, (s) => road.at(s), elevated, slot.details);
    const detailsEnd = group.children.length;
    yield;
    const approach = (p: RoadPoint): boolean | number => elevated(p) ? true : abutmentBlend(bridgeClearance(p, this.hillsAt, this.supportAt));
    const boundary = (s: number) => {
      let lo = s, hi = s + STEP;
      const startsOnBridge = elevated(road.at(lo));
      for (let k = 0; k < 10; k++) {
        const mid = (lo + hi) / 2;
        if (elevated(road.at(mid)) === startsOnBridge) lo = mid;
        else hi = mid;
      }
      return (lo + hi) / 2;
    };
    for (const side of [-1, 1] as const) {
      const ringAt = (p: RoadPoint, profile = approach(p)) => {
        const rx = -Math.sin(p.heading), rz = Math.cos(p.heading);
        return vergeSection(p, side, this.terrainAt, profile)
          .map(([d, y]) => [p.x + rx * d - ox, y - oy, p.z + rz * d - oz]);
      };
      // Adjacent bank strips share the entire ring, without hashing triangle corners.
      let lastRing = -1;
      const join = (previous: number[][], ring: number[][], bridge: boolean) => {
        if (!bridge) {
          const start = lastRing < 0 ? writeRing(previous) : lastRing;
          lastRing = writeRing(ring);
          const index = bg.index!.array;
          for (let k = 0; k < ring.length - 1; k++) {
            const a = start + k, b = a + 1, e = lastRing + k, f = e + 1;
            index[bankIndices++] = a;
            index[bankIndices++] = side === 1 ? b : e;
            index[bankIndices++] = side === 1 ? e : b;
            index[bankIndices++] = b;
            index[bankIndices++] = side === 1 ? f : e;
            index[bankIndices++] = side === 1 ? e : f;
          }
          return;
        }
        lastRing = -1;
        for (let k = 0; k < ring.length - 1; k++) {
          const a = previous[k], b = previous[k + 1], e = ring[k], f = ring[k + 1];
          if (side === 1) deck.push(...a, ...b, ...e, ...b, ...f, ...e);
          else deck.push(...a, ...e, ...b, ...b, ...e, ...f);
        }
      };
      let previous = ringAt(road.at(i0 * STEP));
      let wasBridge = elevated(road.at(i0 * STEP));
      for (let i = 1; i <= CHUNK; i++) {
        const s = (i0 + i) * STEP;
        const p = road.at(s);
        const ring = ringAt(p);
        const onBridge = elevated(p);
        if (onBridge !== wasBridge) {
          const end = road.at(boundary(s - STEP));
          join(previous, ringAt(end, wasBridge ? true : 1), wasBridge);
          previous = ringAt(end, onBridge ? true : 1);
        }
        join(previous, ring, onBridge);
        previous = ring;
        wasBridge = onBridge;
        yield;
      }
    }
    publishGeometry(bg, bankVertices, bankIndices, { pack: true, maxPositionError: 0.002, positionStep: [1 / 256, 1 / 256, 1 / 256], origin: [ox, oy, oz] });
    carryDecode(bg);
    yield;
    bank.name = "road earthwork";
    bank.receiveShadow = true;
    group.add(bank);
    for (let i = 0; i < CHUNK; i++) {
      const s = (i0 + i) * STEP;
      let a = road.at(s), b = road.at(s + STEP);
      const aBridge = elevated(a), bBridge = elevated(b);
      if (!aBridge && !bBridge) continue;
      if (!aBridge) a = road.at(boundary(s));
      if (!bBridge) b = road.at(boundary(s));
      const underside = (p: RoadPoint, side: number) => {
        const rx = -Math.sin(p.heading), rz = Math.cos(p.heading);
        const d = side * (p.halfWidth! + 3.4);
        return [p.x + rx * d - ox, surfaceY(p, d) - 0.9 - oy, p.z + rz * d - oz];
      };
      const al = underside(a, -1), ar = underside(a, 1), bl = underside(b, -1), br = underside(b, 1);
      deck.push(...al, ...bl, ...ar, ...ar, ...bl, ...br);
    }
    if (deck.length) {
      publishTriangles(edge, deck, undefined, { pack: true, maxPositionError: 0.002, positionStep: [1 / 256, 1 / 256, 1 / 256], origin: [ox, oy, oz] });
      edge.name = "bridge deck";
      edge.receiveShadow = true;
      group.add(edge);
    }
    for (const side of [-1, 1] as const) {
      let previous: number[][] | null = null;
      for (let i = 0; i <= CHUNK; i += 2) {
        const p = road.at((i0 + i) * STEP);
        const rx = -Math.sin(p.heading), rz = Math.cos(p.heading);
        const ring = rings[(i / 2) % 2];
        for (let offset = 14; offset <= 46; offset += 4) {
          const d = side * (p.halfWidth! + offset);
          const x = p.x + rx * d, z = p.z + rz * d;
          const v = ring[(offset - 14) / 4];
          v[0] = x - ox;
          v[1] = this.footing.groundY(x, z).y - oy;
          v[2] = z - oz;
        }
        if (previous) for (let k = 0; k < ring.length - 1; k++) {
          if (Math.max(ring[k][1], ring[k + 1][1]) < p.y - oy + 2) continue;
          const a = previous[k], b = previous[k + 1], c2 = ring[k], d = ring[k + 1];
          cutting.push(a[0], a[1], a[2], b[0], b[1], b[2], c2[0], c2[1], c2[2],
            b[0], b[1], b[2], d[0], d[1], d[2], c2[0], c2[1], c2[2]);
        }
        previous = ring;
        yield;
      }
    }
    piers.name = "bridge piers";
    const pierMatrix = slot.matrix;
    let pierCount = 0;
    for (let i = 0; i < CHUNK; i++) {
      if ((i0 + i) % 12 !== 0) continue;
      const p = road.at((i0 + i) * STEP);
      if (!elevated(p)) continue;
      const base = this.footing.groundY(p.x, p.z).y;
      const height = p.y - 0.75 - base;
      pierMatrix.makeRotationY(-p.heading);
      pierMatrix.scale(slot.scale.set(2, height, 2));
      pierMatrix.setPosition(p.x - ox, base + height / 2 - oy, p.z - oz);
      piers.setMatrixAt(pierCount++, pierMatrix);
    }
    for (let i = 0; i < CHUNK; i++) {
      const s = (i0 + i) * STEP;
      if (elevated(road.at(s)) === elevated(road.at(s + STEP))) continue;
      const p = road.at(boundary(s));
      const width = p.halfWidth! + 3.4;
      const rx = -Math.sin(p.heading), rz = Math.cos(p.heading);
      const lean = surfaceY(p, width) - surfaceY(p, -width);
      const base = Math.min(this.terrainAt(p.x - rx * width, p.z - rz * width), this.terrainAt(p.x, p.z), this.terrainAt(p.x + rx * width, p.z + rz * width)) - Math.abs(lean) / 2 - 0.2;
      const height = Math.max(0.9, p.y - 0.75 - base);
      pierMatrix.makeRotationY(-p.heading);
      pierMatrix.scale(slot.scale.set(1.2, height, width * 2));
      pierMatrix.elements[9] = lean;
      pierMatrix.setPosition(p.x - ox, base + height / 2 - oy, p.z - oz);
      piers.setMatrixAt(pierCount++, pierMatrix);
    }
    piers.count = pierCount;
    group.add(piers);
    const groundAt = (p: RoadPoint, d: number) => {
      const side = d < 0 ? -1 : 1;
      return vergeHeight(vergeSection(p, side, this.terrainAt, approach(p)), d);
    };

    // guardrails where they're planned: a corrugated steel beam on posts
    const rails = this.barriers;
    let nt = 0;
    let np = 0;
    let nr = 0;
    const m4r = slot.matrix;
    for (const side of [-1, 1] as const) {
      let previousSize = 0;
      for (let i = 0; i <= CHUNK; i++) {
        yield;
        const s = (i0 + i) * STEP;
        const kind = rails.kind(s, side);
        const on = kind !== "none";
        if (!on) {
          previousSize = 0;
          continue;
        }
        const p = road.at(s, this.pt);
        const rx = -Math.sin(p.heading), rz = Math.cos(p.heading);
        const d = side * barrierAt(s);
        const base = groundAt(p, d) - oy;
        const profile = beamProfiles[kind];
        const ring = rings[i % 2], prev = rings[1 - i % 2];
        for (let k = 0; k < profile.length; k++) {
          const dd = d + side * profile[k][0], h = profile[k][1];
          const v = ring[k];
          v[0] = p.x + rx * dd - ox;
          v[1] = base + h;
          v[2] = p.z + rz * dd - oz;
          v[3] = s;
          v[4] = h;
        }
        if (previousSize) {
          const attrs = slot.barriers[kind].geometry.attributes;
          const ratio = (previousSize - 1) / (profile.length - 1);
          for (let k = 0; k + 1 < profile.length; k++) {
            const a = prev[Math.round(k * ratio)], b = prev[Math.round((k + 1) * ratio)];
            const c2 = ring[k + 1], e = ring[k];
            // Reverse the winding on the opposite shoulder.
            const quad = slot.quad;
            quad[0] = quad[3] = a;
            quad[1] = side === 1 ? b : c2;
            quad[2] = side === 1 ? c2 : b;
            quad[4] = side === 1 ? c2 : e;
            quad[5] = side === 1 ? e : c2;
            for (const v of quad) {
              const index = beamCounts[kind]++;
              attrs.position.setXYZ(index, v[0], v[1], v[2]);
              attrs.uv.setXY(index, v[3], v[4]);
            }
          }
        }
        previousSize = profile.length;
        // a post every 4 m behind the beam, a reflector on every fifth
        if ((i0 + i) % 2 === 0 && (kind === "steel" || kind === "timber")) {
          m4r.makeRotationY(-p.heading);
          const pd = d + side * 0.14;
          m4r.setPosition(p.x + rx * pd - ox, base, p.z + rz * pd - oz);
          if (kind === "timber") timberPosts.setMatrixAt(nt++, m4r);
          else railPosts.setMatrixAt(np++, m4r);
          if ((i0 + i) % 10 === 0 && nr < railRefl.instanceMatrix.count) {
            const lens = d - side * (kind === "timber" ? 0.1 : 0.025);
            m4r.setPosition(p.x + rx * lens - ox, base - 0.22, p.z + rz * lens - oz);
            railRefl.setMatrixAt(nr++, m4r);
          }
        }
      }
    }
    for (const kind in beamCounts) if (beamCounts[kind]) {
      const bm = slot.barriers[kind];
      publishGeometry(bm.geometry, beamCounts[kind], 0, { pack: true, maxPositionError: 0.002, positionStep: [1 / 256, 1 / 256, 1 / 256], origin: [ox, oy, oz] });
      bm.name = `${kind} barrier`;
      group.add(bm);
    }
    railPosts.name = "barrier posts";
    railPosts.count = np;
    railRefl.count = nr;
    timberPosts.name = "timber posts";
    timberPosts.count = nt;
    group.add(railPosts, timberPosts, railRefl);

    // chevron boards on the outside of the tight bends, every 16 m, facing the traffic coming
    const nb = slot.nb;
    nb.fill(0);
    const contacts: number[] = [];
    group.userData.contacts = contacts;
    let ns = 0;
    const m4s = slot.matrix;
    for (let i = 0; i < CHUNK; i += 8) {
      const sAt = (i0 + i) * STEP;
      const p = road.at(sAt, this.pt);
      if (Math.abs(p.curvature) < 1 / 125) continue;
      const outside = p.curvature > 0 ? -1 : 1; // a right-hand bend's outside is on the left
      const rx = -Math.sin(p.heading), rz = Math.cos(p.heading);
      const d = outside * (p.halfWidth! + 3);
      if (!clear(p.x + rx * d, p.z + rz * d, 0.75)) continue;
      const base = groundAt(p, d) - oy;
      // facing back down the road (towards the car coming), turned a little towards the lane
      m4s.makeRotationY(-p.heading - Math.PI / 2 + outside * 0.25);
      m4s.setPosition(p.x + rx * d - ox, base, p.z + rz * d - oz);
      const which = p.curvature > 0 ? 0 : 1; // the arrows point the way the road turns
      boards[which].setMatrixAt(nb[which]++, m4s);
      contacts.push(p.x + rx*d, p.z + rz*d);
      signPosts.setMatrixAt(ns++, m4s);
    }
    boards[0].count = nb[0];
    boards[1].count = nb[1];
    signPosts.count = ns;
    group.add(boards[0], boards[1], signPosts);

    // telegraph poles every 50 m along one side (it changes side now and then), wires slung between
    const poleSide = (s0: number) => (hash2(Math.floor(s0 / 2400), 7, this.land.seed) & 1 ? 1 : -1);
    const poleAt = (sAt: number) => {
      const p = road.at(sAt, this.pt);
      const side = poleSide(sAt);
      const rx = -Math.sin(p.heading), rz = Math.cos(p.heading);
      const d = side * (p.halfWidth! + 9);
      const x = p.x + rx * d;
      const z = p.z + rz * d;
      if (!clear(x, z, 1)) return null;
      const y = this.footing.at(x, z).y;
      // not in water, and not hanging off a cliff
      if (y < WATER_Y + 0.5 || Math.abs(y - p.y) > 7) return null;
      return { x, y, z, heading: p.heading, side };
    };
    poles.setColorAt(0, tint.setRGB(1, 1, 1));
    let np2 = 0, wireVertices = 0;
    for (let i = 0; i < CHUNK; i += 25) {
      const sAt = (i0 + i) * STEP;
      const a = poleAt(sAt);
      if (!a) continue;
      m4s.makeRotationY(-a.heading);
      m4s.setPosition(a.x - ox, a.y - oy, a.z - oz);
      const age = weathering(this.land.seed, sAt, a.side as 1 | -1);
      poles.setColorAt(np2, tint.setRGB(age, age * 0.97, age * 0.94));
      contacts.push(a.x, a.z);
      poles.setMatrixAt(np2++, m4s);
      // three wires to the next pole, sagging about half a metre
      const b = poleAt(sAt + 50);
      if (!b || b.side !== a.side) continue;
      for (const off of [-0.7, 0, 0.7]) {
        const ca = rightOf(a.heading);
        const cb = rightOf(b.heading);
        const pa = [a.x + ca[0] * off - ox, a.y + 8.45 - oy, a.z + ca[1] * off - oz];
        const pb = [b.x + cb[0] * off - ox, b.y + 8.45 - oy, b.z + cb[1] * off - oz];
        const steps = 8;
        for (let k = 0; k < steps; k++) {
          for (let end = k; end <= k + 1; end++) {
            const t = end / steps;
            const sag = 0.55 * 4 * t * (1 - t);
            lines.geometry.attributes.position.setXYZ(wireVertices++, pa[0] + (pb[0] - pa[0]) * t, pa[1] + (pb[1] - pa[1]) * t - sag, pa[2] + (pb[2] - pa[2]) * t);
          }
        }
      }
    }
    poles.count = np2;
    group.add(poles);
    if (wireVertices) {
      publishGeometry(lines.geometry, wireVertices);
      group.add(lines);
    }

    // a post on each side every 50 m, with a reflector facing the traffic (none where there's a rail)
    // (room past the four mandatory posts for the weathered markers)
    posts.name = "delineators";
    posts.setColorAt(0, tint.setRGB(1, 1, 1));
    refl.name = "delineator reflectors";
    const m4 = slot.matrix;
    let n = 0;
    for (let i = 0; i < CHUNK; i += 25) {
      const p = road.at((i0 + i) * STEP, this.pt);
      const rx = -Math.sin(p.heading), rz = Math.cos(p.heading);
      for (const side of [-1, 1] as const) {
        if (rails.has((i0 + i) * STEP, side)) continue;
        const d = side * (p.halfWidth! + 2.5);
        if (!clear(p.x + rx * d, p.z + rz * d, 0.15)) continue;
        m4.makeRotationY(-p.heading);
        m4.setPosition(p.x + rx * d - ox, groundAt(p, d) - oy, p.z + rz * d - oz);
        posts.setMatrixAt(n, m4);
        const age = weathering(this.land.seed, (i0 + i) * STEP, side);
        posts.setColorAt(n, tint.setRGB(age, age * 0.98, age * 0.95));
        m4.elements[13] -= 0.17;
        refl.setMatrixAt(n, m4);
        n++;
      }
    }
    posts.count = refl.count = n;
    group.add(posts, refl);
    const acousticMatrix = slot.matrix;
    for (const mesh of [poles, piers, railPosts, timberPosts, posts]) {
      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i, acousticMatrix);
        const e = acousticMatrix.elements;
        const halfHeight = mesh === piers ? Math.abs(e[5]) / 2 : 0;
        const height = mesh === poles ? 9 : mesh === piers ? halfHeight : 1;
        obstacles.push(e[12], e[13] - halfHeight, e[14], e[13] + height);
      }
    }
    // what a wet road can mirror: the banks, bridges, barriers and posts, not the road or its flat markings
    for (let i = 0; i < group.children.length; i++) {
      const child = group.children[i];
      if (child === mesh || (i >= details && i < detailsEnd) || !(child instanceof THREE.Mesh) || child === refl || child.material === this.reflectorMat) continue;
      reflected.push(child);
      child.layers.enable(REFLECTION_LAYER);
    }
    group.userData.reflected = reflected;
    slot.acoustics.refresh();
    group.userData.acoustics = slot.acoustics;
    const site: RoadsideSite = {
      at: (s) => road.at(s),
      bridge: elevated,
      barrier: (s, side) => s >= 0 && rails.has(s, side),
      clear,
      ground: groundAt,
      terrain: this.terrainAt,
    };
    const start = i0 * STEP, end = (i0 + CHUNK) * STEP;
    const tier = decorTier(this.range.ring);
    const props = tier ? yield* roadsideSteps(this.land.seed, start, end, site, tier) : [];
    // nothing below yields, so an abandoned build never holds a pooled batch
    for (const instance of slot.instances) publishInstances(instance);
    const old = this.chunks.get(c);
    if (old) this.evictChunk(c, old);
    const decor = this.decor.build(group, start, end, props, slot.writeProp);
    const markers = slot.markers;
    markers.stations.length = 0;
    for (const prop of props) {
      if (prop.family !== "markers") continue;
      const index = markers.stations.length;
      if (n + index >= posts.instanceMatrix.count) break;
      slot.writeProp(posts, n + index, prop);
      markers.stations.push(prop.s);
      for (let k = 0; k < 16; k++) markers.matrices[index * 16 + k] = posts.instanceMatrix.array[(n + index) * 16 + k];
      for (let k = 0; k < 3; k++) markers.colors[index * 3 + k] = posts.instanceColor!.array[(n + index) * 3 + k];
    }
    if (markers.stations.length) {
      markers.base = n;
      markers.lo = markers.nearLo = markers.nearHi = markers.hi = -1;
      posts.count = n + markers.stations.length;
      posts.computeBoundingSphere();
      posts.count = n;
      decor.push(markers);
    }
    group.userData.decor = decor;
    group.userData.decorTier = tier;
    this.group.add(group);
    this.chunks.set(c, group);
    this.refreshProps(group);
    return group;
  }

  dispose(): void {
    this.dropTileWorker();
    this.cancelTile();
    this.cancelFar();
    this.cancelChunk();
    for (const [c, group] of this.chunks) this.evictChunk(c, group);
    this.roadPool.dispose();
    for (const tile of this.tiles.values()) {
      this.group.remove(tile.mesh);
      this.tilePool.release(tile.mesh);
    }
    this.tiles.clear();
    this.horizonTiles.length = 0;
    this.hiddenHorizon.clear();
    this.tilePool.dispose();
    this.group.remove(this.water.mesh);
    this.group.traverse((o) => {
      if (o instanceof THREE.InstancedMesh) o.dispose();
      if (o instanceof THREE.Mesh) o.geometry.dispose();
    });
    this.roadDetails.dispose();
    this.decor.dispose();
    this.surfaceDetail.dispose();
    this.roadMarkings.forEach((mask) => mask.dispose());
    this.postGeo.dispose();
    this.reflectorGeo.dispose();
    this.railPostGeo.dispose();
    this.pierGeo.dispose();
    for (const g of [this.signGeo, this.signPostGeo, this.poleGeo]) g.dispose();
    for (const m of [this.terrainMat, this.roadMat, this.roadMatSolid, this.highwayMat, this.postMat, this.reflectorMat, this.railMat, this.railPostMat, this.pierMat, this.timberPostMat, ...this.chevronMats, ...Object.values(this.wallMats), this.signPostMat, this.poleMat, this.wireMat]) {
      if ("map" in m && m.map) m.map.dispose();
      m.dispose();
    }
    this.roadMat.map?.dispose();
    for (const kind of KINDS) {
      (this.plants[kind].material as THREE.MeshStandardMaterial).map?.dispose();
      (this.plants[kind].material as THREE.Material).dispose();
      this.plants[kind].customDepthMaterial?.dispose();
    }
    for (const { material } of Object.values(this.distantPlants)) {
      const mat = material as THREE.MeshStandardMaterial;
      mat.map?.dispose();
      mat.normalMap?.dispose();
      mat.dispose();
    }
    this.water.dispose();
    this.fogField.texture.dispose();
    this.detail.dispose();
    this.surfaces.forEach((t) => t.dispose());
  }
}
