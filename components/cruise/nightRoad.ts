import { REFLECTION_LAYER } from "./planarReflection";
import type { CameraFade } from "./cameraFade";
import * as THREE from "three";
import type { Landscape } from "../../lib/cruise/terrain";
import { roadHalfAt, surfaceY, type RoadPoint } from "../../lib/cruise/road";
import { bridgeAt } from "../../lib/cruise/verge";
import { REFLECTOR_RANGE } from "../../lib/cruise/headlights";
import { RoadReflection } from "./roadReflection";
import { emissiveSignal, preserveSignal } from "./emissiveBloom";

export function roadGlow(color: THREE.ColorRepresentation): THREE.ShaderMaterial {
  return preserveSignal(new THREE.ShaderMaterial({
    uniforms: { power: { value: 0 }, tint: { value: new THREE.Color(color) } },
    vertexShader: `varying float vDepth; varying vec2 vUv; void main(){ vUv=uv; vec4 p=vec4(position,1.0);
      #ifdef USE_INSTANCING
      p=instanceMatrix*p;
      #endif
      vec4 eye=modelViewMatrix*p; vDepth=-eye.z; gl_Position=projectionMatrix*eye; }`,
    fragmentShader: `uniform float power; uniform vec3 tint; varying vec2 vUv; varying float vDepth;
      void main(){ if(vDepth<0.5) discard; vec2 p=vUv*2.0-1.0; float a=pow(max(0.0,1.0-dot(p,p)),2.0);
      gl_FragColor=vec4(tint*power*a*smoothstep(0.5,1.5,vDepth),1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
      }`,
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    forceSinglePass: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  }));
}

export function lampHaze(color: THREE.ColorRepresentation): THREE.ShaderMaterial {
  return preserveSignal(new THREE.ShaderMaterial({
    uniforms: { power: { value: 0 }, tint: { value: new THREE.Color(color) } },
    vertexShader: `varying float vHeight; varying float vRim; void main(){ vHeight=uv.y;
      vec4 eye=modelViewMatrix*instanceMatrix*vec4(position,1.0);
      vec3 n=normalize(mat3(modelViewMatrix)*mat3(instanceMatrix)*normal);
      vRim=abs(dot(n,normalize(-eye.xyz))); gl_Position=projectionMatrix*eye; }`,
    fragmentShader: `uniform float power; uniform vec3 tint; varying float vHeight; varying float vRim;
      void main(){ float a=pow(max(vHeight,0.0),2.2)*pow(max(vRim,0.0),2.0);
      gl_FragColor=vec4(tint*power*a,1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
      }`,
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true,
  }));
}

const CAPACITY = 28;
const STUD_CELL = 32;
const STUD_SPACING = 8;
const STUDS_AHEAD = Math.ceil(REFLECTOR_RANGE.high.reach / STUD_CELL) + 1;
const STUD_CAPACITY = (STUDS_AHEAD + 1) * STUD_CELL / STUD_SPACING;

