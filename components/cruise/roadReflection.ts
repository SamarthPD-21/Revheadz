import * as THREE from "three";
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
      if (markings) shader.uniforms.uRoadMarkings = { value: markings };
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
          ${markings ? "uniform sampler2D uRoadMarkings;" : ""}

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
            return textureLod(uRetroProjection, beamUv, 0.0).r * returnLobe * distanceFade;
          }`)
        .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
          if (uRetroPower > 0.0) {
            float mask = ${markings ? "texture2D(uRoadMarkings, vMapUv).r" : "1.0"};
            if (mask > 0.0) totalEmissiveRadiance += ${markings ? "vec3(0.95, 0.95, 0.89)" : "diffuseColor.rgb"}
              * (${strength.toFixed(2)} * uRetroPower * mask * roadRetroreflection());
          }`);
    };
  }
}
