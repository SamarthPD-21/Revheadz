import * as THREE from "three";
import { BLOOM_SIGNAL } from "./emissiveBloom";
import { REFLECTOR_FULL_GAIN, REFLECTOR_WEIGHT } from "../../lib/cruise/bloom";
import { BEAM_ANGLE, REFLECTOR_RANGE, type Beam } from "../../lib/cruise/headlights";

const PROJECTION_SCALE = 0.5 / Math.tan(BEAM_ANGLE);

/** Share of the sky that a soaked road mirrors, looking down at it and along it. */
export const WET_SKY_SHARE = { near: 0.35, grazing: 0.55 };

/** Most sky light a soaked road's dark surface takes: the clear-day level, without the overcast fill. */
export const WET_SKY_FILL = 0.45;

/**
 * Least a soaked road mirrors by day, as multiples of the horizon's brightness going
 * into the road, which returns only a small part of it. The capture alone is too dim
 * under cloud to read as wet. `limit` holds a clear sky's sheen down, and `tint` is how
 * much of the horizon's colour survives.
 */
export const WET_SKY_FLOOR = { near: 1.7, grazing: 2.5, limit: 0.3, tint: 0.25 };

/** The grey a wet road mirrors at the least, in linear space; nothing at night. */
export function wetSkyColor(horizon: THREE.Color, elevation: number, out: THREE.Color): THREE.Color {
  const luma = 0.2126 * horizon.r + 0.7152 * horizon.g + 0.0722 * horizon.b;
  const level = Math.min(1, WET_SKY_FLOOR.limit / Math.max(luma, 0.0001)) * THREE.MathUtils.smoothstep(elevation, -4, 8);
  const grey = luma * (1 - WET_SKY_FLOOR.tint);
  return out.setRGB(
    (grey + horizon.r * WET_SKY_FLOOR.tint) * level,
    (grey + horizon.g * WET_SKY_FLOOR.tint) * level,
    (grey + horizon.b * WET_SKY_FLOOR.tint) * level,
  );
}

export class RoadReflection {
  private readonly sky = { value: new THREE.Color(0) };
  private readonly origin = { value: new THREE.Vector3() };
  private readonly forward = { value: new THREE.Vector3() };
  private readonly right = { value: new THREE.Vector3() };
  private readonly up = { value: new THREE.Vector3() };
  private readonly projection = { value: null as THREE.Texture | null };
  private readonly range = { value: new THREE.Vector2() };
  private readonly power = { value: 0 };
  private readonly tailPool = { value: new THREE.Vector4() };
  private readonly tailHeading = { value: new THREE.Vector2() };

  updateTail(position: THREE.Vector3, heading: number, length: number, running: number, brake: number): void {
    const power = 0.003 * running + 0.03 * brake;
    this.tailPool.value.w = power;
    if (power <= 0) return;
    const x = Math.cos(heading), z = Math.sin(heading);
    const behind = length * 0.5 + 0.9;
    this.tailHeading.value.set(x, z);
    this.tailPool.value.set(position.x - x * behind, position.y, position.z - z * behind, power);
  }

  update(map: THREE.Texture, beam: Beam, origin: THREE.Vector3, target: THREE.Vector3, strength: number): void {
    this.origin.value.copy(origin);
    const forward = this.forward.value.subVectors(target, origin).normalize();
    const right = this.right.value.set(-forward.z, 0, forward.x).normalize();
    this.up.value.crossVectors(right, forward);
    this.projection.value = map;
    this.range.value.set(REFLECTOR_RANGE[beam].fade, REFLECTOR_RANGE[beam].reach);
    this.power.value = strength;
  }

  setSky(horizon: THREE.Color, elevation: number): void {
    wetSkyColor(horizon, elevation, this.sky.value);
  }

  turnOff(): void {
    this.power.value = 0;
  }

