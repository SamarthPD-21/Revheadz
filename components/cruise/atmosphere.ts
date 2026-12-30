import { REFLECTION_LAYER } from "./planarReflection";
import { moonlightAmbient, moonPhase } from "../../lib/cruise/headlights";
import * as THREE from "three";
import { SEASONS, type Season } from "../../lib/cruise/seasons";
import { Lensflare, LensflareElement } from "three/examples/jsm/objects/Lensflare.js";
import { Sky } from "three/examples/jsm/objects/Sky.js";
import { mulberry32, smoothstep } from "../../lib/cruise/noise";
import { SHADOW_VOLUMES, ShadowFitter, shadowBiasForTexel, shadowNormalBiasForTexel } from "../../lib/cruise/shadows";
import { EnvWatch } from "./envWatch";
import { capturePolicy, RefreshGate, skyLevel } from "../../lib/cruise/environmentPolicy";
import { EnvironmentCache, EnvironmentFilter } from "./environmentFilter";
import { BLOOM_SIGNAL } from "./emissiveBloom";
import { sunBloomWeight } from "../../lib/cruise/bloom";
import { displayExposure, createGrade, resolveGrade, type Rgb } from "../../lib/cruise/colorGrade";
import { sunShaftStrength } from "../../lib/cruise/scattering";
import { installAltitudeFog } from "./altitudeFog";
import { reducedFogDensity } from "../../lib/cruise/heightFog";
import type { Flare } from "./flareOverlay";
import type { CloudQuality } from "../../lib/cruise/graphicsQuality";
import { NOON_SUN_INTENSITY } from "../../lib/cruise/foliage";

const WINTER_SUN = new THREE.Color(0xc4d8ed);
const WINTER_GROUND = new THREE.Color(0x9caebd);
const WINTER_HAZE = new THREE.Color(0xb0c5d4);
const AUTUMN_HAZE = new THREE.Color(0xc0a080);

import { cloudCover, weatherAt, type CloudCover, type Forecast, type Weather } from "../../lib/cruise/forecast";
import { CloudLayer, type CloudLight, type CloudMode } from "./clouds";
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
const CLOUD_MOON = new THREE.Color(0.09, 0.12, 0.19);
installAltitudeFog();

export function sunElevation(hour: number, season: Season): number {
  const dayFrac = (hour - 6) / 13.5;
  const nightFrac = (((hour - 19.5) % 24) + 24) % 24 / 10.5;
  return dayFrac >= 0 && dayFrac <= 1
    ? (season === "winter" ? 28 : season === "autumn" ? 43 : 55) * Math.sin(dayFrac * Math.PI)
    : -20 * Math.sin(nightFrac * Math.PI);
}

