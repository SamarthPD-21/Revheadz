// Drives the built static export in headless Chromium and records the fixed benchmark routes.
// Usage: node scripts/cruise-bench.mjs --gpu nvidia --routes highway,water --presets ultra --runs 3 --seconds 60
// See docs/cruise-graphics.md.
import { spawn } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { parseArgs } from "node:util";

const { values: args } = parseArgs({
  options: {
    root: { type: "string", default: "out" },
    gpu: { type: "string", default: "intel" },
    routes: { type: "string", default: "parked,forest,highway,night,wet,dawn,winter" },
    presets: { type: "string", default: "low,medium,high,ultra" },
    runs: { type: "string", default: "1" },
    seconds: { type: "string", default: "60" },
    warm: { type: "string", default: "8" },
    query: { type: "string", default: "" },
    car: { type: "string", default: "bmw_m3_e46" },
    out: { type: "string" },
    shots: { type: "string" },
    browser: { type: "string", default: process.env.CHROMIUM ?? "chromium" },
    label: { type: "string", default: "" },
  },
  strict: false,
});

const VENDOR = "/usr/share/glvnd/egl_vendor.d";
// Linux with glvnd: these pick which GPU ANGLE draws on. "default" leaves it to the browser.
const GPUS = {
  default: {},
  intel: { __EGL_VENDOR_LIBRARY_FILENAMES: `${VENDOR}/50_mesa.json` },
  nvidia: { __EGL_VENDOR_LIBRARY_FILENAMES: `${VENDOR}/10_nvidia.json`, __NV_PRIME_RENDER_OFFLOAD: "1", __GLX_VENDOR_LIBRARY_NAME: "nvidia" },
};

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp" };

export function serve(root) {
  const base = resolve(root);
  const server = createServer((request, response) => {
    let file = join(base, decodeURIComponent(new URL(request.url, "http://x").pathname));
    if (file !== base && !file.startsWith(base + sep)) return response.writeHead(403).end();
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
    if (!existsSync(file)) return response.writeHead(404).end();
    response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
    createReadStream(file).pipe(response);
  });
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done(server)));
}

export async function launch({ gpu, browser }) {
  if (!GPUS[gpu]) throw new Error(`--gpu is one of ${Object.keys(GPUS).join(", ")}`);
  const profile = mkdtempSync(join(tmpdir(), "cruise-bench-"));
  const child = spawn(browser, [
    "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--enable-gpu", "--ignore-gpu-blocklist",
    "--enable-webgl-developer-extensions", "--use-angle=gl-egl", "--autoplay-policy=no-user-gesture-required", "--mute-audio",
    "--window-size=1920,1080", "about:blank",
  ], { env: { ...process.env, ...GPUS[gpu] }, stdio: ["ignore", "ignore", "pipe"] });
  const port = await new Promise((done, fail) => {
    let log = "";
    const timer = setTimeout(() => fail(new Error(`browser did not start:\n${log}`)), 20_000);
    const read = (chunk) => {
      log += chunk;
      const found = log.match(/ws:\/\/127\.0\.0\.1:(\d+)/);
      if (!found) return;
      clearTimeout(timer);
      // keep draining so the browser never blocks on a full pipe, but keep none of it
      child.stderr.off("data", read).resume();
      done(found[1]);
    };
    child.stderr.on("data", read);
    child.on("error", fail);
  });
  const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const socket = new WebSocket(pages.find((p) => p.type === "page").webSocketDebuggerUrl);
  await new Promise((done) => (socket.onopen = done));
  let id = 0;
  const waiting = new Map();
  const errors = [];
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === "Runtime.exceptionThrown") errors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
    if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") errors.push(message.params.args.map((a) => a.value ?? a.description).join(" "));
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
  };
  const send = (method, params = {}) => new Promise((done, fail) => {
    waiting.set(++id, (m) => (m.error ? fail(new Error(`${method}: ${m.error.message}`)) : done(m.result)));
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
  const close = async () => {
    socket.close();
    const gone = new Promise((done) => child.on("exit", done));
    child.kill();
    await gone;
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  };
  return { send, evaluate, errors, close };
}

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

export async function open(page, url, timeoutMs = 90_000) {
  await page.send("Page.navigate", { url });
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    await sleep(250);
    if (await page.evaluate("Boolean(window.__cruise && window.__cruise.timings.intervalCount > 30)").catch(() => false)) return;
  }
  throw new Error(`the drive never started: ${url}\n${page.errors.join("\n")}`);
}

