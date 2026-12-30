# Cruise graphics: presets, measurements and how to repeat them

## Quality tables

What "automatic" means on each preset (`lib/cruise/graphicsQuality.ts`):

| Preset | Clouds | Surface detail | Planar reflections | Volumetrics | Colour grade | Glow |
| --- | --- | --- | --- | --- | --- | --- |
| Low | dome | basic | off | off | lighting | off |
| Medium | layered | standard | off | off | lighting | compact |
| High | quarter | high | off | quarter | fused | standard |
| Ultra | half | high | half | quarter, enhanced | fused | enhanced |

What each preset sets (`components/cruise/settings.ts`):

| Preset | Resolution | Distance | Planting | Shadows | Glow | Motion blur |
| --- | --- | --- | --- | --- | --- | --- |
| Low | 75% fixed | near | low | off | off | no |
| Medium | auto | medium | high | 1024 | on | no |
| High | auto | far | high | 1024 | on | yes |
| Ultra | 100% fixed | extreme | high | 2048 | on | yes |

Scene multisampling is 4x on every preset (`SCENE_MSAA = 4`). The automatic governor never
touches multisampling; a device that cannot multisample the HDR target draws to the antialiased
canvas instead.

## Budgets and automatic feature policies

`lib/cruise/graphicsQuality.ts` holds the typed policies:

- Frame ceiling: 16.67 ms; GPU budget: 14.5 ms (`GPU_BUDGET_MS`).
- `EFFECT_POLICIES` records, per optional effect, whether its policy is active, whether the
  automatic governor may lower it, its measured-cost estimate and its floor value. Effects whose
  automatic management is unfinished stay inactive (`active` or `adaptive` false).
- `FeatureGovernor` lowers an active adaptive effect only after sustained GPU time at or above the
  budget, and restores it only after sustained time below the budget with measured headroom for the
  effect's estimated cost (`hasHeadroom`). With no GPU timer it changes nothing.
- `ADAPTIVE_JOBS` is the set of effects the governor may lower right now: planar reflections.
  In the driving scene, GPU pressure switches the water and wet-road mirror off, and it is redrawn at
  once on recovery. An older picture is never reused under load: the moving car's reflection would trail it.
  Clouds, surface detail, volumetrics, colour grade and glow stay fixed until their jobs finish.

Diagnostics live in `lib/cruise/graphicsDiagnostics.ts`: fixed-size counters for resident and
submitted geometry, planting, rejected batches, shadow casters, uploaded bytes, pool misses,
streaming time and optional pass costs. They are recorded only on the existing debug/profiling path
(`?debug` or development), allocate nothing per frame, and are reported by `window.__bench.report()`
and `graphics()`.

## Controls

In the pause menu (Esc or O): preset, resolution, frame rate, distance, planting, shadows, glow, clouds,
surface detail, planar reflections, volumetrics, colour grade, camera shake and field of view. Picking a
preset returns the four effect choices to automatic. Settings are saved in `localStorage` under
`revheadz:cruise`; missing or unknown values take their defaults.

## Motion blur

Saved as `motionBlur` (`auto` or `off`), separate from camera shake. A saved record with no value
takes `off` if it had shake off, otherwise `auto`. Low and Medium never blur.

| | High | Ultra |
| --- | --- | --- |
| Velocity buffer | half resolution | full resolution |
| Tiles | 16×16 px | 16×16 px |
| Samples | 5 | 9 |
| Longest streak | 10 px | 18 px |

The still world's movement comes from the resolved scene depth and the camera; the car's opaque
parts and wheels are drawn once more from their own previous transforms. Traffic-free scenery that
moves on its own (swaying plants, spray, rain) takes the camera's movement only. Streaks are scaled
to a 1/120 s shutter. Movement under half a pixel is left sharp. A wheel's smear is limited, so a
fast wheel neither wraps nor runs backwards.

