import { REFLECTION_LAYER } from "./planarReflection";
import { moonlightAmbient, moonPhase } from "../../lib/cruise/headlights";
import * as THREE from "three";
import { SEASONS, type Season } from "../../lib/cruise/seasons";
import { Lensflare, LensflareElement } from "three/examples/jsm/objects/Lensflare.js";
import { Sky } from "three/examples/jsm/objects/Sky.js";
import { mulberry32, smoothstep } from "../../lib/cruise/noise";
import { snapShadowFocus } from "../../lib/cruise/shadows";
import { EnvWatch } from "./envWatch";
import { EnvironmentFilter } from "./environmentFilter";
import { BLOOM_SIGNAL } from "./emissiveBloom";
import { sunBloomWeight } from "../../lib/cruise/bloom";
import { createGrade, resolveGrade, type Rgb } from "../../lib/cruise/colorGrade";
import { sunShaftStrength } from "../../lib/cruise/scattering";
import type { Flare } from "./flareOverlay";

const WINTER_SUN = new THREE.Color(0xc4d8ed);
const WINTER_GROUND = new THREE.Color(0x9caebd);
const WINTER_HAZE = new THREE.Color(0xb0c5d4);
const AUTUMN_HAZE = new THREE.Color(0xc0a080);

import { weatherAt, type Forecast, type Weather } from "../../lib/cruise/forecast";
export type { Weather };

/** A colour picked as sRGB (three.js works in linear light). */
const srgb = (r: number, g: number, b: number) => new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace);

const NIGHT_FOG = srgb(0.018, 0.028, 0.06);
const DUSK_FOG = srgb(0.78, 0.5, 0.38);
const DAY_FOG = srgb(0.66, 0.76, 0.88);
const GREY = srgb(0.52, 0.55, 0.6);

const SKY_DAY = srgb(0.62, 0.76, 1);
const SKY_NIGHT = srgb(0.13, 0.18, 0.36);
const SKY_MOONLIT = srgb(0.25, 0.34, 0.53);
const SKY_GOLD = srgb(1, 0.7, 0.5);
const CLOUD_NIGHT = srgb(0.05, 0.06, 0.1);
const HORIZON = new THREE.Color(0.05, 0.07, 0.14);
const GROUND_NIGHT = srgb(0.012, 0.016, 0.02);
const GROUND_DAY = srgb(0.2, 0.24, 0.17);
const ENV_NIGHT = new THREE.Color(0.01, 0.015, 0.035);
const WEATHER = { clear: 0, haze: 1, fog: 2, rain: 3 };
const DENSITY = { clear: 0.00036, haze: 0.0007, fog: 0.0045, rain: 0.0022 };
const COVERAGE = { clear: 0.44, haze: 0.55, fog: 0.72, rain: 0.97 };
export function sunElevation(hour: number, season: Season): number {
  const dayFrac = (hour - 6) / 13.5;
  const nightFrac = (((hour - 19.5) % 24) + 24) % 24 / 10.5;
  return dayFrac >= 0 && dayFrac <= 1
    ? (season === "winter" ? 28 : season === "autumn" ? 43 : 55) * Math.sin(dayFrac * Math.PI)
    : -20 * Math.sin(nightFrac * Math.PI);
}

export function environmentKey(elevation: number, weather: Weather, cloud: number, season: Season): number {
  return Math.round(elevation / 5) + (weather === "changing" ? 4 + Math.round(cloud * 40) : WEATHER[weather]) * 32 + (SEASONS.indexOf(season) + 1) * 2048;
}

function solarDirection(out: THREE.Vector3, hour: number, elevation: number): void {
  const azimuth = 100 + ((hour - 6) / 13.5) * 160;
  out.setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - elevation), THREE.MathUtils.degToRad(azimuth));
}

/** Marks the sun's disc, and nothing else in the sky, as a glow source. */
function markSunDisc(sky: Sky, weight: THREE.IUniform<number>): void {
  const material = sky.material;
  material.uniforms.uSunBloom = weight;
  material.uniforms.uBloomSignal = BLOOM_SIGNAL;
  material.fragmentShader = "uniform float uSunBloom, uBloomSignal;\n" + material.fragmentShader.replace(
    "gl_FragColor = vec4( retColor, 1.0 );",
    "gl_FragColor = vec4( retColor, 1.0 - sundisk * uSunBloom * uBloomSignal );",
  );
}

function setSky(sky: Sky, direction: THREE.Vector3, elevation: number, cloudy: number): void {
  const u = sky.material.uniforms;
  u.sunPosition.value.copy(direction);
  u.turbidity.value = 2.5 + cloudy * 12;
  u.rayleigh.value = 1.7 + cloudy * 1.0 + (1 - smoothstep(0, 18, elevation)) * 1.2;
  u.mieCoefficient.value = 0.004 + cloudy * 0.02;
  u.mieDirectionalG.value = 0.8;
}

