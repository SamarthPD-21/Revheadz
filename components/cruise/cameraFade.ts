import * as THREE from "three";

export class CameraFade {
  readonly target = { value: new THREE.Vector3() };

  apply(material: THREE.Material, tree = false): void {
    const compile = material.onBeforeCompile;
    const key = material.customProgramCacheKey();
    material.customProgramCacheKey = () => `${key}:camera-fade:${tree}`;
    material.onBeforeCompile = (shader, renderer) => {
      compile.call(material, shader, renderer);
      shader.uniforms.uFadeTarget = this.target;
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vFadeWorld;")
        .replace("#include <project_vertex>", `#include <project_vertex>
          vec4 fadePosition = vec4(transformed, 1.0);
          #ifdef USE_INSTANCING
            fadePosition = instanceMatrix * fadePosition;
          #endif
          vFadeWorld = (modelMatrix * fadePosition).xyz;`);
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nuniform vec3 uFadeTarget; varying vec3 vFadeWorld;")
        .replace("#include <alphatest_fragment>", `#include <alphatest_fragment>
          vec3 arm = uFadeTarget - cameraPosition;
          float armLength2 = dot(arm, arm);
          vec3 fromEye = vFadeWorld - cameraPosition;
          float along = dot(fromEye, arm) / max(armLength2, 0.001);
          float nearVisibility = smoothstep(0.5, 3.0, length(fromEye));
          float corridor = length(fromEye - arm * clamp(along, 0.0, 1.0));
          float armVisibility = along > 0.0 && along < 0.95 && armLength2 > 1.0
            ? smoothstep(0.6, 1.5, corridor) : 1.0;
          ${tree ? `if (vFoliage > 0.5) {
            nearVisibility = min(nearVisibility, smoothstep(1.5, 4.0, distance(cameraPosition, vFadeWorld)));
            if (along > 0.0 && along < 0.95 && armLength2 > 1.0) {
              armVisibility = smoothstep(1.25, 2.35, corridor);
            }
          }` : ""}
          float nearFade = min(nearVisibility, armVisibility);
          if (nearFade <= 0.01) discard;
          float cameraDither = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
          if (cameraDither > nearFade) discard;`);
    };
  }
}
