import * as THREE from "three";
import exhaustCalibration from "../../lib/cruise/exhaust-outlets.json";
import lampSurfaces from "../../lib/cruise/lamp-surfaces.json";
import { DRACOLoader } from "three/examples/jsm/loaders/DRACOLoader.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { versioned } from "../../lib/assets/versioned";
import { MODELS, turnedPartName, type ModelEntry } from "../../lib/cruise/models";
import { specOf } from "../../lib/cruise/specs";
import type { VehicleConfig } from "../../lib/vehicles/types";
import { fitHeadlamps, headlampMaterial } from "./carHeadlamps";
import { finishBody } from "./carFinish";
import { mountWheel, type CarModel } from "./carModel";

interface OutletCalibration {
  position: number[];
  radius: number;
  direction?: number[];
  trim?: boolean;
}

// Calibrated in the source GLB's coordinates, before the scene fits it to the car.
const outletCalibrations: Partial<Record<string, OutletCalibration[]>> =
  exhaustCalibration;
// Centre and two concentric rings sampled from lenses baked into body textures.
const lampCalibrations: Partial<Record<string, { head?: number[][]; tail?: number[][] }>> = lampSurfaces;
const rearLampCovers: Partial<Record<string, readonly string[]>> = {
  amg_c63: ["Material.005", "Material.015"],
};
const reverseLampMaterials: Partial<Record<string, readonly string[]>> = {
  porsche_gt3rs: ["white_lights"],
  skyline_r34: ["white_lights"],
};

export function isReverseLightMaterial(name: string, vehicleId: string): boolean {
  const normalized = name.toLowerCase();
  return /^(reverse|reversing|backup)[_ -]?(light|lamp|lens)/.test(normalized)
    || reverseLampMaterials[vehicleId]?.includes(normalized) === true;
}

/**
 * Loads an authored car (a .glb) and turns it into the same CarModel the procedural builder
 * makes, so the scene, physics, lights and flames don't know the difference.
 *
 * What the file needs (see INTEGRATION.md for the Blender side):
 *   wheel_FL, wheel_FR, wheel_RL, wheel_RR   one object (or empty) per wheel; origin at the hub
 *   brake_FL, brake_FR, brake_RL, brake_RR   optional calipers that follow the hub without spinning
 *   headlight_*                              empties where the beams start (optional)
 *   exhaust_*                                empties at each pipe's exit (local -X points out)
 *   materials named head*, tail*, paint*     lamps that light up, and paint to recolour
 *
 * It's oriented, scaled to the real car's length and sat on the ground automatically:
 * nose to +x, rear at x = 0, tyres on y = 0, centred on z.
 */

let loader: GLTFLoader | null = null;
function gltfLoader(): GLTFLoader {
  if (!loader) {
    loader = new GLTFLoader();
    // Draco needs its decoder files in public/draco/ (only if you compress with Draco)
    const draco = new DRACOLoader();
    draco.setDecoderPath("/draco/");
    loader.setDRACOLoader(draco);
    draco.preload();
    // meshopt needs nothing hosted: the recommended compression
    loader.setMeshoptDecoder(MeshoptDecoder);
  }
  return loader;
}

export const hasAuthoredModel = (cfg: VehicleConfig) => Boolean(MODELS[cfg.id]);

/**
 * The car's authored model, or null (none listed, failed to load, or no wheels found).
 * `onProgress` hears the download as a share from 0 to 1 (when the server says how big it is).
 */
export async function loadCarModel(cfg: VehicleConfig, onProgress?: (share: number) => void): Promise<CarModel | null> {
  const entry = MODELS[cfg.id];
  if (!entry) return null;
  try {
    const gltf = await gltfLoader().loadAsync(versioned(`/vehicles/${cfg.id}/${entry.file}`), (e) => {
      if (e.lengthComputable && e.total > 0) onProgress?.(e.loaded / e.total);
    });
    return fromScene(gltf.scene, cfg, entry);
  } catch (err) {
    console.warn(`[cruise] couldn't load the model for ${cfg.id}; using the built-in body`, err);
    return null;
  }
}

