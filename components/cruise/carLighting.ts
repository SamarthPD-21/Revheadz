import { sectionDrop, surfaceY } from "../../lib/cruise/road";
import * as THREE from "three";

/** One broad rear beam shares the lens brightness, so braking lights the road too. */
export function rearRoadLight(body: THREE.Group, tail: THREE.MeshStandardMaterial, position: THREE.Vector3): THREE.SpotLight {
  const light = new THREE.SpotLight(0xff1608, 0, 7, 1.05, 1, 2);
  light.position.copy(position);
  light.target.position.copy(position).add(new THREE.Vector3(-3, -position.y, 0));
  light.castShadow = false;
  // Three reads intensity while gathering lights, before any mesh render callbacks.
  Object.defineProperty(light, "intensity", {
    get: () => Math.max(0, tail.emissiveIntensity - 0.1) * 3,
    configurable: true,
  });
  body.add(light, light.target);
  return light;
}

export class HeadlampRoadGlow {
  readonly material = new THREE.ShaderMaterial({
    uniforms: { origin: { value: new THREE.Vector2() }, direction: { value: new THREE.Vector2() }, reach: { value: 40 }, power: { value: 0 } },
    vertexShader: `varying vec3 vWorld; varying float vDepth; varying vec2 vUv; void main(){ vUv=uv; vWorld=position; vec4 eye=viewMatrix*vec4(position,1.0); vDepth=-eye.z; gl_Position=projectionMatrix*eye; }`,
    fragmentShader: `uniform vec2 origin, direction; uniform float reach, power; varying vec3 vWorld; varying float vDepth; varying vec2 vUv;
      void main(){ if(vDepth<0.5) discard; vec2 d=vWorld.xz-origin; float along=dot(d,direction); float side=abs(d.x*direction.y-d.y*direction.x);
      float width=3.2+max(0.0,along)*0.22;
      float a=smoothstep(0.0,2.0,along)*exp(-max(0.0,along)/ (reach*0.42));
      a*=1.0-smoothstep(reach*0.65,reach,along);
      a*=exp(-2.0*side*side/(width*width));
      a*=smoothstep(0.0,0.18,vUv.x)*(1.0-smoothstep(0.82,1.0,vUv.x));
      a*=smoothstep(0.5,1.5,vDepth);
      gl_FragColor=vec4(vec3(1.0,0.91,0.74)*power*a,1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
      }`,
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly positions = new Float32Array(65 * 6 * 3);
  private readonly point: import("../../lib/cruise/road").RoadPoint = { x: 0, y: 0, z: 0, heading: 0, grade: 0, curvature: 0 };

  constructor() {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage));
    const uv = new Float32Array(65 * 6 * 2);
    const indices: number[] = [];
    for (let i = 0; i <= 64; i++) for (let j = 0; j < 6; j++) {
      uv[(i * 6 + j) * 2] = j / 5;
      uv[(i * 6 + j) * 2 + 1] = i / 64;
      if (i < 64 && j < 5) {
        const a = i * 6 + j;
        indices.push(a, a + 1, a + 6, a + 1, a + 7, a + 6);
      }
    }
    geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    geometry.setIndex(indices);
    this.mesh = new THREE.Mesh(geometry, this.material);
    this.material.side = THREE.DoubleSide;
    this.mesh.frustumCulled = false;
    this.mesh.name = "headlamp road glow";
  }

  update(road: import("../../lib/cruise/road").Road, s: number, x: number, z: number, yaw: number, enabled: boolean, high: boolean): void {
    this.mesh.visible = enabled;
    if (!enabled) return;
    this.material.uniforms.origin.value.set(x, z);
    this.material.uniforms.direction.value.set(Math.cos(yaw), Math.sin(yaw));
    this.material.uniforms.reach.value = high ? 90 : 48;
    this.material.uniforms.power.value = high ? 0.95 : 0.75;
    for (let i = 0; i <= 64; i++) {
      const p = road.at(Math.max(0, s - 112 + i * 3.5), this.point);
      const half = p.halfWidth ?? 4.2;
      for (let side = 0; side < 6; side++) {
        const d = side === 0 ? -half - 3 : side === 1 ? -half - 1.8 : side === 2 ? -half : side === 3 ? half : side === 4 ? half + 1.8 : half + 3;
        const offset = (i * 6 + side) * 3;
        this.positions[offset] = p.x - Math.sin(p.heading) * d;
        this.positions[offset + 1] = surfaceY(p, d) + sectionDrop(d, half) + 0.035;
        this.positions[offset + 2] = p.z + Math.cos(p.heading) * d;
      }
    }
    this.mesh.geometry.attributes.position.needsUpdate = true;
  }

  dispose(): void { this.mesh.geometry.dispose(); this.material.dispose(); }
}
