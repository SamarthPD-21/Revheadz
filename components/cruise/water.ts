import * as THREE from "three";
import type { Tier } from "../../lib/cruise/graphicsQuality";
import { GRID_M } from "../../lib/cruise/ground";
import { mulberry32 } from "../../lib/cruise/noise";
import { WATER_Y } from "../../lib/cruise/road";
import { FULL_DEPTH, SLOPE_FILTER, STILL_DEPTH, WATER_QUALITY, WAVES, waterOrigin, waterStrength } from "../../lib/cruise/waterWaves";
import { applyPlanar, type PlanarUniforms } from "./planarReflection";

/** A single indexed surface. Split the coarse triangles along each inner rim
 * at the fine grid's midpoints so both sides share the displaced vertices. */
export function waterGrid(tier: Tier): THREE.BufferGeometry {
  const points: number[] = [], indices: number[] = [];
  const vertices = new Map<number, number>();
  const vertex = (x: number, z: number) => {
    const key = x * 65536 + z;
    let i = vertices.get(key);
    if (i === undefined) {
      i = points.length / 3;
      points.push(x, 0, z);
      vertices.set(key, i);
    }
    return i;
  };

  let inner = 0;
  for (let step = WATER_QUALITY[tier].spacing; step <= 4; step *= 2) {
    const outer = step === 0.5 ? 24 : step === 1 ? 52 : step === 2 ? 100 : 224;
    // Beyond the last moving ring, stretch one flat row out to the horizon.
    const edge = outer + (step === 4 ? step : 0);
    const extend = (x: number) => Math.abs(x) > outer ? Math.sign(x) * 7000 : x;
    for (let z = -edge; z < edge; z += step) {
      for (let x = -edge; x < edge; x += step) {
        const insideX = x >= -inner && x < inner;
        const insideZ = z >= -inner && z < inner;
        if (insideX && insideZ) continue;
        const a = vertex(extend(x), extend(z)), b = vertex(extend(x + step), extend(z));
        const c = vertex(extend(x), extend(z + step)), d = vertex(extend(x + step), extend(z + step));
        if (insideZ && x === inner) {
          const m = vertex(x, z + step / 2);
          indices.push(a, m, b, m, c, b);
        } else if (insideX && z === inner) {
          const m = vertex(x + step / 2, z);
          indices.push(a, c, m, m, c, b);
        } else indices.push(a, c, b);
        if (insideZ && x + step === -inner) {
          const m = vertex(x + step, z + step / 2);
          indices.push(b, c, m, m, c, d);
        } else if (insideX && z + step === -inner) {
          const m = vertex(x + step / 2, z + step);
          indices.push(b, c, m, b, m, d);
        } else indices.push(b, c, d);
      }
    }
    inner = outer;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(points, 3));
  geometry.setIndex(indices);
  return geometry;
}

/** Slopes in RG, wave crest in B. A periodic spectrum allows trilinear
 * filtering down to a flat normal without a seam or a tangent frame. */