export function environmentKey(elevation: number, weather: Weather, cloud: number, season: Season,
  hour = 12, rain = 0, phase = 0, mode: CloudMode = "layered"): number {
  const azimuth = Math.round((100 + ((hour - 6) / 13.5) * 160) / 6);
  const sky = (Math.round(elevation / 4) + 8) * 64 + azimuth;
  const state = ((weather === "changing" ? 4 : WEATHER[weather]) * 21 + Math.round(cloud * 20)) * 11 + Math.round(rain * 10);
  const tier = mode === "off" ? 0 : capturePolicy[mode].id;
  return (((phase * 5 + tier) * 4 + SEASONS.indexOf(season)) * 1200 + state) * 2048 + sky;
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

function sunColor(out: THREE.Color, elevation: number, season: Season): void {
  out.setRGB(1, 0.6 + 0.34 * smoothstep(2, 25, elevation), 0.38 + 0.48 * smoothstep(2, 30, elevation), THREE.SRGBColorSpace);
  if (season === "winter") out.lerp(WINTER_SUN, 0.35);
}

/** Colour of the light the sky sheds on the land, with `lunar` the moon's share of it. */
function skyColor(out: THREE.Color, elevation: number, lunar: number): void {
  const golden = smoothstep(-3, 2, elevation) * (1 - smoothstep(6, 20, elevation));
  out.copy(SKY_NIGHT).lerp(SKY_DAY, smoothstep(-4, 8, elevation)).lerp(SKY_GOLD, golden * 0.4).lerp(SKY_MOONLIT, lunar * 3);
}

function gradeAir(air: THREE.Color, grade: ReturnType<typeof createGrade>): void {
  const grey = 0.2126 * air.r + 0.7152 * air.g + 0.0722 * air.b;
  air.r = grey + (air.r - grey) * grade.saturation;
  air.g = grey + (air.g - grey) * grade.saturation;
  air.b = grey + (air.b - grey) * grade.saturation;
  tintColor(air, grade.sky);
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
  /** How dark the cloud deck is, 0-1. */
  darkness: number;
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
  private readonly clouds: CloudLayer;
  private readonly cover: CloudCover = { coverage: 0, density: 0, darkness: 0 };
  private readonly cloudLight: CloudLight = { direction: new THREE.Vector3(0, 1, 0), sun: new THREE.Color(), ambient: new THREE.Color(), horizon: new THREE.Color(), lining: 0 };
  /** A band of haze along the horizon, the fog's colour, so distant land melts into the sky. */
  private readonly haze: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;
  private readonly pmrem: EnvironmentFilter;
  private readonly envSky = new Sky();
  private readonly envDirection = new THREE.Vector3();
  private readonly envMoonDirection = new THREE.Vector3();
  private readonly envFog = new THREE.Color();
  private readonly envCover: CloudCover = { coverage: 0, density: 0, darkness: 0 };
  private readonly envCloudLight: CloudLight = { direction: new THREE.Vector3(0, 1, 0), sun: new THREE.Color(), ambient: new THREE.Color(), horizon: new THREE.Color(), lining: 0 };
  private readonly envSunColor = new THREE.Color();
  private readonly envSkyColor = new THREE.Color();
  private readonly envAir = new THREE.Color();
  private readonly envGrade = createGrade();
  private preparedKey = NaN;
  private readonly gate = new RefreshGate();
  private tier: CloudQuality = "layered";
  private hour = 12;
  private season: Season = "summer";
  private weather: Weather = "clear";
  private rain = 0;
  private cloudy = 0;
  private predictedUntil = 0;
  private readonly envScene = new THREE.Scene();
  /** The land under the reflected sky, so water and paint reflect ground below the horizon, not more sky. */
  private readonly envGround = new THREE.Mesh(
    new THREE.SphereGeometry(400, 32, 8, 0, Math.PI * 2, Math.PI / 2 + 0.01, Math.PI / 2),
    new THREE.MeshBasicMaterial({ side: THREE.BackSide }),
  );
  private readonly environments = new EnvironmentCache();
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
  private readonly envGradeInput = { ...this.gradeInput };
  /** The fog as seen: graded, where `light.fog` (which the reflections are filtered with) is not. */
  private readonly air = new THREE.Color();
  /** The sun's shadows: none, ordinary, or a finer map. */
  shadows: "off" | "on" | "high" = "on";
  readonly light: Light = { elevation: 30, night: 0, fog: DAY_FOG.clone(), wet: 0, darkness: 0 };
  private readonly sunDir = new THREE.Vector3();
  /** The low sun as it lights the air: where it is, its colour and how strongly shafts show. */
  readonly shafts = { direction: this.sunDir, color: this.sun.color, strength: 0 };
  private readonly moonOffset = new THREE.Vector3();
  private readonly shadowFocus = new THREE.Vector3();
  private readonly shadowFitter = new ShadowFitter();
  readonly shadowFit = this.shadowFitter.fit;

  constructor(private readonly renderer: THREE.WebGLRenderer, seed = 42) {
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
    // after the night dome, stars and moon, before the clouds
    this.haze.renderOrder = -0.5;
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
    this.stars.renderOrder = -0.75;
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
    this.moonDisc.renderOrder = -0.75;
    this.group.add(this.moonDisc);
    this.environmentMoon = new THREE.Mesh(this.moonDisc.geometry, this.moonDisc.material.clone());
    this.environmentMoon.name = "moon reflection";
    this.environmentMoon.scale.setScalar(0.25);

    this.clouds = new CloudLayer(renderer);
    this.group.add(this.clouds.group);
    for (const part of [this.sky, this.night, this.haze, this.stars, this.moonDisc]) part.layers.enable(REFLECTION_LAYER);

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
    this.pmrem.size = capturePolicy[this.tier].size;
    this.envSky.scale.setScalar(1000);
    this.envScene.add(this.envSky);
    this.envScene.add(this.envGround);
    this.envScene.add(this.environmentMoon);
  }

  private exposureBase = 1;
  private fogDensity = 0;

  /** Hands the raymarched mist its part of the distance fog: `overlap` is the optical depth it covers. */
  shareFog(scene: THREE.Scene, overlap: number): void {
    if (scene.fog instanceof THREE.FogExp2) scene.fog.density = reducedFogDensity(this.fogDensity, overlap);
  }
  private glare = 0;

  /** Street-lamp light in the eyes (0..1): trims exposure a little, so leaving a lit stretch opens it back up. */
  setGlare(glare: number): void {
    this.glare = glare;
    this.renderer.toneMappingExposure = displayExposure(this.exposureBase, glare, this.renderer.toneMapping === THREE.ACESFilmicToneMapping);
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
    sunColor(this.sun.color, elevation, season);
    this.sun.intensity = NOON_SUN_INTENSITY * day * (1 - cloudy * 0.7);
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

    this.hemi.groundColor.setRGB(0.22 * day + 0.03, 0.18 * day + 0.03, 0.12 * day + 0.04, THREE.SRGBColorSpace);
    // the sky stays bright a while after sunset (and before sunrise) and lights the land from above
    const twilight = smoothstep(-7, 0, elevation) * (1 - smoothstep(0, 8, elevation));
    this.hemi.intensity = (0.22 + 0.5 * day + golden * 0.6 + twilight * 0.5) * (1 + cloudy * 0.6);
    const lunarAmbient = moonlightAmbient(this.moonDisc.material.uniforms.phase.value, night, cloudy);
    this.hemi.intensity += lunarAmbient;
    skyColor(this.hemi.color, elevation, lunarAmbient);

    // fog follows the horizon: blue by day, amber at sunset, near black at night, grey in bad weather
    const fog = fogColor(this.light.fog, this.greyFog, elevation, day, night, cloudy, season);
    if (season === "winter") {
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
      gradeAir(air, grade);
    }
    const cover = cloudCover(current, this.cover);
    this.lightClouds(this.cloudLight, cover, air, elevation, this.sun.color, this.hemi.color, this.sunDir, this.moonOffset);
    this.clouds.setLight(this.cloudLight, cover);
    const density = (current.snow ?? 0) > 0 ? DENSITY.clear + current.haze * (DENSITY.fog - DENSITY.clear) : weather === "changing" ? DENSITY.clear + current.haze * (DENSITY.fog - DENSITY.clear) : DENSITY[weather];
    // the same fog object, changed in place (a new one would make every material re-check its shader)
    if (scene.fog instanceof THREE.FogExp2) {
      scene.fog.color.copy(air);
      scene.fog.density = density;
    } else scene.fog = new THREE.FogExp2(air, density);
    this.fogDensity = density;

    const hu = this.haze.material.uniforms;
    (hu.uColor.value as THREE.Color).copy(air);
    (hu.uSunColor.value as THREE.Color).copy(this.sun.color).multiplyScalar(day * (1 - cloudy * 0.8)).lerp(air, 0.35);
    hu.uSunDir.value.copy(this.sunDir);
    hu.uThick.value = Math.min(1, 0.25 + cloudy * 0.9 + golden * 0.3);

    this.night.material.uniforms.opacity.value = night * 0.97;
    (this.night.material.uniforms.horizon.value as THREE.Color).copy(air).lerp(HORIZON, 0.5);
    this.stars.material.opacity = night * (1 - cloudy);
    this.moonDisc.material.uniforms.opacity.value = night * (1 - cloudy * 0.8);
    this.moonDisc.position.copy(this.moonOffset).normalize().multiplyScalar(3900);
    this.moonDisc.lookAt(0, 0, 0);
    if (!this.pmrem.capturing) {
      this.environmentMoon.material.uniforms.opacity.value = this.moonDisc.material.uniforms.opacity.value;
      this.environmentMoon.position.copy(this.moonOffset).normalize().multiplyScalar(975);
      this.environmentMoon.lookAt(0, 0, 0);
    }
    // the eye adjusts: as the light on the ground falls (low sun, twilight, cloud) the exposure opens
    // up to keep the road readable, until it's properly night, which is left dark
    const lit = this.sun.intensity * Math.max(0, this.sunDir.y) + this.hemi.intensity;
    const adapted = Math.min(1.35, 0.62 * Math.sqrt(3.5 / Math.max(lit, 0.1)));
    this.exposureBase = THREE.MathUtils.lerp(Math.max(0.62, adapted), 0.97, night) * (this.grading ? grade.exposure : 1);
    this.setGlare(this.glare);
    this.light.elevation = elevation;
    this.light.night = night;
    this.light.wet = current.wet;
    this.light.darkness = this.cover.darkness;
    scene.environmentIntensity = skyLevel(elevation, this.cover.darkness);

    this.hour = hour;
    this.weather = weather;
    this.cloudy = cloudy;
    this.rain = current.rain;
    this.season = season;
    if (!Number.isFinite(this.envKey)) {
      this.prepareSky(hour, elevation, cloudy, season, current.rain);
      this.generate(scene, this.keyAt(0), performance.now());
    }
  }

  private generate(scene: THREE.Scene, key: number, now: number): void {
    const at = performance.now();
    this.publish(scene, key, this.pmrem.generate(this.envScene), now);
    this.envWatch?.miss(key, performance.now() - at);
  }

  private publish(scene: THREE.Scene, key: number, target: THREE.WebGLRenderTarget, now: number): void {
    scene.environment = target.texture;
    this.environments.publish(key, target);
    this.envKey = key;
    this.gate.last = now;
    this.cancelPrewarm();
  }

  private keyAt(time: number): number {
    return environmentKey(this.light.elevation, this.weather, this.cloudy, this.season, this.hour,
      this.rain, this.phase(time), this.clouds.mode);
  }

  phase(time: number): number {
    return this.clouds.mode === "off" ? 0 : Math.floor(time / 24);
  }

  get cloudMode(): CloudMode { return this.clouds.mode; }

  /** True reserves this frame for current conditions. */
  refresh(scene: THREE.Scene, now: number, time: number, headroom = true): boolean {
    const key = this.keyAt(time);
    const interval = capturePolicy[this.tier].interval;
    const due = this.gate.due(key, now, interval);
    if (key === this.envKey) {
      if (Number.isFinite(this.preparedKey)) {
        if (now > this.predictedUntil) this.cancelPrewarm();
        else if (headroom) this.stepPrewarm();
      }
      return now - this.gate.last < interval || Number.isFinite(this.preparedKey);
    }
    if (this.preparedKey !== key) this.cancelPrewarm();
    // Prefer spare frames for half a second, then allow one current-sky slice per frame.
    if (!due || (!headroom && now - this.gate.last < interval + 500)) return true;
    const next = this.environments.remove(key) ?? this.pmrem.take();
    if (next) {
      this.publish(scene, key, next, now);
      this.envWatch?.hit(key);
    } else if (this.preparedKey === key) {
      this.stepPrewarm();
    } else if (!this.beginPrewarm(key, this.hour, this.light.elevation, this.cloudy, this.season, this.rain)) {
      this.generate(scene, key, now);
    }
    return true;
  }

  /** Lights the clouds, and draws the air along the horizon towards their colour as they close over. */
  private lightClouds(light: CloudLight, cover: CloudCover, air: THREE.Color, elevation: number,
    sun: THREE.Color, sky: THREE.Color, sunDirection: THREE.Vector3, moonDirection: THREE.Vector3): void {
    const day = smoothstep(-4, 8, elevation);
    const night = 1 - smoothstep(-9, -1, elevation);
    const golden = smoothstep(-3, 2, elevation) * (1 - smoothstep(6, 20, elevation));
    const byMoon = elevation < -6;
    if (byMoon) {
      const lit = 0.3 + 0.35 * (1 + Math.cos(this.moonDisc.material.uniforms.phase.value));
      light.direction.copy(moonDirection).normalize();
      light.sun.copy(CLOUD_MOON).multiplyScalar(lit * (1 - smoothstep(-9, -6, elevation)));
    } else {
      light.direction.copy(sunDirection);
      light.sun.copy(sun).multiplyScalar((0.25 + 0.9 * day) * smoothstep(-6, -1, elevation));
    }
    light.ambient.copy(sky).multiplyScalar(0.25 + 0.5 * day).lerp(CLOUD_NIGHT, night * 0.85);
    light.lining = byMoon ? 0.5 : 0.35 + golden * 1.2;
    light.horizon.copy(light.ambient).lerp(light.sun, 0.3 * (1 - cover.darkness)).multiplyScalar(1 - cover.darkness * 0.4);
    air.lerp(light.horizon, 0.3 * smoothstep(0.5, 1, cover.coverage));
    light.horizon.lerp(air, 0.65);
  }

  /** Lights the captured clouds for their own hour, leaving the live sky alone. */
  private prepareCloudLight(elevation: number, cloudy: number, season: Season, rain: number): void {
    const cover = cloudCover({ cloud: cloudy, rain }, this.envCover);
    const night = 1 - smoothstep(-9, -1, elevation);
    const sun = this.envSunColor;
    const sky = this.envSkyColor;
    sunColor(sun, elevation, season);
    skyColor(sky, elevation, moonlightAmbient(this.moonDisc.material.uniforms.phase.value, night, cloudy));
    const air = this.envAir.copy(this.envFog);
    if (this.grading) {
      const input = Object.assign(this.envGradeInput, this.gradeInput);
      input.elevation = elevation;
      input.cloud = cloudy;
      input.rain = rain;
      const grade = resolveGrade(this.envGrade, input);
      tintColor(sun, grade.sun);
      tintColor(sky, grade.sky);
      gradeAir(air, grade);
    }
    this.lightClouds(this.envCloudLight, cover, air, elevation, sun, sky, this.envDirection, this.envMoonDirection);
    this.clouds.freezeCapture(this.envScene, this.envCloudLight.direction, cover, this.envCloudLight);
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

  private prepareSky(hour: number, elevation: number, cloudy: number, season: Season, rain: number): void {
    const day = smoothstep(-4, 8, elevation);
    const night = 1 - smoothstep(-9, -1, elevation);
    solarDirection(this.envDirection, hour, elevation);
    setSky(this.envSky, this.envDirection, elevation, cloudy);
    this.setEnvironmentGround(day, night, fogColor(this.envFog, this.greyFog, elevation, day, night, cloudy, season));
    const moon = this.environmentMoon;
    moon.material.uniforms.phase.value = this.moonDisc.material.uniforms.phase.value;
    moon.material.uniforms.opacity.value = night * (1 - cloudy * 0.8);
    this.envMoonDirection.copy(this.envDirection).multiplyScalar(-60).setY(Math.abs(this.envDirection.y) * 60 + 20).normalize();
    moon.position.copy(this.envMoonDirection).multiplyScalar(975);
    moon.lookAt(0, 0, 0);
    this.prepareCloudLight(elevation, cloudy, season, rain);
  }

  beginPrewarm(key: number, hour: number, elevation: number, cloudy: number, season: Season, rain = 0, until = 0): boolean {
    this.prepareSky(hour, elevation, cloudy, season, rain);
    const started = this.pmrem.begin(this.envScene, this.environments.recycle(this.pmrem.size));
    this.preparedKey = started ? key : NaN;
    this.predictedUntil = until;
    return started;
  }

  stepPrewarm(): void {
    this.pmrem.step();
  }

  cancelPrewarm(): void {
    this.preparedKey = NaN;
    this.pmrem.cancel();
  }

  /** Prepare the requested sky before the first draw, without changing the live hour. */
  async warmEnvironments(hour: number, weather: Weather, scene: THREE.Scene): Promise<void> {
    if (!this.disposed && !Number.isFinite(this.envKey)) this.set(hour, weather, scene);
  }

  /** The flare draws its own shaders, so render it once while loading. */
  warmFlare(scene: THREE.Scene, camera: THREE.Camera): void {
    this.renderClouds(camera);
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

  /** Draws what the sky needs ahead of the frame: the raymarched clouds, on the tiers that have them. */
  renderClouds(camera: THREE.Camera): void {
    this.clouds.render(camera as THREE.PerspectiveCamera);
  }

  /** Shadow quality and how the cloud layer is drawn, if at all (the graphics settings). */
  setQuality(shadows: "off" | "on" | "high", clouds: boolean, tier: CloudQuality = "layered"): void {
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
    // for materials without the receiver filter
    this.sun.shadow.radius = shadows === "high" ? 1.5 : shadows === "on" ? 1.0 : 0;
    const mode: CloudMode = clouds ? tier : "off";
    if (this.tier !== tier || this.clouds.mode !== mode) {
      this.cancelPrewarm();
      this.tier = tier;
      this.pmrem.size = capturePolicy[tier].size;
    }
    this.clouds.setMode(mode);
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
    // fitted volume
    const cam = sun.shadow.camera;
    out[10] = cam.left; out[11] = cam.right; out[12] = cam.top; out[13] = cam.bottom;
    out[14] = cam.near; out[15] = cam.far;
    out[16] = this.shadowFit.texel;
    out[17] = SHADOW_VOLUMES[this.shadows].casterDistance;
    return 18;
  }

  /** Keeps the sky and its lights centred on the camera (and the sun's shadow on the car). */
  follow(camera: THREE.Vector3, focus: THREE.Vector3, time = 0, forwardX = 0, forwardZ = 1): void {
    this.clouds.follow(camera, time);
    this.group.position.copy(camera);
    if (this.shadows === "off") {
      this.sun.target.position.copy(focus);
      this.sun.position.copy(this.sunDir).multiplyScalar(SHADOW_VOLUMES.off.back).add(focus);
    } else {
      const fit = this.shadowFitter.update(focus, forwardX, forwardZ, this.sunDir, this.shadows);
      this.shadowFocus.set(fit.centerX, fit.centerY, fit.centerZ);
      this.sun.target.position.copy(this.shadowFocus);
      // far enough back along the sun to take in casters that are off screen
      this.sun.position.copy(this.sunDir).multiplyScalar(fit.back).add(this.shadowFocus);
      const cam = this.sun.shadow.camera;
      if (cam.right !== fit.halfSpan || cam.far !== fit.far) {
        cam.left = cam.bottom = -fit.halfSpan;
        cam.right = cam.top = fit.halfSpan;
        cam.near = fit.near;
        cam.far = fit.far;
        cam.updateProjectionMatrix();
        this.sun.shadow.bias = shadowBiasForTexel(fit.texel, fit.far - fit.near);
        this.sun.shadow.normalBias = shadowNormalBiasForTexel(fit.texel);
      }
    }
    this.sun.target.updateMatrixWorld();
    this.moon.position.copy(this.moonOffset).add(focus);
    this.moon.target.position.copy(focus);
    this.moon.target.updateMatrixWorld();
  }

  dispose(): void {
    this.disposed = true;
    this.flare?.dispose();
    this.flareTextures.forEach((t) => t.dispose());
    this.environments.dispose();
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
    this.clouds.dispose();
    this.moonDisc.material.dispose();
    this.environmentMoon.material.dispose();
  }
}
