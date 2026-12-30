import * as THREE from "three";
import type { CarModel } from "./carModel";
import type { DecodeUniform } from "../../lib/cruise/meshPacking";

const patched = new WeakSet<THREE.Material>();

function shade(m: THREE.Material) {
  if (patched.has(m)) return;
  patched.add(m);
  const compile = m.onBeforeCompile;
  const key = m.customProgramCacheKey();
  m.customProgramCacheKey = () => key + ":cavity";
  m.onBeforeCompile = (shader, renderer) => {
    compile.call(m, shader, renderer);
    shader.vertexShader = "attribute float cavity; varying float vCavity;\n" + shader.vertexShader
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvCavity = cavity;");
    shader.fragmentShader = "varying float vCavity;\n" + shader.fragmentShader
      // Glossy paint shows mostly reflections, so those are hidden along with the sky.
      .replace("#include <aomap_fragment>", `#include <aomap_fragment>
        float shut = min(0.85, 1.25*vCavity);
        reflectedLight.indirectDiffuse *= 1.0 - shut;
        reflectedLight.indirectSpecular *= 1.0 - 0.9*shut;
        reflectedLight.directDiffuse *= 1.0 - 0.8*shut;
        reflectedLight.directSpecular *= 1.0 - 0.8*shut;`);
  };
  m.needsUpdate = true;
}

/** A vertex in mesh space: packed positions are only scaled back up in the shader. */
export function vertex(g: THREE.BufferGeometry, i: number, out: THREE.Vector3) {
  out.fromBufferAttribute(g.attributes.position, i);
  const decode = g.userData.meshDecode as DecodeUniform | undefined;
  if (decode) {
    const { scale: s, offset: o } = decode;
    out.set(out.x*s[0]+o[0], out.y*s[1]+o[1], out.z*s[2]+o[2]);
  }
  return out;
}

/** A wheel's hub and radius in the body's frame. */
export interface Arch { x: number; y: number; z: number; r: number }

