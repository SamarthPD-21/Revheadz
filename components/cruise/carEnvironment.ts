import * as THREE from "three";
import { carSkyMirror, COAT_F0 } from "../../lib/cruise/environmentPolicy";

/** Extra sky bounce on paint when the low sun no longer lights both sides of the car. */
export function carLightLevels(elevation: number, out = { fill: 0, reflection: 1 }): { fill: number; reflection: number } {
  const daylight = THREE.MathUtils.smoothstep(elevation, 4, 24);
  const twilight = THREE.MathUtils.smoothstep(elevation, -9, -1) * (1 - daylight);
  out.fill = (1 - daylight) * 0.65 + twilight * 0.65;
  out.reflection = 1 + (1 - daylight) * 0.8;
  return out;
}

const ORIGINALS = new WeakMap<THREE.Material, { compile: THREE.Material["onBeforeCompile"]; key: string }>();
const MOON_SKY = new THREE.Color(0.38, 0.46, 0.65);

export class CarReflections {
  readonly fill = new THREE.HemisphereLight(0xffffff, 0x353d4a, 0);
  readonly reflection = { value: 1 };
  readonly skyGain = { value: 1 };
  readonly coatF0 = { value: COAT_F0.plain };

  private readonly levels = { fill: 0, reflection: 1 };
  private readonly mirror = { gain: 1, f0: COAT_F0.plain };
  private readonly sky = { value: new THREE.Color() };
  private readonly ground = { value: new THREE.Color() };
  readonly streetDirection = { value: new THREE.Vector3(0, 1, 0) };
  readonly streetStrength = { value: 0 };
  readonly moonDirection = { value: new THREE.Vector3(0, 1, 0) };
  readonly moonStrength = { value: 0 };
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
            shader.uniforms.carSkyGain = this.skyGain;
            shader.uniforms.carCoatF0 = this.coatF0;
            shader.uniforms.carStreetDirection = this.streetDirection;
            shader.uniforms.carStreetStrength = this.streetStrength;
            shader.uniforms.carMoonDirection = this.moonDirection;
            shader.uniforms.carMoonStrength = this.moonStrength;
            shader.fragmentShader = `
              uniform vec3 carSky, carGround, carStreetDirection, carMoonDirection;
              uniform float carReflection, carSkyGain, carCoatF0, carStreetStrength, carMoonStrength;
            ` + shader.fragmentShader;
            shader.fragmentShader = shader.fragmentShader.replace("#include <lights_fragment_end>", `
              vec3 carNormal = inverseTransformDirection(geometryNormal, viewMatrix);
              vec3 carBounce = mix(carGround, carSky, carNormal.y * 0.5 + 0.5);
              #if defined(RE_IndirectDiffuse)
                irradiance += carBounce;
              #endif
              #if defined(RE_IndirectSpecular)
                iblIrradiance *= carReflection;
                float carMirror = max(carReflection, carSkyGain);
                // only polished surfaces mirror the sky; satin trim and tyres keep the ordinary level
                radiance *= mix(carMirror, carReflection, smoothstep(0.08, 0.2, material.roughness));
                clearcoatRadiance *= carMirror;
                // the low sun's own sheen on the roof and rear deck, as strong under any clear coat
                radiance += carBounce * 0.35;
                clearcoatRadiance += carBounce * (${(0.35 * COAT_F0.plain).toFixed(4)} / carCoatF0);
                #ifdef USE_CLEARCOAT
                  material.clearcoatF0 = vec3(carCoatF0);
                #endif
              #endif
              if (carStreetStrength > 0.0) {
                vec3 lampDir = transformDirection(carStreetDirection, viewMatrix);
                vec3 lamp = vec3(1.0, 0.66, 0.34) * (4.0 * carStreetStrength);
                reflectedLight.directSpecular += lamp * saturate(dot(geometryNormal, lampDir))
                  * BRDF_GGX(lampDir, geometryViewDir, geometryNormal, material);
                #ifdef USE_CLEARCOAT
                  clearcoatSpecularDirect += lamp * saturate(dot(geometryClearcoatNormal, lampDir))
                    * BRDF_GGX_Clearcoat(lampDir, geometryViewDir, geometryClearcoatNormal, material);
                #endif
              }
              if (carMoonStrength > 0.0) {
                vec3 moonDir = transformDirection(carMoonDirection, viewMatrix);
                vec3 moon = vec3(0.62, 0.72, 1.0) * (2.8 * carMoonStrength);
                reflectedLight.directSpecular += moon * saturate(dot(geometryNormal, moonDir))
                  * BRDF_GGX(moonDir, geometryViewDir, geometryNormal, material);
                #ifdef USE_CLEARCOAT
                  clearcoatSpecularDirect += moon * saturate(dot(geometryClearcoatNormal, moonDir))
                    * BRDF_GGX_Clearcoat(moonDir, geometryViewDir, geometryClearcoatNormal, material);
                #endif
              }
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

  setLight(elevation: number, sky: THREE.Color, darkness = 0): void {
    const light = carLightLevels(elevation, this.levels);
    this.fill.intensity = light.fill;
    // Keep moonlit paint readable without turning black paint into a grey light source.
    this.fill.color.copy(sky).lerp(MOON_SKY, 1 - THREE.MathUtils.smoothstep(elevation, -9, 4));
    this.sky.value.copy(this.fill.color).multiplyScalar(light.fill);
    this.ground.value.copy(this.fill.groundColor).multiplyScalar(light.fill);
    this.reflection.value = light.reflection;
    const mirror = carSkyMirror(elevation, darkness, this.mirror);
    this.skyGain.value = mirror.gain;
    this.coatF0.value = mirror.f0;
  }
}