There is no streak on the first frame after a pause, a reset, a change of car, model or camera, a
resize, a frame longer than 0.1 s, or a camera jump. `?off=motionBlur` and `?on=motionBlur` give the
paired benchmark runs.

Cost on paper, not yet measured on a GPU: High at 1920×1080 adds a 960×540 RGBA16F velocity target
and three small tile targets (about 5 MB), Ultra a 1920×1080 one (about 17 MB); both add one depth
resolve (shared with the volumetrics), four fullscreen draws and one extra draw per opaque car mesh.
No frame-time, soak or visual results have been recorded for it yet.

## Fallback behaviour

| Missing on the device | What happens |
| --- | --- |
| Multisampled half-float targets | Drawn straight to the antialiased canvas: no glow, speed blur, reflections or volumetrics |
| Depth resolve | Volumetrics stay off; motion blur is the old radial speed blur above 200 km/h |
| `EXT_disjoint_timer_query_webgl2` | GPU time reports as null; adaptive resolution goes by frame time alone |
| Web Workers | Tiles are built on the main thread |
| GPU time over 16.67 ms (running average) | Planar reflection is held until it falls under 14.5 ms |

## Generated textures and their sources

- Road asphalt, kerbs, surface relief and ground detail: built at run time from seeded noise
  (`components/cruise/surfaceTextures.ts`).
- Road markings, signs and small roadside details: drawn at run time on canvases.
- Cloud shape and weather noise: built at run time from seeded value and cell noise (`components/cruise/clouds.ts`).
- Tree and bush atlases: baked offline by `scripts/bake-cruise-scenery.mjs` with ez-tree
  (MIT, `public/licenses/ez-tree.txt`).
- Grass, dirt and rock: Poly Haven, CC0 (credited on the credits page).

## Benchmark routes

`/cruise/<car>/?debug&bench=<route>` drives a fixed route at a fixed 1/60 s step. All use road seed 4242,
the chase camera and summer unless noted. Nothing is saved while a route runs.

| Route | Hour | Weather | km/h | Starts at |
| --- | --- | --- | --- | --- |
| parked | 12 | clear | 0 | usual start |
| forest | 12 | clear | 100 | usual start |
| highway | 12 | clear | 300 | usual start |
| night | 23 | clear | 140 | usual start |
| wet | 22 | rain | 120 | usual start |
| dawn | 5.5 | clear | 120 | usual start |
| winter | 12 | clear, winter | 100 | usual start |
| fog | 9 | fog | 90 | 2000 m |
| water | 16 | clear | 60 | 3460 m, lake on both sides |
| wetbend | 17 | rain | 80 | 4960 m, before a sharp mountain bend |
| sunset | 19 | clear | 100 | 2000 m, low sun behind |

The first seven are defined as they were. Until now the moving ones never started their engines (the press
was ignored behind the loading screen), so older captures of them measured a parked car. The road always
runs broadly east, so the setting sun is never ahead.

Extra parameters:

- `preset=low|medium|high|ultra` (default ultra)
- `scale=auto|50|75|100|150` holds the resolution for matched comparisons
- `off=bloom,clouds,shadows,shake,surfaceDetail,planarReflections,volumetrics,colorGrade` switches single
  effects off, for paired runs
- `on=bloom,clouds,shadows,shake,surfaceDetail,planarReflections,volumetrics,colorGrade` switches single
  effects back on (or to automatic) for the other half of a paired run

With `?debug`, `window.__bench.reset()` and `window.__bench.report()` give frame p50/p95/p99, long-frame
share, GPU p50/p95 (frames that redrew a reflection also apart from the rest), resolution shares, draw
calls, triangles, programs, textures, shadow size, multisampling, resident and submitted plant counts,
resident and submitted geometry, rejected batches, shadow casters, uploaded bytes, pool misses,
streaming time and optional pass costs. A capture holds 4096 frames. Outside `?debug` and development
none of this is recorded.