/** Work in the assembly's own frame so steering and suspension never enter the bake. */
export function bakeAssembly(root: THREE.Object3D, fine: boolean, wheel = false, arches: Arch[] = []) {
  root.updateWorldMatrix(true, true);
  const inverse = root.matrixWorld.clone().invert();
  const bounds = new THREE.Box3();
  const p = new THREE.Vector3();
  const parts: { mesh: THREE.Mesh; matrix: THREE.Matrix4 }[] = [];
  let total = 0;
  root.traverse(node => {
    if (!(node instanceof THREE.Mesh)) return;
    const g = node.geometry;
    if (!g.attributes.position) return;
    // Effect meshes (exhaust flames, lamp cores) are drawn by their own shaders and block no light.
    const drawn: THREE.Material[] = Array.isArray(node.material) ? node.material : [node.material];
    if (drawn.every(m => m instanceof THREE.ShaderMaterial)) return;
    const matrix = new THREE.Matrix4().multiplyMatrices(inverse, node.matrixWorld);
    for (let i = 0; i < g.attributes.position.count; i++) bounds.expandByPoint(vertex(g, i, p).applyMatrix4(matrix));
    parts.push({ mesh: node, matrix });
    total += g.attributes.position.count;
  });
  if (!total) return;
  const n = fine ? 32 : 18;
  const grid = new Uint8Array(n**3);
  const size = bounds.getSize(new THREE.Vector3());
  const scale = (n-2) / Math.max(0.001, size.x, size.y, size.z);
  const skip = Math.ceil(total / (fine ? 90000 : 35000));
  for (const {mesh, matrix} of parts) {
    const pos = mesh.geometry.attributes.position;
    for (let i = 0; i < pos.count; i += skip) {
      vertex(mesh.geometry,i,p).applyMatrix4(matrix).sub(bounds.min).multiplyScalar(scale);
      grid[Math.round(p.x)+n*(Math.round(p.y)+n*Math.round(p.z))] = 1;
    }
  }
  const samples = new Uint8Array(grid.length);
  const axes = [1,n,n*n];
  const reach = fine ? 7 : 4;
  const seen = new Set<THREE.BufferGeometry>();
  const normal = new THREE.Vector3();
  const turn = new THREE.Matrix3();
  for (const {mesh, matrix} of parts) {
    const materials: THREE.Material[] = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const eligible = materials.filter(m => m instanceof THREE.MeshStandardMaterial && !m.aoMap && !m.map && !m.transparent && !m.emissiveMap);
    if (!eligible.length) continue;
    eligible.forEach(shade);
    const g = mesh.geometry;
    if (seen.has(g)) continue;
    seen.add(g);
    const cabin = /cabin|interior|seat|dash|cockpit/i.test(mesh.name+" "+eligible.map(m => m.name).join(" "));
    const pos = g.attributes.position;
    const normals = g.getAttribute("normal");
    turn.getNormalMatrix(matrix);
    const attr = g.getAttribute("cavity") ?? new THREE.BufferAttribute(new Uint8Array(pos.count), 1, true);
    for (let i = 0; i < pos.count; i++) {
      vertex(g,i,p).applyMatrix4(matrix);
      // The wheels are baked apart from the body, so their wells are shaded from the hubs.
      let well = 0;
      for (const a of arches) {
        const around = 1 - THREE.MathUtils.smoothstep(Math.hypot(p.x-a.x, p.y-a.y) / a.r, 1.1, 1.65);
        const across = 1 - THREE.MathUtils.smoothstep(Math.abs(p.z-a.z) / a.r, 0.7, 1.5);
        well = Math.max(well, around*across);
      }
      p.sub(bounds.min).multiplyScalar(scale);
      const low = THREE.MathUtils.smoothstep(p.y / Math.max(0.001, size.y*scale), 0.06, 0.38);
      p.round();
      const k = p.x+n*(p.y+n*p.z);
      // Which of the six directions are closed, kept even for voxels sparse sampling missed.
      if (!samples[k]) {
        let closed = 0;
        for (let side = 0; side < 6; side++) {
          const a = side >> 1, sign = side & 1 ? 1 : -1, v = p.getComponent(a);
          // The first cell along a ray is usually the surface itself.
          for (let d = 2; d <= reach && v+sign*d >= 0 && v+sign*d < n; d++) {
            if (grid[k+sign*d*axes[a]]) { closed |= 1 << side; break; }
          }
        }
        samples[k] = 1+closed;
      }
      const closed = samples[k]-1;
      // Only what the surface faces can shade it, so an outer panel stays clear.
      if (normals) normal.fromBufferAttribute(normals, i).applyMatrix3(turn).normalize();
      let hit = 0, faced = 0;
      for (let side = 0; side < 6; side++) {
        const weight = normals ? Math.max(0, normal.getComponent(side >> 1) * (side & 1 ? 1 : -1)) : 1;
        faced += weight;
        if (closed & (1 << side)) hit += weight;
      }
      const enclosed = faced ? hit/faced : 0;
      // The body's lower edge sits over its own shadow; a wheel only darkens inside itself.
      const under = wheel ? 0 : (fine ? 0.45 : 0.34)*(1-low);
      const shared = (cabin ? 0.22 : 0) + under + (wheel ? (fine ? 0.4 : 0.3) + 0.25*enclosed : 0.5*enclosed);
      attr.setX(i, Math.min(well ? 0.72 : 0.6, shared + 0.55*well));
    }
    g.setAttribute("cavity",attr);
    attr.needsUpdate = true;
  }
}

export function bakeCar(car: CarModel, fine: boolean) {
  car.body.updateWorldMatrix(true, false);
  const arches = car.wheels.map(({ node, r }) => {
    const { x, y, z } = car.body.worldToLocal(node.getWorldPosition(new THREE.Vector3()));
    return { x, y, z, r };
  });
  bakeAssembly(car.body, fine, false, arches);
  for (const wheel of car.wheels) bakeAssembly(wheel.node, fine, true);
}