  apply(material: THREE.MeshStandardMaterial, strength: number, markings?: THREE.Texture): void {
    const compile = material.onBeforeCompile;
    const key = material.customProgramCacheKey();
    material.customProgramCacheKey = () => `${key}:road-reflection:${strength}:${!!markings}`;
    material.onBeforeCompile = (shader, renderer) => {
      compile.call(material, shader, renderer);
      shader.uniforms.uRetroOrigin = this.origin;
      shader.uniforms.uRetroForward = this.forward;
      shader.uniforms.uRetroRight = this.right;
      shader.uniforms.uRetroUp = this.up;
      shader.uniforms.uRetroProjection = this.projection;
      shader.uniforms.uRetroRange = this.range;
      shader.uniforms.uRetroPower = this.power;
      if (markings) {
        shader.uniforms.uRoadSky = this.sky;
        shader.uniforms.uRoadMarkings = { value: markings };
        shader.uniforms.uTailPool = this.tailPool;
        shader.uniforms.uTailHeading = this.tailHeading;
      }
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vRetroWorld;")
        .replace("#include <project_vertex>", `#include <project_vertex>
          vec4 retroPosition = vec4(transformed, 1.0);
          #ifdef USE_INSTANCING
            retroPosition = instanceMatrix * retroPosition;
          #endif
          vRetroWorld = (modelMatrix * retroPosition).xyz;`);
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <lights_fragment_end>", markings ? `
          // A wet film mirrors the sky, more strongly down the road. The low sky it
          // looks into can be far brighter than the cloud overhead, so that bounds it,
          // over a floor of cloud grey; the planar mirror takes over where it can.
          #ifdef USE_ENVMAP
            float wetGrazing = 1.0 - smoothstep(0.08, 0.55, saturate(dot(geometryNormal, geometryViewDir)));
            float wetOverhead = luminance(iblIrradiance) * RECIPROCAL_PI;
            float wetLimit = min(1.0, wetOverhead / max(luminance(radiance), 0.0001));
            float wetShare = mix(${WET_SKY_SHARE.near.toFixed(2)}, ${WET_SKY_SHARE.grazing.toFixed(2)}, wetGrazing);
            radiance *= mix(1.0, wetLimit * wetShare / max(envMapIntensity, 0.001), uRoadWet);
            iblIrradiance *= mix(1.0, min(1.0, ${WET_SKY_FILL.toFixed(2)} / max(envMapIntensity, 0.001)), uRoadWet);
            vec3 wetGrey = uRoadSky * mix(${WET_SKY_FLOOR.near.toFixed(2)}, ${WET_SKY_FLOOR.grazing.toFixed(2)}, wetGrazing);
            radiance = mix(radiance, max(radiance, wetGrey), uRoadWet);
          #endif
          #include <lights_fragment_end>` : "#include <lights_fragment_end>")
        .replace("#include <common>", `#include <common>
          varying vec3 vRetroWorld;
          uniform vec3 uRetroOrigin, uRetroForward, uRetroRight, uRetroUp;
          uniform vec2 uRetroRange;
          uniform float uRetroPower;
          uniform sampler2D uRetroProjection;
          ${markings ? `
          uniform sampler2D uRoadMarkings;
          uniform vec3 uRoadSky;
          uniform vec4 uTailPool;
          uniform vec2 uTailHeading;
          ` : ""}

          float roadRetroreflection() {
            vec3 fromLamp = vRetroWorld - uRetroOrigin;
            float along = dot(fromLamp, uRetroForward);
            if (along < 0.5 || along >= uRetroRange.y) return 0.0;
            vec2 tangent = vec2(dot(fromLamp, uRetroRight), dot(fromLamp, uRetroUp)) / along;
            vec2 beamUv = 0.5 + tangent * ${PROJECTION_SCALE};
            if (any(lessThan(beamUv, vec2(0.0))) || any(greaterThan(beamUv, vec2(1.0)))) return 0.0;
            float alignment = dot(normalize(fromLamp), normalize(vRetroWorld - cameraPosition));
            float returnLobe = smoothstep(0.94, 0.997, alignment);
            float distanceFade = 1.0 - smoothstep(uRetroRange.x, uRetroRange.y, length(fromLamp));
            float retro = textureLod(uRetroProjection, beamUv, 0.0).r * returnLobe * distanceFade;
            ${markings ? "return min(retro, 0.72);" : "return retro;"}
          }`)
        .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
          ${markings ? `
          if (uTailPool.w > 0.0) {
            vec3 offset = vRetroWorld - uTailPool.xyz;
            vec2 local = vec2(dot(offset.xz, uTailHeading),
              dot(offset.xz, vec2(-uTailHeading.y, uTailHeading.x))) / vec2(0.42, 0.34);
            float radius = dot(local, local);
            float falloff = (1.0 - smoothstep(0.6, 1.0, radius)) * exp(-radius * 2.0);
            if (falloff > 0.0) {
              float asphalt = 1.0 - texture2D(uRoadMarkings, vMapUv).r;
              float heightFade = 1.0 - smoothstep(0.35, 1.0, abs(offset.y));
              totalEmissiveRadiance += vec3(1.0, 0.035, 0.018)
                * (uTailPool.w * falloff * falloff * heightFade * asphalt);
            }
          }` : ""}
          if (uRetroPower > 0.0) {
            float mask = ${markings ? "texture2D(uRoadMarkings, vMapUv).r" : "1.0"};
            float retroGain = ${strength.toFixed(2)} * uRetroPower * mask * roadRetroreflection();
            ${markings ? "" : "retroGain = min(retroGain, 1.6);"}
            if (mask > 0.0) totalEmissiveRadiance += ${markings ? "vec3(0.95, 0.95, 0.89)" : "diffuseColor.rgb"} * retroGain;
            ${markings ? "" : `vBloomWeight = ${REFLECTOR_WEIGHT.toFixed(3)} * clamp(retroGain / ${REFLECTOR_FULL_GAIN.toFixed(3)}, 0.0, 1.0);`}
          }`);
      // reflectors glow faintly; painted lines never do
      if (!markings) {
        shader.uniforms.uBloomSignal = BLOOM_SIGNAL;
        shader.fragmentShader = "uniform float uBloomSignal;\nfloat vBloomWeight = 0.0;\n" + shader.fragmentShader.replace("#include <opaque_fragment>", `#include <opaque_fragment>
          #ifdef OPAQUE
            gl_FragColor.a = 1.0 - vBloomWeight * uBloomSignal;
          #endif`);
      }
    };
  }
}
