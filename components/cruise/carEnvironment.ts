import * as THREE from "three";

/** Extra sky bounce on paint when the low sun no longer lights both sides of the car. */
export function carLightLevels(elevation: number): { fill: number; reflection: number } {
  const daylight = THREE.MathUtils.smoothstep(elevation, 4, 24);
  const twilight = THREE.MathUtils.smoothstep(elevation, -9, -1) * (1 - daylight);
  return { fill: (1 - daylight) * 0.65 + twilight * 0.65, reflection: 1 + (1 - daylight) * 0.8 };
}

const ORIGINALS = new WeakMap<THREE.Material, { compile: THREE.Material["onBeforeCompile"]; key: string }>();
const MOON_SKY = new THREE.Color(0.38, 0.46, 0.65);

export class CarReflections {
  readonly fill = new THREE.HemisphereLight(0xffffff, 0x353d4a, 0);
  readonly reflection = { value: 1 };

  private readonly sky = { value: new THREE.Color() };
  private readonly ground = { value: new THREE.Color() };
  private readonly attached = new WeakSet<THREE.Material>();

  attach(root: THREE.Object3D): void {
    root.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
        if (!(m instanceof THREE.MeshStandardMaterial)) continue;
        m.envMap = null;
        m.envMapIntensity = 1;
        if (!this.attached.has(m)) {
          const original = ORIGINALS.get(m) ?? { compile: m.onBeforeCompile, key: m.customProgramCacheKey() };
          ORIGINALS.set(m, original);
          m.onBeforeCompile = (shader, renderer) => {
            original.compile.call(m, shader, renderer);
            shader.uniforms.carSky = this.sky;
            shader.uniforms.carGround = this.ground;
            shader.uniforms.carReflection = this.reflection;
            shader.fragmentShader = "uniform vec3 carSky;\nuniform vec3 carGround;\nuniform float carReflection;\n" + shader.fragmentShader;
            shader.fragmentShader = shader.fragmentShader.replace("#include <lights_fragment_end>", `
              vec3 carNormal = inverseTransformDirection(geometryNormal, viewMatrix);
              vec3 carBounce = mix(carGround, carSky, carNormal.y * 0.5 + 0.5);
              #if defined(RE_IndirectDiffuse)
                irradiance += carBounce;
              #endif
              #if defined(RE_IndirectSpecular)
                iblIrradiance *= carReflection;
                radiance *= carReflection;
                clearcoatRadiance *= carReflection;
                radiance += carBounce * 0.35;
                clearcoatRadiance += carBounce * 0.35;
              #endif
              #include <lights_fragment_end>
            `);
          };
          m.customProgramCacheKey = () => original.key + ":car-sky-bounce:" + this.fill.id;
          this.attached.add(m);
          m.needsUpdate = true;
        }
      }
    });
  }

  setLight(elevation: number, sky: THREE.Color): void {
    const light = carLightLevels(elevation);
    this.fill.intensity = light.fill;
    // Keep moonlit paint readable without turning black paint into a grey light source.
    this.fill.color.copy(sky).lerp(MOON_SKY, 1 - THREE.MathUtils.smoothstep(elevation, -9, 4));
    this.sky.value.copy(this.fill.color).multiplyScalar(light.fill);
    this.ground.value.copy(this.fill.groundColor).multiplyScalar(light.fill);
    this.reflection.value = light.reflection;
  }
}