// Runs in the page, and reads only what every revision exposes, so two builds are measured alike.
function capture(frames) {
  return new Promise((done) => {
    const scene = window.__cruise;
    const interval = new Float32Array(frames), gpu = new Float32Array(frames), scale = new Float32Array(frames);
    let n = 0, timed = 0, last = 0;
    const started = scene.s;
    window.__bench.reset();
    let seen = scene.gpuTimer?.count ?? 0;
    const step = (now) => {
      if (last) {
        interval[n] = now - last;
        scale[n++] = scene.renderScale;
        const count = scene.gpuTimer?.count ?? 0;
        if (count !== seen) { seen = count; gpu[timed++] = scene.gpuTimer.latest; }
      }
      last = now;
      if (n < frames) return requestAnimationFrame(step);
      const at = (list, size, p) => (size ? list.slice(0, size).sort()[Math.min(size - 1, Math.floor(p * size))] : null);
      let long = 0;
      for (let i = 0; i < n; i++) if (interval[i] > 33.3) long++;
      let near = 0, distant = 0;
      for (const mesh of Object.values(scene.world.plants)) near += mesh.count;
      scene.scene.traverse((o) => { if (o.isInstancedMesh && o.visible && o.name.endsWith(" distant")) distant += o.count; });
      const report = window.__bench.report();
      const graphics = report.graphics ?? scene.graphics?.() ?? {};
      const scales = {};
      for (let i = 0; i < n; i++) scales[scale[i].toFixed(2)] = (scales[scale[i].toFixed(2)] ?? 0) + 1 / n;
      done({
        frames: n, p50: at(interval, n, 0.5), p95: at(interval, n, 0.95), p99: at(interval, n, 0.99), longShare: long / n,
        gpuSamples: timed, gpuP50: at(gpu, timed, 0.5), gpuP95: at(gpu, timed, 0.95),
        scale: at(scale, n, 0.5), scales, driven: Math.round(scene.s - started),
        width: graphics.width, height: graphics.height, msaa: graphics.msaaSamples ?? null, shadowMap: graphics.shadowMap,
        pixels: graphics.width * graphics.height, plants: near + distant, plantsNear: near, plantsDistant: distant,
        calls: report.calls, triangles: report.triangles, programs: report.programs, textures: report.textures, geometries: report.geometries,
        latePrograms: report.latePrograms?.length ?? null, lateProgramNames: report.latePrograms?.map((p) => p.name) ?? null,
        gpuByCapture: report.gpuByCapture ?? null,
      });
    };
    requestAnimationFrame(step);
  });
}

async function main() {
  const server = await serve(args.root);
  const page = await launch(args);
  const results = [];
  try {
    const version = (await page.send("Browser.getVersion")).product;
    const renderer = await page.evaluate(`(()=>{const g=document.createElement("canvas").getContext("webgl2");return g.getParameter(g.getExtension("WEBGL_debug_renderer_info").UNMASKED_RENDERER_WEBGL)})()`);
    console.log(`${version} | ${renderer}`);
    if (args.shots) mkdirSync(args.shots, { recursive: true });
    for (const preset of args.presets.split(",")) for (const route of args.routes.split(",")) for (let run = 1; run <= Number(args.runs); run++) {
      const url = `http://127.0.0.1:${server.address().port}/cruise/${args.car}/?debug&bench=${route}&preset=${preset}${args.query ? `&${args.query}` : ""}`;
      page.errors.length = 0;
      let entry;
      try {
        await open(page, url);
        await sleep(Number(args.warm) * 1000);
        if (args.shots) {
          const { data } = await page.send("Page.captureScreenshot", { format: "jpeg", quality: 90 });
          writeFileSync(join(args.shots, `${args.label}${route}-${preset}.jpg`), Buffer.from(data, "base64"));
        }
        const measured = Number(args.seconds) > 0 ? await page.evaluate(`(${capture})(${Math.round(Number(args.seconds) * 60)})`) : {};
        entry = { label: args.label, gpu: args.gpu, route, preset, run, query: args.query, ...measured, errors: page.errors.slice(0, 5) };
      } catch (error) {
        entry = { label: args.label, gpu: args.gpu, route, preset, run, failed: String(error.message ?? error).slice(0, 600), errors: [] };
      }
      results.push(entry);
      const f = (v) => (v == null ? "-" : v.toFixed(1));
      console.log(entry.failed ? `${preset} ${route} #${run} FAILED ${entry.failed}` : `${preset} ${route} #${run} frame ${f(entry.p50)}/${f(entry.p95)}/${f(entry.p99)} gpu ${f(entry.gpuP50)}/${f(entry.gpuP95)} long ${f((entry.longShare ?? 0) * 100)}% ${entry.width}x${entry.height} calls ${entry.calls} plants ${entry.plants} late ${entry.latePrograms}${entry.errors.length ? ` ERRORS ${entry.errors[0].slice(0, 200)}` : ""}`);
      if (args.out) writeFileSync(args.out, JSON.stringify({ version, renderer, viewport: "1920x1080", dpr: 1, results }, null, 1));
    }
  } finally {
    await page.close();
    server.close();
  }
}

if (import.meta.main) await main();