## Running the benchmarks

```sh
npx next build
node scripts/cruise-bench.mjs --gpu nvidia --routes highway,water --presets ultra --runs 3 --seconds 60 --out ultra.json
node scripts/cruise-bench.mjs --gpu intel --presets medium --query scale=75 --shots shots/
node scripts/cruise-soak.mjs --gpu nvidia --minutes 4 --shots soak/
```

The scripts need Node 22 or later and Chromium (`--browser` or `CHROMIUM` to name it). `--gpu intel` and
`--gpu nvidia` choose the card on Linux with glvnd; `--gpu default` leaves it to the browser. `--root` points
at another build's `out/`. To compare two builds, `compareRuns` in `lib/cruise/benchCompare.ts` takes the
repeated runs of one route and fails on more than 2% less median throughput, more than 0.3 ms more GPU p95,
more long frames, fewer drawn pixels or fewer plants. Without GPU timing it reports GPU time as unverified.

Compare resolutions before comparing times: with adaptive resolution two builds may draw different sizes.
For fixed-resolution comparisons add `--query scale=100` (or another fixed scale) to both builds, and
compare pairs with the same presets and routes. For allocation profiles run `cruise-soak.mjs` and
compare its heap profile and stable resource counts; `cruise-bench.mjs` keeps a whole 60-second run.

`compareRuns` compares resident planting (`residentPlants` when present, else `plants`), so fewer
submitted plants from successful culling do not fail the density check. Missing GPU timing is reported
as `gpu: "unverified"`, never as passing GPU time.

### Shared baseline

The baseline for following graphics jobs is commit `b7adcfc`, captured with three alternating
60-second runs at matched resolution and planting (`--runs 3 --seconds 60`) on:

| Routes | Presets | Fixed resolution runs | Also record |
| --- | --- | --- | --- |
| parked, forest, highway, night, dawn, wetbend, water, fog, winter | low, medium, high, ultra | same routes with `scale=75` and `scale=100` | allocation profiles (`cruise-soak.mjs`), resource counts over a four-minute soak, late shader programs after warm-up |

Status of that baseline run: **not yet measured on this revision**; the GPU side is unverified until
the commands above are run on both builds. Any missing GPU timer result must be recorded as
unverified, not zero.

## Measurements

Taken on 2026-12-27: Chrome 159.0.8154.58 (headless), 1920x1080 at DPR 1, `performance` power profile, a
4 core host that was not otherwise idle. NVIDIA GeForce RTX 4050 Laptop GPU (driver 620.85.02) and Intel
integrated graphics (Mesa, RPL-P). Each run is 8 s warm-up and 30 s captured, at the adaptive resolution.
"Before" is commit `a2fdcbb`.

### Before and after, `parked`

Median of three alternating runs, with the range of GPU p95 across them. Moving routes cannot be compared,
since the old build leaves them parked.

| | Medium, Intel before | after | Ultra, RTX 4050 before | after |
| --- | --- | --- | --- | --- |
| frame p50 / p95 / p99, ms | 16.7 / 250 / 317 | 16.7 / 250 / 317 | 16.7 / 16.8 / 16.8 | 16.7 / 16.7 / 16.8 |
| frames over 33 ms | 7.4% | 7.3% | 0.0% | 0.0% |
| GPU p50, ms | 27.2 | 27.2 | 7.7 | 7.4 |
| GPU p95, ms | 43.6 (43.4 to 47.8) | 46.7 (43.4 to 47.0) | 9.9 (9.7 to 9.9) | 9.3 (9.1 to 9.3) |
| drawn at | 1152x648 | 1152x648 | 1920x1080 | 1920x1080 |
| plants | 5434 | 5434 | 8602 | 8602 |
| programs / textures | 246 / 45 | 246 / 45 | 251 / 57 | 252 / 58 |
| late shader programs | 0 | 0 | 0 | 0 |