function fogColor(fog: THREE.Color, grey: THREE.Color, elevation: number, day: number, night: number, cloudy: number, season: Season): THREE.Color {
  fog.copy(DUSK_FOG).lerp(DAY_FOG, smoothstep(2, 22, elevation));
  fog.lerp(NIGHT_FOG, night);
  fog.lerp(grey.copy(GREY).multiplyScalar(0.12 + 0.88 * day), cloudy * 0.85);
  if (season === "winter") fog.lerp(WINTER_HAZE, day * 0.25);
  else if (season === "autumn") fog.lerp(AUTUMN_HAZE, day * 0.18);
  return fog;
}

function tintColor(color: THREE.Color, tint: Rgb): void {
  color.r *= tint.r;
  color.g *= tint.g;
  color.b *= tint.b;
}

/** What the time of day and weather do to the light, worked out once per change. */
export interface Light {
  /** Sun height above the horizon, degrees. */
  elevation: number;
  /** 0 by day, 1 in full night. */
  night: number;
  fog: THREE.Color;
  /** How wet the road is, 0-1. */
  wet: number;
}

/**
 * Sky, sun, moon, stars, fog and the ambient light, all driven by the hour (0-24) and the
 * weather. The sky is the physical (Preetham) model, so sunrise and sunset colour
 * themselves; a starry dome fades in over it after dark. The car's paint reflects a
 * pre-filtered copy of the sky, refreshed whenever the light has changed enough to see.
 */
export class Atmosphere {
  readonly group = new THREE.Group();
  readonly sun = new THREE.DirectionalLight(0xffffff, 3);
  readonly moon = new THREE.DirectionalLight(0x9fb4ff, 0.2);
  readonly hemi = new THREE.HemisphereLight(0xbfd6ff, 0x3a3020, 1);
  private readonly sky = new Sky();
  private readonly sunBloom = { value: 0 };
  private readonly night: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;
  private readonly stars: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  private readonly moonDisc: THREE.Mesh<THREE.CircleGeometry, THREE.ShaderMaterial>;
  private readonly environmentMoon: THREE.Mesh<THREE.CircleGeometry, THREE.ShaderMaterial>;
  private readonly clouds: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  /** A band of haze along the horizon, the fog's colour, so distant land melts into the sky. */
  private readonly haze: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;
  private readonly pmrem: EnvironmentFilter;
  private readonly envSky = new Sky();
  private readonly envDirection = new THREE.Vector3();
  private readonly envFog = new THREE.Color();
  private readonly clearColor = new THREE.Color();
  private readonly preparedClearColor = new THREE.Color();
  private preparedKey = NaN;
  private preparedHour = NaN;
  private preparedCloud = NaN;
  private preparedNight = 0;
  private readonly envScene = new THREE.Scene();
  /** The land under the reflected sky, so water and paint reflect ground below the horizon, not more sky. */
  private readonly envGround = new THREE.Mesh(
    new THREE.SphereGeometry(400, 32, 8, 0, Math.PI * 2, Math.PI / 2 + 0.01, Math.PI / 2),
    new THREE.MeshBasicMaterial({ side: THREE.BackSide }),
  );
  private readonly environments = new Map<number, THREE.WebGLRenderTarget>();
  private envKey = NaN;
  /** Set only with ?debug. */
  envWatch: EnvWatch | null = null;
  private disposed = false;
  private readonly flarePosition = new THREE.Vector3();
  private readonly flareAim = new THREE.Vector3();
  private readonly greyFog = new THREE.Color();
  /** Whether the time of day and weather colour the lights, fog and exposure. */
  grading = true;
  readonly grade = createGrade();
  private readonly gradeInput = { elevation: 0, cloud: 0, haze: 0, wet: 0, rain: 0, winter: 0 };
  /** The fog as seen: graded, where `light.fog` (which the reflections are filtered with) is not. */
  private readonly air = new THREE.Color();
  /** The sun's shadows: none, ordinary, or a finer map. */
  shadows: "off" | "on" | "high" = "on";
  readonly light: Light = { elevation: 30, night: 0, fog: DAY_FOG.clone(), wet: 0 };
  private readonly sunDir = new THREE.Vector3();
  /** The low sun as it lights the air: where it is, its colour and how strongly shafts show. */
  readonly shafts = { direction: this.sunDir, color: this.sun.color, strength: 0 };
  private readonly moonOffset = new THREE.Vector3();
  private readonly shadowFocus = new THREE.Vector3();
  private readonly cloudNoise: THREE.DataTexture;

