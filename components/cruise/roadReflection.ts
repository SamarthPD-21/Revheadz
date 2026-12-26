import * as THREE from "three";
import { BLOOM_SIGNAL } from "./emissiveBloom";
import { REFLECTOR_FULL_GAIN, REFLECTOR_WEIGHT } from "../../lib/cruise/bloom";
import { BEAM_ANGLE, REFLECTOR_RANGE, type Beam } from "../../lib/cruise/headlights";

const PROJECTION_SCALE = 0.5 / Math.tan(BEAM_ANGLE);

export class RoadReflection {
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
        .replace("#include <common>", `#include <common>
          varying vec3 vRetroWorld;
          uniform vec3 uRetroOrigin, uRetroForward, uRetroRight, uRetroUp;
          uniform vec2 uRetroRange;
          uniform float uRetroPower;
          uniform sampler2D uRetroProjection;
          ${markings ? `
          uniform sampler2D uRoadMarkings;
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