Draw calls and triangles match on Medium (302, 587k). On Ultra they differ between runs with the frame
the report lands on (337 to 407 calls).

### New build, moving routes

One run each.

| preset, card, route | frame p95 ms | over 33 ms | GPU p50 / p95 ms | reflection frames, GPU p95 ms |
| --- | --- | --- | --- | --- |
| Medium, Intel, highway | 250 | 6.8% | 26.8 / 42.3 | none |
| Medium, Intel, night | 283 | 7.3% | 30.1 / 44.9 | none |
| Medium, Intel, water | 250 | 6.1% | 25.8 / 41.3 | none |
| Ultra, RTX 4050, highway | 16.8 | 0.1% | 8.1 / 10.3 | 11.1 |
| Ultra, RTX 4050, night | 16.7 | 0.1% | 7.9 / 10.3 | 11.0 |
| Ultra, RTX 4050, water | 16.7 | 0.2% | 8.2 / 10.9 | 11.9 |

### What this does and does not show

- Ultra on the RTX 4050 held 60 fps on the routes measured, inside the 14.5 ms GPU budget.
- Medium on the Intel graphics did **not** hold 60 fps in this setup, before or after: GPU time is well over
  budget and about 7% of frames are long. The cause of the 250 ms frames has not been investigated, and
  headless Chromium may not match a visible window.
- The Intel GPU p95 medians differ by 3.1 ms, which `compareRuns` reports as a failure. The runs within one
  build differ by as much, so three runs do not settle it either way.
- Not measured: High and Low, the other routes, 60 s captures, fixed-resolution and single-effect pairs,
  allocation timelines, and a visible (not headless) window.

## Reflected clouds and tone mapping

Low captures a 64 px dome every 8 seconds at most. Medium uses 64 px layered clouds
with a 5 second minimum interval. High uses 128 px layered clouds at 3 seconds and
Ultra uses a 128 px directional march at 2 seconds. Each capture freezes the sky,
light and wind. The last complete environment stays visible through capture and
filtering. A 16 MiB cache counts padded half-float atlases and depth attachments.

The world takes only 15–45% of the captured sky, up to 1.8 times that under a dark
daytime cloud deck. A car's clear coat and polished glass take all of it around
sunrise and sunset and reflect a little more head-on, so sunrise colour shows in
the roof and rear window. A soft bounce in the sky's own colour adds to it while
the sun is low, so red paint does not turn brown under an orange dawn. Under a high
sun they take 60%, keeping the paint deep.

A soaked road mirrors 35–55% of the captured sky, more down the road than at your
feet, and never more than that share of the sky overhead: the clear horizon under a
cloud deck would otherwise turn it white. It also skips the overcast fill. By day it
never mirrors less than a near-neutral grey taken from the horizon (fed in at 1.7
times the horizon's brightness at your feet and up to 2.5 times down the road, of which
the road returns only a small part), so it still reads as wet under a dim overcast
capture; night keeps the captured sky alone.

**Neutral remains the default** for new and existing drivers. ACES Filmic is available
on every preset. Both paths use the renderer exposure. The composer adds glow and
blur in linear HDR, applies the selected curve once, then grades before sRGB output.

For matched grey inputs at base exposure 1, the curves give approximately the
following linear outputs before grading, including the ACES exposure factor of 0.94.

| Linear input | Neutral | ACES Filmic |
| --- | --- | --- |
| 0.02 | 0.0025 | 0.0066 |
| 2.0 | 0.960 | 0.880 |

ACES lifts these shadows and leaves more highlight headroom. These curve samples
cannot establish how well saturated paint and brake lights keep their colour.
Matched driving captures are still pending. Compare both operators with the same
car, camera, clock, weather seed and wind phase at dawn, noon, dusk, night and
storm onset. Keep Neutral until ACES also shows better vehicle colour, cloud detail,
brake-light separation and night visibility across those views.