/** The highest nodes whose names match (a wheel's own tyre and rim children are left inside it). */
function topmost(root: THREE.Object3D, re: RegExp): THREE.Object3D[] {
  const out: THREE.Object3D[] = [];
  const walk = (o: THREE.Object3D) => {
    if (o !== root && re.test(o.name)) {
      out.push(o);
      return;
    }
    o.children.forEach(walk);
  };
  walk(root);
  return out;
}

function isEmpty(o: THREE.Object3D): boolean {
  let mesh = false;
  o.traverse((c) => {
    if ((c as THREE.Mesh).isMesh) mesh = true;
  });
  return !mesh;
}

function disposeMaterial(m: THREE.Material) {
  for (const v of Object.values(m)) if (v instanceof THREE.Texture) v.dispose();
  m.dispose();
}

let shadowMat: THREE.MeshBasicMaterial | null = null;
function contactShadowMaterial(): THREE.MeshBasicMaterial {
  if (!shadowMat) {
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
    shadowMat = new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
  }
  return shadowMat;
}

function fromScene(scene: THREE.Group, cfg: VehicleConfig, entry: ModelEntry): CarModel | null {
  // 1. into car space: turned if asked, scaled to the real length, sat on the ground, centred
  if (entry.yawDeg) scene.rotation.y += THREE.MathUtils.degToRad(entry.yawDeg);
  scene.updateMatrixWorld(true);
  let box = new THREE.Box3().setFromObject(scene);
  const realLength = specOf(cfg)?.dims?.[0];
  const size = box.getSize(new THREE.Vector3());
  if (realLength && size.x > 0.01) {
    scene.scale.multiplyScalar(realLength / size.x);
    scene.updateMatrixWorld(true);
    box = new THREE.Box3().setFromObject(scene);
  }
  scene.position.x -= box.min.x;
  scene.position.y -= box.min.y;
  scene.position.z -= (box.min.z + box.max.z) / 2;
  scene.updateMatrixWorld(true);
  box.setFromObject(scene);
  const length = box.max.x - box.min.x;
  const width = box.max.z - box.min.z;

  // 2. find the named parts before anything moves
  if (entry.swapWheelNames) scene.traverse((o) => {
    o.name = turnedPartName(o.name);
  });
  const wheelName = /^wheel_?(fl|fr|rl|rr)/i;
  const wheelNodes = topmost(scene, wheelName);
  const calipers = new Map(topmost(scene, /^brake_(fl|fr|rl|rr)$/i).map((part) => [part.name.slice(-2).toLowerCase(), part]));
  if (wheelNodes.length < 2) {
    console.warn(`[cruise] ${cfg.id}: no wheel_FL / wheel_RL... nodes found; using the built-in body`);
    return null;
  }
  // markers are empties; a mesh that happens to be called "Headlights_Glass" is part of the car
  const headNodes = topmost(scene, /^headlight/i).filter(isEmpty);
  const exhaustNodes = topmost(scene, /^exhaust/i).filter(isEmpty);

  // 3. Mount the sprung body and give each wheel distinct steering and spin pivots.
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  root.updateMatrixWorld(true);

  const wheels: CarModel["wheels"] = [];
  const wb = new THREE.Box3();
  const centre = new THREE.Vector3();
  const extent = new THREE.Vector3();
  for (const w of wheelNodes) {
    wb.setFromObject(w);
    wb.getCenter(centre);
    wb.getSize(extent);
    const r = extent.y / 2;
    const rotor = new THREE.Group();
    rotor.name = w.name;
    // The authored hub is more stable than asymmetric rim, tread and cap bounds.
    w.getWorldPosition(rotor.position);
    if (rotor.position.distanceTo(centre) > r * 0.12) rotor.position.copy(centre);
    const wheel = mountWheel(root, rotor, r, /^wheel_?f/i.test(w.name));
    rotor.attach(w);
    const brake = calipers.get(wheelName.exec(w.name)?.[1].toLowerCase() ?? "");
    if (brake) wheel.node.attach(brake);
    wheel.node.position.y -= wb.min.y;
    wheel.restY = wheel.node.position.y;
    wheels.push(wheel);
  }

  const at = (o: THREE.Object3D) => o.getWorldPosition(new THREE.Vector3());
  const headlights = headNodes.map(at);
  const calibrated = outletCalibrations[cfg.id];
  const exhausts = calibrated
    ? calibrated.map(({ position, direction = [-1, 0, 0], radius }) => ({
        position: scene.localToWorld(new THREE.Vector3().fromArray(position)),
        direction: new THREE.Vector3().fromArray(direction).transformDirection(scene.matrixWorld),
        radius: radius * scene.scale.x,
      }))
    : exhaustNodes.map((node) => ({
        position: at(node),
        direction: new THREE.Vector3(-1, 0, 0).transformDirection(node.matrixWorld),
        radius: 0.045,
      }));
  for (const o of [...headNodes, ...exhaustNodes]) o.removeFromParent();
  // everything else is bodywork
  for (const child of [...scene.children]) body.attach(child);

  // 4. materials: lamps the scene can light up, paint in the car's colour, shadows on
  const head = headlampMaterial();
  const tail = new THREE.MeshStandardMaterial({ color: 0x5a0606, emissive: 0xff1a12, emissiveIntensity: 0.5, roughness: 0.3 });
  const paint = new THREE.MeshPhysicalMaterial({ name: "paint", color: new THREE.Color(cfg.ui.accent), metalness: 0.35, roughness: 0.32, clearcoat: 1, clearcoatRoughness: 0.04, userData: { carPaint: true } });
  const own = new Set<THREE.Material>([head, tail, paint]);
  const reverseLenses = new Set<THREE.MeshStandardMaterial>();
  const replaced = new Set<THREE.Material>();
  const lensCentres: THREE.Vector3[] = [];
  const lensBounds = Array.from({ length: 2 }, () => new THREE.Box3());
  const lensVertex = new THREE.Vector3();
  const covers = rearLampCovers[cfg.id];
  const swap = (m: THREE.Material): THREE.Material => {
    const n = m.name.toLowerCase();
    if (isReverseLightMaterial(m.name, cfg.id) && m instanceof THREE.MeshStandardMaterial) {
      reverseLenses.add(m);
      m.emissive.set(0xffffff);
      m.emissiveIntensity = 0;
    }
    if (covers?.includes(m.name) && m instanceof THREE.MeshStandardMaterial) {
      m.transparent = true;
      m.opacity = 0.25;
      m.depthWrite = false;
      m.forceSinglePass = true;
    }
    const [onTail, onHead] = entry.swapLamps ? [head, tail] : [tail, head];
    const next = n.startsWith("tail") ? onTail : n.startsWith("head") ? onHead : entry.repaint && n.startsWith("paint") ? paint : m;
    if (next !== m) replaced.add(m);
    else own.add(m);
    return next;
  };
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    o.material = Array.isArray(o.material) ? o.material.map(swap) : swap(o.material);
    if (!headlights.length && o.material === head) {
      o.updateWorldMatrix(true, false);
      const vertices = o.geometry.getAttribute("position");
      for (let i = 0; i < vertices.count; i++) {
        lensVertex.fromBufferAttribute(vertices, i).applyMatrix4(o.matrixWorld);
        lensBounds[lensVertex.z < 0 ? 0 : 1].expandByPoint(lensVertex);
      }
    }
    o.castShadow = true;
    o.receiveShadow = true;
  });
  for (const m of replaced) if (!own.has(m)) disposeMaterial(m);
  // lacquered paint and glass that reflects, so it doesn't look flat (the coats share the old textures)
  const finish = finishBody(root, new Set([head, tail, paint, ...reverseLenses]));
  for (const m of finish.replaced) {
    own.delete(m);
    m.dispose();
  }
  finish.added.forEach((m) => own.add(m));

  for (const lens of lensBounds) {
    if (!lens.isEmpty()) lensCentres.push(lens.getCenter(new THREE.Vector3()));
  }

  const lamps = lampCalibrations[cfg.id];
  for (const [kind, material] of [["head", head], ["tail", tail]] as const) {
    for (const polygon of lamps?.[kind] ?? []) {
      const geometry = new THREE.BufferGeometry();
      const positions: number[] = [];
      const indices: number[] = [];
      const vertex = new THREE.Vector3();
      for (let i = 0; i < polygon.length; i += 3) {
        scene.localToWorld(vertex.fromArray(polygon, i));
        positions.push(vertex.x, vertex.y, vertex.z);
      }
      const segments = (polygon.length / 3 - 1) / 2;
      for (let i = 0; i < segments; i++) {
        const inner = 1 + i;
        const next = 1 + (i + 1) % segments;
        const outer = inner + segments;
        const outerNext = next + segments;
        indices.push(0, inner, next, inner, outer, outerNext, inner, outerNext, next);
      }
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
      geometry.setIndex(indices);
      geometry.computeVertexNormals();
      material.side = THREE.DoubleSide;
      body.add(new THREE.Mesh(geometry, material));
      if (kind === "head") lensCentres.push(new THREE.Vector3().fromArray(positions));
    }
  }
  if (!headlights.length) headlights.push(...lensCentres);
  if (cfg.ui.silhouette !== "formula") {
    const projectors = fitHeadlamps(body, head, headlights, length);
    if (projectors) own.add(projectors);
  }

  // Modelled finishers for donor meshes that omit the pipe openings entirely.
  if (calibrated?.some((outlet) => outlet.trim)) {
    const metal = new THREE.MeshStandardMaterial({ color: 0x7c828b, metalness: 0.82, roughness: 0.32 });
    const soot = new THREE.MeshStandardMaterial({ color: 0x100c0b, roughness: 0.9 });
    own.add(metal);
    own.add(soot);
    const normal = new THREE.Vector3(0, 0, 1);
    exhausts.forEach(({ position, direction, radius }, i) => {
      if (!calibrated[i]?.trim) return;
      const rim = new THREE.Mesh(new THREE.TorusGeometry(radius, radius * 0.14, 6, 18), metal);
      rim.position.copy(position);
      rim.quaternion.setFromUnitVectors(normal, direction);
      const bore = new THREE.Mesh(new THREE.CircleGeometry(radius, 18), soot);
      bore.position.copy(position).addScaledVector(direction, -0.006);
      bore.quaternion.copy(rim.quaternion);
      body.add(rim, bore);
    });
  }

  // 5. a soft patch of shadow under it
  const blobMat = contactShadowMaterial().clone();
  const blob = new THREE.Mesh(new THREE.PlaneGeometry(length * 1.06, width * 1.2), blobMat);
  blob.name = "contact-shadow";
  blob.rotation.x = -Math.PI / 2;
  blob.position.set(length / 2, 0.01, 0);
  blob.renderOrder = -1;
  blob.castShadow = false;
  root.add(blob);

  return {
    root,
    body,
    wheels,
    head,
    tail,
    reverseLenses: reverseLenses.size ? [...reverseLenses] : undefined,
    headlights,
    exhausts,
    length,
    width,
    wheelbaseMid: wheels.reduce((s, w) => s + w.r, 0) / wheels.length,
    dispose() {
      root.traverse((o) => {
        if (o instanceof THREE.Mesh) o.geometry.dispose();
      });
      own.forEach(disposeMaterial);
      blobMat.dispose();
    },
  };
}