function rippleTexture(): THREE.DataTexture {
  const size = 128;
  const random = mulberry32(51);
  const modes = Array.from({ length: 16 }, () => {
    const x = Math.round(3 + random() * 9), z = Math.round(random() * 20 - 10);
    return { x, z, phase: random() * Math.PI * 2, weight: 1 / Math.hypot(x, z) };
  });
  const pixels = new Uint8ClampedArray(size * size * 4);
  for (let z = 0; z < size; z++) for (let x = 0; x < size; x++) {
    let dx = 0, dz = 0, h = 0;
    for (const mode of modes) {
      const angle = (mode.x * x + mode.z * z) * (2 * Math.PI / size) + mode.phase;
      const slope = mode.weight * Math.cos(angle);
      dx += slope * mode.x;
      dz += slope * mode.z;
      h += Math.sin(angle);
    }
    const i = (z * size + x) * 4;
    pixels[i] = 127.5 + 18 * dx;
    pixels[i + 1] = 127.5 + 18 * dz;
    pixels[i + 2] = 127.5 + 19 * h;
    pixels[i + 3] = 255;
  }
  const texture = new THREE.DataTexture(new Uint8Array(pixels.buffer), size, size);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

const FAR_DEPTH = 28;

// The three ground vertices under this point, using the terrain's diagonal.
// Return depth and its horizontal gradient for the shore envelope's derivative.
const vertexCode = `
  uniform sampler2D uBed;
  uniform vec2 uBedOrigin;
  uniform vec4 uPhase;
  uniform float uStrength;
  varying vec3 vLake;
  vec3 lakeBed(vec2 p) {
    vec2 cell = (p - uBedOrigin) / ${GRID_M.toFixed(1)};
    ivec2 base = ivec2(floor(cell));
    vec2 f = fract(cell);
    int side = f.x + f.y > 1.0 ? 1 : 0;
    ivec2 corner = base + ivec2(side);
    int stepDir = 1 - 2 * side;
    float d = texelFetch(uBed, corner, 0).r;
    vec2 gradient = vec2(texelFetch(uBed, corner + ivec2(stepDir, 0), 0).r,
                         texelFetch(uBed, corner + ivec2(0, stepDir), 0).r) - d;
    gradient *= float(stepDir);
    return vec3(d + dot(gradient, f - float(side)), gradient / ${GRID_M.toFixed(1)});
  }
  vec3 envelope(float low, float high, vec3 field) {
    float t = clamp((field.x - low) / (high - low), 0.0, 1.0);
    return vec3(t*t*(3.0 - 2.0*t), field.yz * (6.0*t*(1.0 - t)/(high - low)));
  }
`;

function swellCode(count: number): string {
  const waves = WAVES.slice(0, count).map((w, i) => `
    {
      vec2 k = vec2(${w.x}, ${w.z});
      float angle = dot(position.xz, k) + uPhase[${i}];
      vec3 fade = envelope(${(w.reach * 0.6).toFixed(1)}, ${w.reach.toFixed(1)}, rangeField);
      float amplitude = ${w.amplitude} * (1.0 - fade.x);
      height += amplitude * sin(angle);
      slope += k * amplitude * cos(angle) - ${w.amplitude} * sin(angle) * fade.yz;
    }`).join("");
  return `
    vec2 pointXZ = modelMatrix[3].xz + position.xz;
    vec2 delta = pointXZ - cameraPosition.xz;
    float radius = length(delta);
    vec3 bed = radius < 300.0 ? lakeBed(pointXZ) : vec3(${FAR_DEPTH.toFixed(1)}, 0.0, 0.0);
    vLake = vec3(position.xz, bed.x);
    float height = 0.0;
    vec2 slope = vec2(0.0);
    if (radius < ${WAVES[0].reach}.0 && bed.x > ${STILL_DEPTH} && uStrength > 0.0) {
      vec3 rangeField = vec3(radius, delta / max(radius, 0.001));
      ${waves}
      vec3 shore = uStrength * envelope(${STILL_DEPTH}, ${FULL_DEPTH}, bed);
      slope = slope * shore.x + height * shore.yz;
      height *= shore.x;
    }
    vec3 objectNormal = normalize(vec3(-slope.x, 1.0, -slope.y));
  `;
}

const fragmentCode = `
  uniform sampler2D uRipple;
  uniform float uStrength;
  uniform float uWaterTime;
  uniform vec2 uLakeCentre;
  varying vec3 vLake;

  // Rotate each field back to world axes before adding its slopes. Keep the
  // texture coordinates small even a long way from the start of the drive.
  vec3 rippleField(mat2 turn, float tile, vec2 drift, float footprint, float dist) {
    vec2 shift = fract((turn * uLakeCentre + drift * uWaterTime) / tile);
    vec3 field = texture2D(uRipple, turn * vLake.xy / tile + shift).rgb * 2.0 - 1.0;
    float weight = (1.0 - smoothstep(0.028, 0.087, footprint / tile))
                 * (1.0 - smoothstep(4.0, 12.0, dist / tile));
    return vec3(field.xy * turn, field.z) * weight;
  }
`;

const normals = `
  float dist = length(vViewPosition);
  float footprint = max(length(dFdx(vLake.xy)), length(dFdy(vLake.xy)));
  vec3 broad = rippleField(mat2(0.8, 0.6, -0.6, 0.8), 24.7, vec2(-0.49, 0.11), footprint, dist);
  vec3 shortWave = rippleField(mat2(0.6, -0.8, 0.8, 0.6), 9.3, vec2(-0.32, -0.14), footprint, dist);
  // Long crossing ripples survive the elongated footprint viewed from a bridge.
  vec3 swell = rippleField(mat2(0.96, -0.28, 0.28, 0.96), 68.3, vec2(-1.74, 0.53), footprint, dist);
  vec3 longSwell = rippleField(mat2(0.42, 0.91, -0.91, 0.42), 173.0, vec2(-3.1, 1.2), footprint, dist);
  vec2 chop = longSwell.xy * 0.17 + swell.xy * 0.16 + broad.xy * 0.2 + shortWave.xy * 0.11;
  #ifdef FINE_RIPPLES
    chop += rippleField(mat2(0.28, 0.96, -0.96, 0.28), 3.8, vec2(0.16, -0.12), footprint, dist).xy * 0.055;
  #endif
  float depth = mix(max(vLake.z, 0.0), ${FAR_DEPTH.toFixed(1)}, smoothstep(190.0, 222.0, dist));
  float liquid = step(0.01, uStrength);
  chop *= uStrength * mix(0.18, 1.0, smoothstep(0.0, 0.65, depth));
  float crest = clamp(0.5 + 0.3 * longSwell.z + 0.35 * swell.z + 0.2 * broad.z, 0.0, 1.0);
  vec3 lakeUp = viewMatrix[1].xyz;
  vec3 eyeDir = normalize(vViewPosition);
  float elevation = abs(dot(lakeUp, eyeDir));
  float slopeWeight = mix(0.035, 1.0, smoothstep(${SLOPE_FILTER.elevation.join(", ")}, elevation))
                    * (1.0 - smoothstep(${SLOPE_FILTER.distance.map(v => v.toFixed(1)).join(", ")}, dist))
                    * (1.0 - smoothstep(${SLOPE_FILTER.footprint.join(", ")}, footprint));
  // Reuse the drifting crest fields to break up coherent swell fronts.
  float gust = clamp(0.8 + 0.55 * swell.z - 0.45 * longSwell.z, 0.35, 1.0);
  slopeWeight *= mix(gust, 1.0, slopeWeight);
  vec3 surface = normal - mat3(viewMatrix) * vec3(chop.x, 0.0, chop.y);
  normal = normalize(mix(lakeUp, surface, slopeWeight));
  crest = mix(0.5, crest, 0.25 + 0.75 * slopeWeight);
  float facing = saturate(dot(normal, eyeDir));
  float fresnel = 0.02 + 0.98 * pow(1.0 - facing, 5.0);
  // Broaden the sun's specular lobe as the small glints fall below a pixel.
  roughnessFactor += 0.105 * smoothstep(0.03, 0.75, footprint);
  float foam = 0.0;
  float opacityDepth = 0.91;
  #ifdef WATER_SHORE
    vec3 shallowColor = vec3(0.115, 0.44, 0.32);
    vec3 midColor = vec3(0.030, 0.155, 0.165);
    vec3 deepColor = vec3(0.008, 0.050, 0.085);
    vec3 body = mix(shallowColor, midColor, smoothstep(0.3, 5.5, depth));
    body = mix(body, deepColor, smoothstep(7.0, 36.0, depth));
    diffuseColor.rgb = body * mix(0.82, 1.14, crest);
    opacityDepth = mix(0.26, 0.97, smoothstep(0.0, 2.4, depth));
    float lace = 0.55 * broad.z + 0.45 * shortWave.z;
    float wash = 0.21 + 0.075 * sin(1.55 * uWaterTime + 3.0 * broad.z) + 0.16 * lace;
    foam = liquid * (1.0 - smoothstep(0.02, 0.23, abs(depth - wash)))
         * smoothstep(-0.45, 0.45, lace) * (1.0 - smoothstep(45.0, 140.0, dist));
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.84, 0.94, 0.9), foam * 0.86);
    roughnessFactor += foam * 0.35;
  #else
    diffuseColor.rgb *= mix(0.8, 1.2, crest);
  #endif
  diffuseColor.rgb = mix(vec3(0.115, 0.205, 0.255), diffuseColor.rgb, liquid);
  diffuseColor.a = mix(0.94, mix(opacityDepth, 0.99, max(fresnel, foam)), liquid);
`;

// Sample the filtered sky above the sharp sky/ground seam. Tint grazing
// reflections with the surrounding land until the mirror resolves it.
const environment = `
  #if defined(USE_ENVMAP) && defined(ENVMAP_TYPE_CUBE_UV)
    iblIrradiance += getIBLIrradiance(geometryNormal);
    vec3 ray = inverseTransformDirection(reflect(-geometryViewDir, geometryNormal), viewMatrix);
    float hill = smoothstep(-0.06, 0.31, mix(elevation, ray.y, 0.45));
    ray.y = max(0.075, ray.y);
    radiance = textureCubeUV(envMap, envMapRotation * normalize(ray), material.roughness).rgb
             * (1.15 * envMapIntensity) * mix(vec3(0.09, 0.17, 0.15), vec3(1.0), hill);
  #endif
`;

// The standard opaque dielectric keeps diffuse light even at a grazing
// angle. Partition it between underwater scattering and the reflected view.
const lakeLight = `
  #if defined(RE_IndirectSpecular)
    float reflection = liquid * (1.0 - foam) * (0.12 + 0.61 * fresnel);
    reflectedLight.directDiffuse *= 1.0 - reflection;
    reflectedLight.indirectDiffuse *= 1.0 - reflection;
    reflectedLight.indirectSpecular = mix(reflectedLight.indirectSpecular,
      radiance * reflection, liquid);
  #endif
`;

export class LakeWater {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  readonly ripples = rippleTexture();
  readonly bed: THREE.DataTexture;
  private readonly samples: Float32Array;
  private readonly bedOrigin = new THREE.Vector2();
  private readonly centre = new THREE.Vector2();
  private readonly phase = new THREE.Vector4();
  private readonly time = { value: 0 };
  private readonly strength = { value: waterStrength(0, false) };
  private tier: Tier = "medium";
  private frozen = false;
  private wind = 0;

  constructor(private readonly planar: PlanarUniforms, private readonly tileSize: number) {
    const size = 5 * tileSize / GRID_M + 1;
    this.samples = new Float32Array(size * size);
    this.bed = new THREE.DataTexture(this.samples, size, size, THREE.RedFormat, THREE.FloatType);
    this.resetBed(0, 0);
    this.mesh = new THREE.Mesh(waterGrid(this.tier), this.material());
    this.mesh.name = "lake water";
    this.mesh.position.y = WATER_Y;
    this.animate(0, 0);
  }

  private material(): THREE.MeshStandardMaterial {
    const quality = WATER_QUALITY[this.tier];
    const material = new THREE.MeshStandardMaterial({
      color: 0x0a3b49, transparent: true, roughness: this.frozen ? 0.34 : 0.115,
    });
    const features = (quality.shore ? "#define WATER_SHORE\n" : "")
      + (quality.ripples === 4 ? "#define FINE_RIPPLES\n" : "");
    material.customProgramCacheKey = () => `lake:${quality.waves}`;
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, {
        uRipple: { value: this.ripples }, uStrength: this.strength, uWaterTime: this.time,
        uPhase: { value: this.phase }, uLakeCentre: { value: this.centre },
        uBed: { value: this.bed }, uBedOrigin: { value: this.bedOrigin },
      });
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\n" + vertexCode)
        .replace("#include <beginnormal_vertex>", swellCode(quality.waves))
        .replace("#include <begin_vertex>", "#include <begin_vertex>\ntransformed.y += height;");
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\n" + features + fragmentCode)
        .replace("#include <normal_fragment_maps>", normals)
        .replace("#include <lights_fragment_maps>", environment)
        .replace("#include <lights_fragment_end>", "#include <lights_fragment_end>\n" + lakeLight);
    };
    if (quality.planar) applyPlanar(material, this.planar, "water");
    return material;
  }

  setTier(tier: Tier): void {
    if (WATER_QUALITY[tier] === WATER_QUALITY[this.tier]) return;
    this.tier = tier;
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.mesh.geometry = waterGrid(tier);
    this.mesh.material = this.material();
  }

  /** Five tiles across, refreshed only on tile crossings and terrain publication. */
  resetBed(tx: number, tz: number): void {
    this.bedOrigin.set((tx - 2) * this.tileSize, (tz - 2) * this.tileSize);
    this.samples.fill(0);
    this.bed.needsUpdate = true;
  }

  addTile(ix: number, iz: number, positions: ArrayLike<number>): void {
    const x = (ix * this.tileSize - this.bedOrigin.x) / GRID_M;
    const z = (iz * this.tileSize - this.bedOrigin.y) / GRID_M;
    const cells = this.tileSize / GRID_M;
    const width = this.bed.image.width;
    if (x < 0 || z < 0 || x + cells >= width || z + cells >= width) return;
    let src = 1;
    for (let j = 0; j <= cells; j++) {
      const row = (z + j) * width + x;
      for (let i = 0; i <= cells; i++, src += 3) this.samples[row + i] = WATER_Y - positions[src];
    }
    this.bed.needsUpdate = true;
  }

  move(x: number, z: number): void {
    const cx = waterOrigin(x), cz = waterOrigin(z);
    if (this.centre.x === cx && this.centre.y === cz) return;
    this.centre.set(cx, cz);
    this.mesh.position.set(cx, WATER_Y, cz);
    this.updatePhase();
  }

  private updatePhase(): void {
    for (let i = 0; i < WAVES.length; i++) {
      const w = WAVES[i];
      const angle = w.x * this.centre.x + w.z * this.centre.y + w.phase - this.time.value * w.rate;
      this.phase.setComponent(i, angle % (2 * Math.PI));
    }
  }

  animate(time: number, wind: number): void {
    this.wind = wind;
    this.time.value = time;
    this.strength.value = waterStrength(wind, this.frozen);
    this.updatePhase();
  }

  freeze(frozen: boolean): void {
    this.frozen = frozen;
    this.mesh.material.roughness = frozen ? 0.34 : 0.115;
    this.strength.value = waterStrength(this.wind, frozen);
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.ripples.dispose();
    this.bed.dispose();
  }
}
