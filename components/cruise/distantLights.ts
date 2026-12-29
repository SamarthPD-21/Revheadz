import * as THREE from "three";
import { mulberry32 } from "../../lib/cruise/noise";
import { villageLots, type Landmark } from "../../lib/cruise/landmarks";
import type { Landscape } from "../../lib/cruise/terrain";
import { emitAdditive } from "./emissiveBloom";

const CAPACITY = 64;
const CELL = 400;
const REACH = 2800;
const MIN_PX = 4;
const TONES = [new THREE.Color(1, 0.62, 0.28), new THREE.Color(1, 0.78, 0.48), new THREE.Color(1, 0.7, 0.36)];
const COOL = new THREE.Color(0.7, 0.82, 1);

/** Faint warm village glow, a few far windows and the odd farm light, all in one additive point cloud. */
export class DistantLights {
  readonly points: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly position = new Float32Array(CAPACITY * 3);
  private readonly color = new Float32Array(CAPACITY * 3);
  private readonly size = new Float32Array(CAPACITY);
  private readonly near = new Float32Array(CAPACITY);
  private cell = NaN;
  private villages = "";
  private count = 0;
  private readonly sphere = new THREE.Sphere();
  private bMinX = 0; private bMinY = 0; private bMinZ = 0;
  private bMaxX = 0; private bMaxY = 0; private bMaxZ = 0;

  private track(x: number, y: number, z: number): void {
    if (x < this.bMinX) this.bMinX = x; if (x > this.bMaxX) this.bMaxX = x;
    if (y < this.bMinY) this.bMinY = y; if (y > this.bMaxY) this.bMaxY = y;
    if (z < this.bMinZ) this.bMinZ = z; if (z > this.bMaxZ) this.bMaxZ = z;
  }

  constructor(private readonly land: Landscape) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(this.position, 3).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute("color", new THREE.BufferAttribute(this.color, 3).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute("aSize", new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute("aNear", new THREE.BufferAttribute(this.near, 1).setUsage(THREE.DynamicDrawUsage));
    geometry.setDrawRange(0, 0);
    const material = new THREE.ShaderMaterial({
      uniforms: { power: { value: 0 }, scale: { value: 900 } },
      vertexShader: `attribute float aSize; attribute float aNear; uniform float scale; varying vec3 vColor; varying float vFade;
        void main(){ vec4 eye=modelViewMatrix*vec4(position,1.0); float d=max(-eye.z,1.0);
        float px=aSize*scale/d; float dim=min(1.0,px/${MIN_PX.toFixed(1)});
        vFade=smoothstep(aNear,aNear*2.5,d)*dim*dim; vColor=color;
        gl_PointSize=clamp(px,${MIN_PX.toFixed(1)},110.0); gl_Position=projectionMatrix*eye; }`,
      fragmentShader: `uniform float power; varying vec3 vColor; varying float vFade;
        void main(){ vec2 p=gl_PointCoord*2.0-1.0; float r2=dot(p,p); if(r2>=1.0) discard; float a=exp(-r2*5.0)*(1.0-r2);
        gl_FragColor=vec4(vColor*a*vFade*power,a*vFade*min(power,1.0));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        }`,
      vertexColors: true, toneMapped: false, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    });
    emitAdditive(material, 0.6);
    // the alpha is only the glow mark here: the light adds its colour as it is
    material.blendSrc = THREE.OneFactor;
    this.points = new THREE.Points(geometry, material);
    this.points.name = "distant lights";
    this.points.frustumCulled = false;
    this.points.visible = false;
    this.points.renderOrder = 0.5; // after the lake, which would paint over it
  }

  update(s: number, night: number, landmarks: readonly Landmark[], viewportHeight: number, fovDegrees: number): void {
    const material = this.points.material;
    material.uniforms.power.value = night;
    this.points.visible = night > 0.01;
    if (!this.points.visible) return;
    material.uniforms.scale.value = viewportHeight * 0.5 / Math.tan(THREE.MathUtils.degToRad(fovDegrees) * 0.5);
    const cell = Math.floor(s / CELL);
    let key = "";
    for (let i = 0; i < landmarks.length; i++) {
      const p = landmarks[i];
      if (p.kind === "Village" && p.s > s - 300 && p.s < s + REACH) key += p.id + ",";
    }
    if (cell === this.cell && key === this.villages) return;
    this.cell = cell;
    this.villages = key;
    this.count = 0;
    this.bMinX = Infinity; this.bMinY = Infinity; this.bMinZ = Infinity;
    this.bMaxX = -Infinity; this.bMaxY = -Infinity; this.bMaxZ = -Infinity;
    for (let i = 0; i < landmarks.length; i++) {
      const village = landmarks[i];
      if (village.kind !== "Village" || village.s <= s - 300 || village.s >= s + REACH) continue;
      this.track(village.x, village.elevation + 14, village.z);
      this.add(village.x, village.elevation + 14, village.z, 0.22, 420, 90);
      const lots = villageLots(this.land, village.s);
      for (let j = 0; j < lots.length; j++) {
        if (j % 3 === 2) continue;
        const lot = lots[j];
        this.track(lot.x, lot.y + 3, lot.z);
        this.add(lot.x, lot.y + 3, lot.z, 0.5 + (j % 4) * 0.15, 90, 0.7);
      }
    }
    const road = { x: 0, y: 0, z: 0, heading: 0, grade: 0, curvature: 0 };
    for (let c = Math.max(0, cell - 1); c <= cell + Math.ceil(REACH / CELL); c++) {
      const random = mulberry32((this.land.seed ^ Math.imul(c + 7, 0x9e3779b1)) >>> 0);
      if (random() > 0.3) continue;
      const at = this.land.road.at(c * CELL + random() * CELL, road);
      const d = (random() < 0.5 ? -1 : 1) * (140 + random() * 320);
      const x = at.x - Math.sin(at.heading) * d, z = at.z + Math.cos(at.heading) * d;
      const y = this.land.hills(x, z) + this.land.supportHeight(x, z) + 3;
      this.track(x, y, z);
      this.add(x, y, z, 0.8, 160, 1.1);
    }
    const g = this.points.geometry;
    g.setDrawRange(0, this.count);
    for (const name of ["position", "color", "aSize", "aNear"]) g.getAttribute(name).needsUpdate = true;
    if (this.count > 0) {
      this.sphere.center.set((this.bMinX + this.bMaxX) * 0.5, (this.bMinY + this.bMaxY) * 0.5, (this.bMinZ + this.bMaxZ) * 0.5);
      this.sphere.radius = Math.hypot(this.bMaxX - this.sphere.center.x, this.bMaxY - this.sphere.center.y, this.bMaxZ - this.sphere.center.z) + 120;
      g.boundingSphere = this.sphere;
      this.points.frustumCulled = true;
    } else {
      this.points.visible = false;
    }
  }

  private add(x: number, y: number, z: number, intensity: number, near: number, radius: number): void {
    if (this.count >= CAPACITY) return;
    const i = this.count++;
    this.position[i * 3] = x; this.position[i * 3 + 1] = y; this.position[i * 3 + 2] = z;
    const tone = i % 10 === 7 ? COOL : TONES[i % TONES.length];
    this.color[i * 3] = tone.r * intensity; this.color[i * 3 + 1] = tone.g * intensity; this.color[i * 3 + 2] = tone.b * intensity;
    this.size[i] = radius;
    this.near[i] = near;
  }

  dispose(): void {
    this.points.geometry.dispose();
    this.points.material.dispose();
  }
}
