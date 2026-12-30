import * as THREE from "three";
import { HEIGHT_FOG } from "../../lib/cruise/heightFog";

/**
 * The low mist the materials lay over themselves where it is not raymarched: extinction per metre
 * on its floor (0 for none), and the floor's world height. One array, shared by every program.
 */
const MIST_AIR = new Float32Array(2);

export function setMistAir(density: number, floorY: number): void {
  MIST_AIR[0] = density;
  MIST_AIR[1] = floorY;
}

/**
 * Makes the ordinary fog sensitive to height, in every material that takes it: thicker on ground
 * below the eye, thinner and a little bluer on what rises above, with the low mist integrated along
 * each ray's own height. A few operations per pixel, so every preset has it. Must run before any
 * material is compiled.
 */
export function installAltitudeFog(): void {
  const chunk = THREE.ShaderChunk;
  if (chunk.fog_vertex.includes("vFogRise")) return;
  // a typed array is handed on by reference when three clones a material's uniforms
  const air = { value: MIST_AIR };
  Object.assign(THREE.UniformsLib.fog, { uMistAir: air });
  for (const { uniforms } of Object.values(THREE.ShaderLib)) {
    if (uniforms.fogDensity) uniforms.uMistAir = air;
  }
  chunk.fog_pars_vertex = chunk.fog_pars_vertex.replace("varying float vFogDepth;", "varying float vFogDepth;\n\tvarying float vFogRise;");
  // world up, seen from the camera, is the view matrix's second column
  chunk.fog_vertex = chunk.fog_vertex.replace("vFogDepth = - mvPosition.z;", "vFogDepth = - mvPosition.z;\n\tvFogRise = dot( mvPosition.xyz, viewMatrix[ 1 ].xyz );");
  chunk.fog_pars_fragment = chunk.fog_pars_fragment.replace("varying float vFogDepth;", "varying float vFogDepth;\n\tvarying float vFogRise;\n\tuniform vec2 uMistAir;");
  chunk.fog_fragment = `#ifdef USE_FOG

	#ifdef FOG_EXP2

		float fogRise = vFogRise / 60.0;
		float fogThin = abs( fogRise ) < 0.01 ? 1.0 - 0.5 * fogRise : ( 1.0 - exp( - fogRise ) ) / fogRise;
		float fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth * clamp( fogThin, 0.6, 1.3 ) );

	#else

		float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );

	#endif

	if ( uMistAir.x > 0.0 ) {

		float mistLength = clamp( vFogDepth, ${HEIGHT_FOG.start.toFixed(1)}, ${HEIGHT_FOG.max.toFixed(1)} ) - ${HEIGHT_FOG.start.toFixed(1)};
		float mistEye = max( cameraPosition.y - uMistAir.y, 0.0 ) / ${HEIGHT_FOG.scale.toFixed(1)};
		float mistEnd = max( cameraPosition.y + vFogRise - uMistAir.y, 0.0 ) / ${HEIGHT_FOG.scale.toFixed(1)};
		float mistRise = mistEnd - mistEye;
		float mistMean = abs( mistRise ) < 0.01 ? exp( - 0.5 * ( mistEye + mistEnd ) ) : ( exp( - mistEye ) - exp( - mistEnd ) ) / mistRise;
		fogFactor = 1.0 - ( 1.0 - fogFactor ) * exp( - uMistAir.x * mistMean * mistLength );

	}

	vec3 fogTint = mix( fogColor, fogColor * vec3( 0.92, 0.97, 1.06 ), smoothstep( 5.0, 120.0, vFogRise ) );
	gl_FragColor.rgb = mix( gl_FragColor.rgb, fogTint, fogFactor );

#endif`;
}