  constructor(private readonly renderer: THREE.WebGLRenderer, seed = 42) {
    const noise = new Uint8Array(256 * 256);
    for (let y = 0; y < 256; y++) {
      for (let x = 0; x < 256; x++) {
        const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
        noise[y * 256 + x] = Math.floor((n - Math.floor(n)) * 255);
      }
    }
    this.cloudNoise = new THREE.DataTexture(noise, 256, 256, THREE.RedFormat);
    this.cloudNoise.wrapS = this.cloudNoise.wrapT = THREE.RepeatWrapping;
    this.cloudNoise.minFilter = this.cloudNoise.magFilter = THREE.LinearFilter;
    this.cloudNoise.needsUpdate = true;
    this.sky.scale.setScalar(4500);
    markSunDisc(this.sky, this.sunBloom);
    const u = this.sky.material.uniforms;
    u.mieDirectionalG.value = 0.8;
    this.group.add(this.sky);

    // the night: a deep blue dome with a glow along the horizon, fading in over the sky
    this.night = new THREE.Mesh(
      new THREE.SphereGeometry(4300, 32, 16),
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        transparent: true,
        depthWrite: false,
        fog: false,
        uniforms: { opacity: { value: 0 }, horizon: { value: new THREE.Color(0.05, 0.07, 0.14) } },
        vertexShader: "varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }",
        fragmentShader:
          "uniform float opacity; uniform vec3 horizon; varying vec3 vDir; void main(){ float h = max(vDir.y, 0.0); vec3 top = vec3(0.004,0.008,0.024); vec3 c = mix(horizon, top, pow(h, 0.45)); gl_FragColor = vec4(c, opacity); \n#include <tonemapping_fragment>\n#include <colorspace_fragment>\n}",
      }),
    );
    this.night.renderOrder = -1;
    this.group.add(this.night);

    this.haze = new THREE.Mesh(
      new THREE.SphereGeometry(4200, 48, 24),
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        transparent: true,
        depthWrite: false,
        fog: false,
        uniforms: {
          uColor: { value: new THREE.Color() },
          uSunColor: { value: new THREE.Color() },
          uSunDir: { value: new THREE.Vector3(0, 1, 0) },
          uThick: { value: 0.5 },
        },
        vertexShader: "varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }",
        fragmentShader: `
          uniform vec3 uColor, uSunColor, uSunDir;
          uniform float uThick;
          varying vec3 vDir;
          void main() {
            vec3 d = normalize(vDir);
            // thickest at the horizon, thinning upward; a warm glow in it around the sun
            float band = 1.0 - smoothstep(-0.03, 0.06 + 0.22 * uThick, d.y);
            float sun = pow(max(dot(d, uSunDir), 0.0), 6.0);
            vec3 c = mix(uColor, uSunColor, sun * 0.45);
            gl_FragColor = vec4(c, band * (0.35 + 0.55 * uThick));
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }`,
      }),
    );
    // after the night dome, before the clouds
    this.haze.renderOrder = 0;
    this.group.add(this.haze);

    const rand = mulberry32(seed);
    const n = 2600;
    const pos = new Float32Array(n * 3);
    const col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      // uniform over the upper sky, a few dipping to the horizon
      const y = Math.pow(rand(), 0.8) * 0.98 + 0.02;
      const a = rand() * Math.PI * 2;
      const r = Math.sqrt(1 - y * y);
      pos.set([Math.cos(a) * r * 4000, y * 4000, Math.sin(a) * r * 4000], i * 3);
      const b = 0.35 + Math.pow(rand(), 3) * 0.9;
      const warm = rand();
      col.set([b * (0.85 + warm * 0.15), b * 0.9, b * (1 - warm * 0.15)], i * 3);
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    sg.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
    this.stars = new THREE.Points(sg, new THREE.PointsMaterial({ size: 1.6, sizeAttenuation: false, vertexColors: true, transparent: true, opacity: 0, depthWrite: false, fog: false }));
    this.group.add(this.stars);

    this.moonDisc = new THREE.Mesh(new THREE.CircleGeometry(60, 32), new THREE.ShaderMaterial({
      uniforms: { opacity: { value: 0 }, phase: { value: moonPhase(seed) } },
      vertexShader: "varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }",
      fragmentShader: `uniform float opacity, phase; varying vec2 vUv;
        void main(){ vec2 p=vUv*2.0-1.0; float r=dot(p,p); if(r>1.0) discard;
        vec3 n=vec3(p,sqrt(max(0.0,1.0-r)));
        float lit=smoothstep(-0.025,0.025,dot(n,vec3(sin(phase),0.0,cos(phase))));
        float terrain=0.9+0.1*sin(p.x*43.0)*sin(p.y*37.0);
        gl_FragColor=vec4(vec3(0.80,0.86,1.0)*(0.025+lit*terrain),opacity);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        }`,
      transparent: true, depthWrite: false,
    }));
    this.group.add(this.moonDisc);
    this.environmentMoon = new THREE.Mesh(this.moonDisc.geometry, this.moonDisc.material.clone());
    this.environmentMoon.name = "moon reflection";
    this.environmentMoon.scale.setScalar(0.25);

    // clouds: one wide layer high overhead, its shapes drawn per pixel from noise in world space
    // (so they stay put as you drive under them, drifting on the wind), lit by the sun
    this.clouds = new THREE.Mesh(
      new THREE.PlaneGeometry(16000, 16000).rotateX(Math.PI / 2),
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        forceSinglePass: true,
        fog: false,
        uniforms: {
          uTime: { value: 0 },
          uCoverage: { value: 0.4 },
          uNoise: { value: this.cloudNoise },
          uSunDir: { value: new THREE.Vector3(0, 1, 0) },
          uSunColor: { value: new THREE.Color(1, 1, 1) },
          uSky: { value: new THREE.Color(0.5, 0.6, 0.8) },
          uDark: { value: 0 },
        },
        vertexShader: `
          varying vec3 vWorld;
          void main() {
            vec4 w = modelMatrix * vec4(position, 1.0);
            vWorld = w.xyz;
            gl_Position = projectionMatrix * viewMatrix * w;
          }`,
        fragmentShader: `
          uniform float uTime, uCoverage, uDark;
          uniform vec3 uSunDir, uSunColor, uSky;
          varying vec3 vWorld;
          uniform sampler2D uNoise;
          float noise(vec2 p) {
            vec2 i = floor(p), f = fract(p);
            vec2 u = f * f * (3.0 - 2.0 * f);
            return texture2D(uNoise, (i + u + 0.5) / 256.0).r;
          }
          float fbm(vec2 p, int octaves) {
            float s = 0.0, a = 0.5;
            for (int i = 0; i < 5; i++) {
              if (i >= octaves) break;
              s += a * noise(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p + vec2(17.1, 9.3); a *= 0.5;
            }
            return s;
          }
          void main() {
            vec2 p = vWorld.xz / 1500.0 + vec2(uTime * 0.0012, uTime * 0.0005);
            // warp the noise by itself, so the clouds billow instead of looking like smudges
            vec2 warp = vec2(fbm(p * 0.6 + 3.1, 3), fbm(p * 0.6 - 5.7, 3)) - 0.5;
            vec2 q = p + warp * 0.55;
            float n = fbm(q, 5);
            float threshold = mix(0.64, 0.22, uCoverage);
            float density = smoothstep(threshold, threshold + 0.11, n);
            // thicker cloud just towards the sun shades this bit: a cheap self-shadow
            vec2 toSun = normalize(uSunDir.xz + 1e-4);
            float toward = fbm(q + toSun * 0.04, 3) + (n - fbm(q, 3));
            float shade = clamp(1.0 - (toward - n) * 6.0, 0.35, 1.2);
            // thick middles are darker underneath; thin edges glow with the light through them
            float core = smoothstep(0.0, 0.28, n - threshold);
            vec3 view = normalize(vWorld - cameraPosition);
            float sunward = pow(max(dot(view, uSunDir), 0.0), 5.0);
            vec3 col = uSunColor * shade * (1.0 - core * 0.4) + uSky * (0.5 + core * 0.15);
            col += uSunColor * sunward * (1.0 - core) * 0.9; // the silver lining
            col *= 1.0 - uDark * 0.55;
            // high cirrus: thin streaks drawn out along the wind, far above the heaps
            vec2 c = vWorld.xz / 2600.0 + vec2(uTime * 0.0018, 0.0);
            float streak = fbm(vec2(c.x * 0.45 + c.y * 0.2, c.y * 3.2 - c.x * 0.6), 4);
            float cirrus = smoothstep(0.52, 0.78, streak) * (1.0 - density) * (1.0 - uDark) * 0.38;
            vec3 cirrusCol = uSunColor * 1.05 + uSky * 0.35;
            // per pixel: the layer is two huge triangles, so a distance worked out at its corners is useless
            float fade = 1.0 - smoothstep(4500.0, 8200.0, length(vWorld.xz - cameraPosition.xz));
            float a = density * 0.94 + cirrus;
            gl_FragColor = vec4(mix(cirrusCol, col, density / max(a, 1e-4) * 0.94), a * fade);
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }`,
      }),
    );
    this.clouds.position.y = 650;
    this.clouds.renderOrder = 1;
    this.group.add(this.clouds);
    for (const part of [this.sky, this.night, this.haze, this.stars, this.moonDisc, this.clouds]) part.layers.enable(REFLECTION_LAYER);

    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(1024, 1024);
    const cam = this.sun.shadow.camera;
    cam.left = -48;
    cam.right = 48;
    cam.top = 48;
    cam.bottom = -48;
    cam.near = 1;
    cam.far = 240;
    this.sun.shadow.bias = -0.00015;
    this.sun.shadow.normalBias = 0.045;
    this.sun.shadow.radius = 2;

    this.pmrem = new EnvironmentFilter(renderer);
    this.envSky.scale.setScalar(1000);
    this.envScene.add(this.envSky);
    this.envScene.add(this.envGround);
    this.envScene.add(this.environmentMoon);
  }

  private exposureBase = 1;
  private glare = 0;

  /** Street-lamp light in the eyes (0..1): trims exposure a little, so leaving a lit stretch opens it back up. */
  setGlare(glare: number): void {
    this.glare = glare;
    this.renderer.toneMappingExposure = this.exposureBase * (1 - 0.14 * glare);
  }

  /** Sets the hour, weather and reflections. */
  set(hour: number, weather: Weather, scene: THREE.Scene, season: Season = "summer", current: Forecast = weatherAt(weather, 1, 0)): void {
    const elevation = sunElevation(hour, season);
    solarDirection(this.sunDir, hour, elevation);
    const cloudy = current.cloud;
    setSky(this.sky, this.sunDir, elevation, cloudy);
    // only a low disc, and only where the lens flare (which adds to the alpha) is not already lighting it
    this.sunBloom.value = sunBloomWeight(elevation, cloudy);

    const day = smoothstep(-4, 8, elevation);
    const night = 1 - smoothstep(-9, -1, elevation);
    const golden = smoothstep(-3, 2, elevation) * (1 - smoothstep(6, 20, elevation));

    // sunlight: warm and low at the ends of the day, white and strong at noon, dimmed by cloud
    this.sun.position.copy(this.sunDir).multiplyScalar(60);
    this.sun.color.setRGB(1, 0.6 + 0.34 * smoothstep(2, 25, elevation), 0.38 + 0.48 * smoothstep(2, 30, elevation), THREE.SRGBColorSpace);
    this.sun.intensity = 3.4 * day * (1 - cloudy * 0.7);
    this.sun.castShadow = this.shadows !== "off";
    // (the shadow pass stays compiled; with the sun down its map just stops being redrawn)
    this.sun.shadow.autoUpdate = this.sun.castShadow && day > 0 && cloudy < 0.9;
    // (no shadows under a full overcast: faded out rather than switched off)
    this.sun.shadow.intensity = weather === "changing" ? 1 - smoothstep(0.6, 0.9, cloudy) : cloudy < 0.9 ? 1 : 0;
    // the sun's flare, when it's up and the sky's clear enough to see it
    this.flare ??= this.makeFlare();
    if (!this.flare.parent) this.group.add(this.flare);
    this.flare.position.copy(this.sunDir).multiplyScalar(4000);
    this.flare.visible = elevation > 1 && cloudy < 0.5;
    const flareScale = weather === "changing" ? 1 - smoothstep(0, 0.5, cloudy) : 1;
    this.flareElements.forEach(({ element, size }) => { element.size = size * flareScale; });
    // the flare switches on just above the horizon, so the shafts make way for it gradually
    const flareLight = this.flare.visible ? flareScale * smoothstep(1, 3, elevation) : 0;
    this.shafts.strength = sunShaftStrength(elevation, cloudy, flareLight);
    this.moonOffset.copy(this.sunDir).multiplyScalar(-60).setY(Math.abs(this.sunDir.y) * 60 + 20);
    // (a moonlit night: enough cool light to read the hills and the road edge by)
    this.moon.intensity = (0.06 + 0.3 * (0.5 + 0.5 * Math.cos(this.moonDisc.material.uniforms.phase.value))) * night * (1 - cloudy * 0.8);

    this.hemi.color.copy(SKY_NIGHT).lerp(SKY_DAY, day).lerp(SKY_GOLD, golden * 0.4);
    this.hemi.groundColor.setRGB(0.22 * day + 0.03, 0.18 * day + 0.03, 0.12 * day + 0.04, THREE.SRGBColorSpace);
    // the sky stays bright a while after sunset (and before sunrise) and lights the land from above
    const twilight = smoothstep(-7, 0, elevation) * (1 - smoothstep(0, 8, elevation));
    this.hemi.intensity = (0.22 + 0.5 * day + golden * 0.6 + twilight * 0.5) * (1 + cloudy * 0.6);
    const lunarAmbient = moonlightAmbient(this.moonDisc.material.uniforms.phase.value, night, cloudy);
    this.hemi.intensity += lunarAmbient;
    this.hemi.color.lerp(SKY_MOONLIT, lunarAmbient * 3);

    // fog follows the horizon: blue by day, amber at sunset, near black at night, grey in bad weather
    const fog = fogColor(this.light.fog, this.greyFog, elevation, day, night, cloudy, season);
    if (season === "winter") {
      this.sun.color.lerp(WINTER_SUN, 0.35);
      this.hemi.groundColor.lerp(WINTER_GROUND, day * 0.65);
    } else if (season === "spring") {
      this.sun.intensity *= 0.92;
      this.hemi.intensity *= 1.12;
    }
    const input = this.gradeInput;
    input.elevation = elevation;
    input.cloud = cloudy;
    input.haze = current.haze;
    input.wet = current.wet;
    input.rain = current.rain;
    input.winter = season === "winter" ? 0.6 + 0.4 * (current.snow ?? 0) : 0;
    const grade = resolveGrade(this.grade, input);
    const air = this.air.copy(fog);
    if (this.grading) {
      tintColor(this.sun.color, grade.sun);
      tintColor(this.hemi.color, grade.sky);
      tintColor(this.hemi.groundColor, grade.shadow);
      const grey = 0.2126 * air.r + 0.7152 * air.g + 0.0722 * air.b;
      air.r = grey + (air.r - grey) * grade.saturation;
      air.g = grey + (air.g - grey) * grade.saturation;
      air.b = grey + (air.b - grey) * grade.saturation;
      tintColor(air, grade.sky);
    }
    const density = (current.snow ?? 0) > 0 ? DENSITY.clear + current.haze * (DENSITY.fog - DENSITY.clear) : weather === "changing" ? DENSITY.clear + current.haze * (DENSITY.fog - DENSITY.clear) : DENSITY[weather];
    // the same fog object, changed in place (a new one would make every material re-check its shader)
    if (scene.fog instanceof THREE.FogExp2) {
      scene.fog.color.copy(air);
      scene.fog.density = density;
    } else scene.fog = new THREE.FogExp2(air, density);

    const hu = this.haze.material.uniforms;
    (hu.uColor.value as THREE.Color).copy(air);
    (hu.uSunColor.value as THREE.Color).copy(this.sun.color).multiplyScalar(day * (1 - cloudy * 0.8)).lerp(air, 0.35);
    hu.uSunDir.value.copy(this.sunDir);
    hu.uThick.value = Math.min(1, 0.25 + cloudy * 0.9 + golden * 0.3);

    const cu = this.clouds.material.uniforms;
    cu.uCoverage.value = weather === "changing" ? COVERAGE.clear + cloudy * (COVERAGE.rain - COVERAGE.clear) : COVERAGE[weather];
    cu.uSunDir.value.copy(this.sunDir);
    // lit gold and pink from underneath at the ends of the day (fading as the sun sinks well below),
    // grey-white at noon, a dim blue at night
    (cu.uSunColor.value as THREE.Color).copy(this.sun.color).multiplyScalar((0.25 + 0.9 * day) * smoothstep(-6, -1, elevation)).lerp(CLOUD_NIGHT, night);
    (cu.uSky.value as THREE.Color).copy(this.hemi.color).multiplyScalar(0.25 + 0.5 * day);
    cu.uDark.value = weather === "changing" ? cloudy * 0.65 + current.rain * 0.35 : weather === "rain" ? 1 : weather === "fog" ? 0.4 : 0;

    this.night.material.uniforms.opacity.value = night * 0.97;
    (this.night.material.uniforms.horizon.value as THREE.Color).copy(air).lerp(HORIZON, 0.5);
    this.stars.material.opacity = night * (1 - cloudy);
    this.moonDisc.material.uniforms.opacity.value = night * (1 - cloudy * 0.8);
    this.moonDisc.position.copy(this.moonOffset).normalize().multiplyScalar(3900);
    this.moonDisc.lookAt(0, 0, 0);
    this.environmentMoon.material.uniforms.phase.value = this.moonDisc.material.uniforms.phase.value;
    this.environmentMoon.material.uniforms.opacity.value = this.moonDisc.material.uniforms.opacity.value;
    this.environmentMoon.position.copy(this.moonOffset).normalize().multiplyScalar(975);
    this.environmentMoon.lookAt(0, 0, 0);

    // the eye adjusts: as the light on the ground falls (low sun, twilight, cloud) the exposure opens
    // up to keep the road readable, until it's properly night, which is left dark
    const lit = this.sun.intensity * Math.max(0, this.sunDir.y) + this.hemi.intensity;
    const adapted = Math.min(1.35, 0.62 * Math.sqrt(3.5 / Math.max(lit, 0.1)));
    this.exposureBase = THREE.MathUtils.lerp(Math.max(0.62, adapted), 0.97, night) * (this.grading ? grade.exposure : 1);
    this.setGlare(this.glare);
    this.light.elevation = elevation;
    this.light.night = night;
    this.light.wet = current.wet;
    scene.environmentIntensity = 0.15 + 0.3 * day;

    // reflections: re-filter the sky when the light has moved on enough to notice
    const key = environmentKey(elevation, weather, cloudy, season);
    if (key !== this.envKey) {
      this.envKey = key;
      let next = this.environments.get(key);
      if (next) {
        this.environments.delete(key);
      } else if (key === this.preparedKey && hour === this.preparedHour && cloudy === this.preparedCloud
        && this.renderer.getClearColor(this.clearColor).equals(this.preparedClearColor)) {
        next = this.pmrem.take() ?? undefined;
      }
      this.cancelPrewarm();
      if (next) {
        this.envWatch?.hit(key);
      } else {
        setSky(this.envSky, this.sunDir, elevation, cloudy);
        this.setEnvironmentGround(day, night, fog);
        const at = this.envWatch ? performance.now() : 0;
        next = this.pmrem.generate(this.envScene);
        this.envWatch?.miss(key, performance.now() - at);
      }
      this.environments.set(key, next);
      // two full days of sky fit (so a change of weather keeps the last one); the oldest leave first
      if (this.environments.size > 36) {
        const oldest = this.environments.keys().next().value!;
        this.environments.get(oldest)!.dispose();
        this.environments.delete(oldest);
      }
      scene.environment = next.texture;
    }
  }

  private setEnvironmentGround(day: number, night: number, fog: THREE.Color): void {
    this.envGround.material.color.copy(GROUND_NIGHT).lerp(GROUND_DAY, day).lerp(fog, 0.25);
    this.envScene.background = night > 0.5 ? ENV_NIGHT : null;
  }

  get environmentKey(): number {
    return this.envKey;
  }

  hasEnvironment(key: number): boolean {
    return this.environments.has(key);
  }

  beginPrewarm(key: number, hour: number, elevation: number, cloudy: number, season: Season): boolean {
    this.renderer.getClearColor(this.preparedClearColor);
    const day = smoothstep(-4, 8, elevation);
    const night = 1 - smoothstep(-9, -1, elevation);
    solarDirection(this.envDirection, hour, elevation);
    setSky(this.envSky, this.envDirection, elevation, cloudy);
    this.setEnvironmentGround(day, night, fogColor(this.envFog, this.greyFog, elevation, day, night, cloudy, season));
    this.preparedNight = night;
    this.preparedCloud = cloudy;
    this.setCaptureMoon();
    const started = this.pmrem.begin(this.envScene);
    this.restoreCaptureMoon();
    if (started) {
      this.preparedKey = key;
      this.preparedHour = hour;
    }
    return started;
  }

  stepPrewarm(): void {
    if (this.pmrem.capturing) {
      this.setCaptureMoon();
      this.pmrem.step();
      this.restoreCaptureMoon();
    } else this.pmrem.step();
  }

  private setCaptureMoon(): void {
    const moon = this.environmentMoon;
    moon.material.uniforms.opacity.value = this.preparedNight * (1 - this.preparedCloud * 0.8);
    moon.position.copy(this.envDirection).multiplyScalar(-60).setY(Math.abs(this.envDirection.y) * 60 + 20).normalize().multiplyScalar(975);
    moon.lookAt(0, 0, 0);
  }

  private restoreCaptureMoon(): void {
    const moon = this.environmentMoon;
    moon.material.uniforms.opacity.value = this.moonDisc.material.uniforms.opacity.value;
    moon.position.copy(this.moonOffset).normalize().multiplyScalar(975);
    moon.lookAt(0, 0, 0);
  }

  cancelPrewarm(): void {
    this.preparedKey = NaN;
    this.pmrem.cancel();
  }

  /** Prepare the requested sky before the first draw, without changing the live hour. */
  async warmEnvironments(hour: number, weather: Weather, scene: THREE.Scene): Promise<void> {
    if (!this.disposed) this.set(hour, weather, scene);
  }

  /** The flare draws its own shaders, so render it once while loading. */
  warmFlare(scene: THREE.Scene, camera: THREE.Camera): void {
    const flare = this.flare!;
    const visible = flare.visible;
    const shadowUpdate = this.sun.shadow.autoUpdate;
    this.sun.shadow.autoUpdate = this.sun.castShadow;
    this.flarePosition.copy(flare.position);
    camera.getWorldDirection(this.flareAim);
    flare.position.copy(this.flareAim).multiplyScalar(4000).add(camera.position).sub(this.group.position);
    flare.visible = true;
    try {
      this.renderer.render(scene, camera);
    } finally {
      flare.position.copy(this.flarePosition);
      flare.visible = visible;
      this.sun.shadow.autoUpdate = shadowUpdate;
    }
  }

  /** The flare's parts, for frames that have to draw it themselves; null until the hour is set. */
  get lensFlare(): Flare | null {
    return this.flareParts;
  }

  private flareParts: Flare | null = null;

  /** The sun seen through a lens: a soft glow round it and faint ghosts across the picture. */
  private flare: Lensflare | null = null;
  private flareTextures: THREE.Texture[] = [];
  private flareElements: { element: LensflareElement; size: number }[] = [];

  private makeFlare(): Lensflare {
    const tex = (inner: string, outer: string, ring = false) => {
      const c = document.createElement("canvas");
      c.width = c.height = 128;
      const g = c.getContext("2d")!;
      const grad = g.createRadialGradient(64, 64, ring ? 40 : 0, 64, 64, 64);
      if (ring) {
        grad.addColorStop(0, "rgba(0,0,0,0)");
        grad.addColorStop(0.5, inner);
        grad.addColorStop(1, "rgba(0,0,0,0)");
      } else {
        grad.addColorStop(0, inner);
        grad.addColorStop(0.25, outer);
        grad.addColorStop(1, "rgba(0,0,0,0)");
      }
      g.fillStyle = grad;
      g.fillRect(0, 0, 128, 128);
      const t = new THREE.CanvasTexture(c);
      this.flareTextures.push(t);
      return t;
    };
    const glow = tex("rgba(255,250,235,1)", "rgba(255,220,160,0.35)");
    const ghost = tex("rgba(255,255,255,0.5)", "rgba(255,255,255,0.12)");
    const halo = tex("rgba(255,240,210,0.18)", "", true);
    const f = new Lensflare();
    const parts: LensflareElement[] = [];
    this.flareParts = { lens: f, elements: parts };
    const add = (element: LensflareElement) => {
      parts.push(element);
      this.flareElements.push({ element, size: element.size });
      f.addElement(element);
    };
    add(new LensflareElement(glow, 420, 0, new THREE.Color(1, 0.95, 0.85)));
    add(new LensflareElement(halo, 700, 0, new THREE.Color(1, 0.9, 0.75)));
    add(new LensflareElement(ghost, 50, 0.45, new THREE.Color(0.6, 0.8, 1)));
    add(new LensflareElement(ghost, 90, 0.62, new THREE.Color(1, 0.75, 0.5)));
    add(new LensflareElement(ghost, 36, 0.8, new THREE.Color(0.7, 1, 0.8)));
    add(new LensflareElement(ghost, 140, 1.0, new THREE.Color(0.55, 0.6, 1)));
    return f;
  }

  /** Shadow quality and whether the cloud layer is drawn (the graphics settings). */
  setQuality(shadows: "off" | "on" | "high", clouds: boolean): void {
    if (shadows !== this.shadows) {
      const size = shadows === "high" ? 2048 : 1024;
      if (this.sun.shadow.mapSize.x !== size) {
        this.sun.shadow.mapSize.set(size, size);
        // a new map at the new size next frame
        this.sun.shadow.map?.dispose();
        this.sun.shadow.map = null;
      }
      this.shadows = shadows;
    }
    this.clouds.visible = clouds;
  }

  /** Writes everything that decides the sun's shadow map into `out`; returns the count. */
  shadowInputs(out: Float64Array): number {
    const { sun } = this;
    const map = sun.shadow.map;
    out[0] = sun.position.x; out[1] = sun.position.y; out[2] = sun.position.z;
    out[3] = sun.target.position.x; out[4] = sun.target.position.y; out[5] = sun.target.position.z;
    out[6] = sun.shadow.mapSize.x;
    out[7] = sun.castShadow ? 1 : 0;
    out[8] = sun.shadow.autoUpdate ? 1 : 0;
    out[9] = map ? map.texture.id : 0;
    return 10;
  }

  /** Keeps the sky and its lights centred on the camera (and the sun's shadow on the car). */
  follow(camera: THREE.Vector3, focus: THREE.Vector3, time = 0): void {
    this.clouds.material.uniforms.uTime.value = time;
    this.group.position.copy(camera);
    snapShadowFocus(focus, this.sunDir, 96, this.sun.shadow.mapSize.x, this.shadowFocus);
    this.sun.target.position.copy(this.shadowFocus);
    this.sun.position.copy(this.sunDir).multiplyScalar(120).add(this.shadowFocus);
    this.sun.target.updateMatrixWorld();
    this.moon.position.copy(this.moonOffset).add(focus);
    this.moon.target.position.copy(focus);
    this.moon.target.updateMatrixWorld();
  }

  dispose(): void {
    this.disposed = true;
    this.flare?.dispose();
    this.flareTextures.forEach((t) => t.dispose());
    this.environments.forEach((target) => target.dispose());
    this.environments.clear();
    this.pmrem.dispose();
    this.envSky.geometry.dispose();
    this.envSky.material.dispose();
    this.envGround.geometry.dispose();
    this.envGround.material.dispose();
    this.sky.geometry.dispose();
    this.sky.material.dispose();
    this.night.geometry.dispose();
    this.night.material.dispose();
    this.stars.geometry.dispose();
    this.stars.material.dispose();
    this.moonDisc.geometry.dispose();
    this.haze.geometry.dispose();
    this.haze.material.dispose();
    this.clouds.geometry.dispose();
    this.clouds.material.dispose();
    this.cloudNoise.dispose();
    this.moonDisc.material.dispose();
    this.environmentMoon.material.dispose();
  }
}