export class NightRoad {
  readonly group = new THREE.Group();
  private readonly poleMaterial = new THREE.MeshStandardMaterial({ color: 0x343b43, roughness: 0.8 });
  private readonly headMaterial = new THREE.MeshStandardMaterial({ color: 0xc3c6bc, emissive: 0xffd99a, emissiveIntensity: 0 });
  private readonly poolMaterial = roadGlow(0xffd49a);
  private readonly poles = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.09, 0.15, 7, 6), this.poleMaterial, CAPACITY);
  private readonly arms = new THREE.InstancedMesh(new THREE.BoxGeometry(2.4, 0.12, 0.12), this.poleMaterial, CAPACITY);
  private readonly heads = new THREE.InstancedMesh(new THREE.BoxGeometry(0.8, 0.12, 0.4), this.headMaterial, CAPACITY);
  private readonly hazeMaterial = lampHaze(0xffc98a);
  private readonly haze = new THREE.InstancedMesh(new THREE.ConeGeometry(1, 1, 12, 1, true), this.hazeMaterial, CAPACITY);
  private readonly poolPositions = new Float32Array(CAPACITY * 13 * 2 * 3);
  private readonly pools = new THREE.Mesh(new THREE.BufferGeometry(), this.poolMaterial);
  private readonly studMaterial = new THREE.MeshStandardMaterial({ color: 0xe5e5d8, roughness: 0.55 });
  private readonly studs = new THREE.InstancedMesh(new THREE.BoxGeometry(0.22, 0.035, 0.14), this.studMaterial, STUD_CAPACITY);
  private readonly transform = new THREE.Object3D();
  private readonly point: RoadPoint = { x: 0, y: 0, z: 0, heading: 0, grade: 0, curvature: 0 };
  private readonly poolSphere = new THREE.Sphere();
  private readonly studSphere = new THREE.Sphere();
  private cell = NaN;
  private studCell = NaN;
  private readonly support = (x: number, z: number) => this.land.supportHeight(x, z);
  private readonly hills = (x: number, z: number) => this.land.hills(x, z);

  constructor(private readonly land: Landscape, fade?: CameraFade, reflection = new RoadReflection()) {
    fade?.apply(this.poleMaterial);
    fade?.apply(this.headMaterial);
    emissiveSignal(this.headMaterial);
    const uv = new Float32Array(CAPACITY * 13 * 2 * 2);
    const indices: number[] = [];
    for (let lamp = 0; lamp < CAPACITY; lamp++) for (let row = 0; row <= 12; row++) {
      const a = lamp * 26 + row * 2;
      uv.set([0, row / 12, 1, row / 12], a * 2);
      if (row < 12) indices.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
    this.pools.geometry.setAttribute("position", new THREE.BufferAttribute(this.poolPositions, 3).setUsage(THREE.DynamicDrawUsage));
    this.pools.geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    this.pools.geometry.setIndex(indices);
    this.pools.frustumCulled = false;
    this.poolMaterial.side = THREE.DoubleSide;
    reflection.apply(this.studMaterial, 5);
    this.studs.name = "centre line studs";
    this.studs.count = 0;
    this.studs.visible = false;
    this.studs.frustumCulled = false;
    this.studs.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.name = "road lamps";
    this.group.add(this.poles, this.arms, this.heads, this.pools, this.studs, this.haze);
    this.haze.frustumCulled = false;
    // the glows add on top of the lake: sorted by their bounds alone, far ones would be painted over by it
    this.pools.renderOrder = this.haze.renderOrder = 0.5;
    for (const part of [this.poles, this.arms, this.heads]) part.layers.enable(REFLECTION_LAYER);
  }

  update(s: number, night: number, projects = false): void {
    this.updateStuds(s, projects);
    this.headMaterial.emissiveIntensity = night * 3;
    this.poolMaterial.uniforms.power.value = night * 0.38;
    this.pools.visible = this.haze.visible = night > 0.01;
    this.hazeMaterial.uniforms.power.value = night * 0.16;
    const cell = Math.floor(s / 64);
    if (cell === this.cell) return;
    this.cell = cell;
    let count = 0;
    for (let i = cell - 6; i < cell + 22; i++) {
      if (i < 0) continue;
      const distance = i * 64;
      const p = this.land.road.at(distance, this.point);
      const bend = Math.abs(p.curvature) > 0.0018;
      const junction = i % 23 <= 2;
      if (!bend && !junction && !bridgeAt(p, this.hills, this.support)) continue;
      const side = i % 2 ? -1 : 1;
      const offset = side * (roadHalfAt(distance) + 1.1);
      const rx = -Math.sin(p.heading), rz = Math.cos(p.heading);
      const x = p.x + rx * offset, z = p.z + rz * offset;
      const y = surfaceY(p, offset);
      const t = this.transform;
      t.rotation.set(0, 0, 0);
      t.position.set(x, y + 3.5, z);
      t.updateMatrix(); this.poles.setMatrixAt(count, t.matrix);
      t.rotation.y = -p.heading - Math.PI / 2;
      t.position.set(x - rx * side * 1.1, y + 7, z - rz * side * 1.1);
      t.updateMatrix(); this.arms.setMatrixAt(count, t.matrix);
      t.position.set(x - rx * side * 2.1, y + 6.9, z - rz * side * 2.1);
      t.updateMatrix(); this.heads.setMatrixAt(count, t.matrix);
      t.rotation.set(0, 0, 0);
      t.position.set(x - rx * side * 2.1, y + 3.45, z - rz * side * 2.1);
      t.scale.set(4.2, 6.9, 4.2);
      t.updateMatrix(); this.haze.setMatrixAt(count, t.matrix);
      t.scale.set(1, 1, 1);
      for (let row = 0; row <= 12; row++) {
        const surface = this.land.road.at(Math.max(0, distance - 12 + row * 2), this.point);
        for (let side = 0; side < 2; side++) {
          const d = side === 0 ? -5.5 : 5.5;
          const k = (count * 26 + row * 2 + side) * 3;
          this.poolPositions[k] = surface.x - Math.sin(surface.heading) * d;
          this.poolPositions[k + 1] = surfaceY(surface, d) + 0.045;
          this.poolPositions[k + 2] = surface.z + Math.cos(surface.heading) * d;
        }
      }
      count++;
    }
    this.pools.geometry.setDrawRange(0, count * 12 * 6);
    this.pools.geometry.attributes.position.needsUpdate = true;
    if (count > 0) {
      let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      const p = this.poolPositions;
      const end = count * 26 * 3;
      for (let i = 0; i < end; i += 3) { const x = p[i], y = p[i + 1], z = p[i + 2]; if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; if (z < minZ) minZ = z; if (z > maxZ) maxZ = z; }
      this.poolSphere.center.set((minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5);
      this.poolSphere.radius = Math.hypot(maxX - this.poolSphere.center.x, maxY - this.poolSphere.center.y, maxZ - this.poolSphere.center.z) + 1;
      this.pools.geometry.boundingSphere = this.poolSphere;
      this.pools.frustumCulled = true;
    } else {
      this.pools.frustumCulled = false;
    }
    this.poles.count = this.arms.count = this.heads.count = this.haze.count = count;
    this.haze.instanceMatrix.needsUpdate = true;
    this.poles.instanceMatrix.needsUpdate = this.arms.instanceMatrix.needsUpdate = this.heads.instanceMatrix.needsUpdate = true;
    this.poles.computeBoundingSphere();
    this.arms.computeBoundingSphere();
    this.heads.computeBoundingSphere();
    this.haze.computeBoundingSphere();
    this.haze.frustumCulled = count > 0;
  }

  lampStrength(position: THREE.Vector3, direction: THREE.Vector3): number {
    const matrices = this.heads.instanceMatrix.array;
    let closest = 18 ** 2;
    let strength = 0;
    for (let i = 0; i < this.heads.count; i++) {
      const offset = i * 16 + 12;
      const x = matrices[offset] - position.x;
      const y = matrices[offset + 1] - position.y;
      const z = matrices[offset + 2] - position.z;
      const distance = x * x + y * y + z * z;
      if (distance >= closest) continue;
      closest = distance;
      const fade = 1 - distance / (18 ** 2);
      strength = fade * fade;
      direction.set(x, y, z).normalize();
    }
    return strength;
  }

  private updateStuds(s: number, projects: boolean): void {
    this.studs.visible = projects;
    if (!projects) return;
    const cell = Math.floor(s / STUD_CELL);
    if (cell !== this.studCell) {
      this.studCell = cell;
      const first = Math.max(0, (cell - 1) * STUD_CELL);
      const end = (cell + STUDS_AHEAD) * STUD_CELL;
      const origin = this.land.road.at(first, this.point);
      this.studs.position.set(origin.x, origin.y, origin.z);
      const t = this.transform;
      let count = 0;
      let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      for (let distance = first; distance < end; distance += STUD_SPACING) {
        const p = this.land.road.at(distance, this.point);
        if (Math.abs(p.curvature) <= 1 / 350 && !bridgeAt(p, this.hills, this.support)) continue;
        t.position.set(p.x, surfaceY(p, 0) + 0.014, p.z).sub(this.studs.position);
        const x = t.position.x, y = t.position.y, z = t.position.z;
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
        t.rotation.set(0, -p.heading, Math.atan(p.grade), "YXZ");
        t.updateMatrix();
        this.studs.setMatrixAt(count++, t.matrix);
      }
      this.studs.count = count;
      this.studs.instanceMatrix.needsUpdate = true;
      if (count > 0) {
        this.studSphere.center.set((minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5);
        this.studSphere.radius = Math.hypot(maxX - this.studSphere.center.x, maxY - this.studSphere.center.y, maxZ - this.studSphere.center.z) + 0.5;
        this.studs.boundingSphere = this.studSphere;
        this.studs.frustumCulled = true;
      }
    }
    this.studs.visible = this.studs.count > 0;
  }

  dispose(): void {
    for (const mesh of this.group.children) {
      const instances = mesh as THREE.InstancedMesh;
      instances.geometry.dispose();
      if (instances instanceof THREE.InstancedMesh) instances.dispose();
    }
    this.poleMaterial.dispose(); this.headMaterial.dispose(); this.poolMaterial.dispose(); this.studMaterial.dispose(); this.hazeMaterial.dispose();
  }
}
