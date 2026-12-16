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
            shader.uniforms.carStreetDirection = this.streetDirection;
            shader.uniforms.carStreetStrength = this.streetStrength;
            shader.uniforms.carMoonDirection = this.moonDirection;
            shader.uniforms.carMoonStrength = this.moonStrength;
            shader.fragmentShader = `
              uniform vec3 carSky, carGround, carStreetDirection, carMoonDirection;
              uniform float carReflection, carStreetStrength, carMoonStrength;
            ` + shader.fragmentShader;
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
