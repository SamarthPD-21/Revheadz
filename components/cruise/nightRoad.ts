import type { CameraFade } from "./cameraFade";
import * as THREE from "three";
import type { Landscape } from "../../lib/cruise/terrain";
import { roadHalfAt, surfaceY, type RoadPoint } from "../../lib/cruise/road";
import { bridgeAt } from "../../lib/cruise/verge";

export function roadGlow(color: THREE.ColorRepresentation): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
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
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
}

const CAPACITY = 28;

export class NightRoad {
  readonly group = new THREE.Group();
  private readonly poleMaterial = new THREE.MeshStandardMaterial({ color: 0x343b43, roughness: 0.8 });
  private readonly headMaterial = new THREE.MeshStandardMaterial({ color: 0xc3c6bc, emissive: 0xffd99a, emissiveIntensity: 0 });
  private readonly poolMaterial = roadGlow(0xffd49a);
  private readonly poles = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.09, 0.15, 7, 6), this.poleMaterial, CAPACITY);
  private readonly arms = new THREE.InstancedMesh(new THREE.BoxGeometry(2.4, 0.12, 0.12), this.poleMaterial, CAPACITY);
  private readonly heads = new THREE.InstancedMesh(new THREE.BoxGeometry(0.8, 0.12, 0.4), this.headMaterial, CAPACITY);
  private readonly poolPositions = new Float32Array(CAPACITY * 13 * 2 * 3);
  private readonly pools = new THREE.Mesh(new THREE.BufferGeometry(), this.poolMaterial);
  private readonly transform = new THREE.Object3D();
  private readonly point: RoadPoint = { x: 0, y: 0, z: 0, heading: 0, grade: 0, curvature: 0 };
  private cell = NaN;
  private readonly support = (x: number, z: number) => this.land.supportHeight(x, z);
  private readonly hills = (x: number, z: number) => this.land.hills(x, z);

  constructor(private readonly land: Landscape, fade?: CameraFade) {
    fade?.apply(this.poleMaterial);
    fade?.apply(this.headMaterial);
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
    this.group.name = "road lamps";
    this.group.add(this.poles, this.arms, this.heads, this.pools);
  }

  update(s: number, night: number): void {
    this.headMaterial.emissiveIntensity = night * 3;
    this.poolMaterial.uniforms.power.value = night * 0.38;
    this.pools.visible = night > 0.01;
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
    for (const instances of [this.poles, this.arms, this.heads]) {
      instances.count = count;
      instances.instanceMatrix.needsUpdate = true;
      instances.computeBoundingSphere();
    }
  }

  dispose(): void {
    for (const mesh of this.group.children) {
      const instances = mesh as THREE.InstancedMesh;
      instances.geometry.dispose();
      if (instances instanceof THREE.InstancedMesh) instances.dispose();
    }
    this.poleMaterial.dispose(); this.headMaterial.dispose(); this.poolMaterial.dispose();
  }
}
