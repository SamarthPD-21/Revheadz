// A sustained highway drive against the static export: allocation sampling, resource counts as the world
// streams past, repeated preset changes, pause, camera and size changes, and what is left after leaving.
// Usage: node scripts/cruise-soak.mjs --gpu nvidia --minutes 4 --shots /tmp/soak
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { launch, open, serve, sleep } from "./cruise-bench.mjs";

const { values: args } = parseArgs({
  options: {
    root: { type: "string", default: "out" },
    gpu: { type: "string", default: "intel" },
    minutes: { type: "string", default: "4" },
    preset: { type: "string", default: "ultra" },
    car: { type: "string", default: "bmw_m3_e46" },
    shots: { type: "string" },
    browser: { type: "string", default: process.env.CHROMIUM ?? "chromium" },
  },
});

const counts = "(()=>{const s=window.__cruise,i=s.renderer.info;return {s:Math.round(s.s),geometries:i.memory.geometries,textures:i.memory.textures,programs:i.programs.length,late:s.programWatch.late.length,heapMB:Math.round(performance.memory.usedJSHeapSize/1048576),scale:s.renderScale}})()";

const server = await serve(args.root);
const page = await launch(args);
const shot = async (name) => {
  if (!args.shots) return;
  const { data } = await page.send("Page.captureScreenshot", { format: "jpeg", quality: 90 });
  writeFileSync(join(args.shots, `${name}.jpg`), Buffer.from(data, "base64"));
};
const key = async (code, name, virtual) => {
  for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, code, key: name, windowsVirtualKeyCode: virtual });
};
const press = (label) => page.evaluate(`(()=>{const b=[...document.querySelectorAll("button")].find((b)=>b.textContent.trim()===${JSON.stringify(label)});b?.click();return Boolean(b)})()`);

try {
  if (args.shots) mkdirSync(args.shots, { recursive: true });
  await open(page, `http://127.0.0.1:${server.address().port}/cruise/${args.car}/?debug&bench=highway&preset=${args.preset}`);
  await sleep(10_000);
  console.log("start", JSON.stringify(await page.evaluate(counts)));

  await page.send("HeapProfiler.enable");
  await page.send("HeapProfiler.startSampling", { samplingInterval: 16384, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
  for (let t = 30; t <= Number(args.minutes) * 60; t += 30) {
    await sleep(30_000);
    console.log(`t+${t}s`, JSON.stringify(await page.evaluate(counts)));
  }
  const { profile } = await page.send("HeapProfiler.stopSampling");
  const sites = new Map();
  let total = 0;
  (function walk(node) {
    const { functionName, url, lineNumber, columnNumber } = node.callFrame;
    const site = `${functionName || "(anonymous)"} ${url.split("/").pop()}:${lineNumber + 1}:${columnNumber + 1}`;
    if (node.selfSize) sites.set(site, (sites.get(site) ?? 0) + node.selfSize);
    total += node.selfSize;
    node.children.forEach(walk);
  })(profile.head);
  console.log(`allocated about ${(total / 1048576).toFixed(1)} MB in ${args.minutes} min`);
  for (const [site, size] of [...sites].sort((a, b) => b[1] - a[1]).slice(0, 25)) console.log(`  ${(size / 1024).toFixed(0).padStart(7)} KB  ${site}`);

  await shot("drive");
  for (const code of ["KeyC", "KeyC", "KeyC", "KeyC", "KeyC"]) {
    await key(code, "c", 67);
    await sleep(1500);
    await shot(`camera-${await page.evaluate("window.__cruise.camMode")}`);
  }
  for (const [width, height] of [[900, 1600], [1280, 720], [1920, 1080]]) {
    await page.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    await sleep(2000);
    await shot(`resize-${width}x${height}`);
    console.log("resize", width, height, JSON.stringify(await page.evaluate("(()=>{const g=window.__cruise.graphics();return [g.width,g.height,g.msaaSamples]})()")));
  }

  await key("Escape", "Escape", 27);
  await sleep(3000);
  await shot("paused-orbit");
  console.log("paused", await page.evaluate("window.__cruise.paused"));
  for (let round = 1; round <= 4; round++) {
    for (const label of ["Low", "Medium", "High", "Ultra"]) {
      if (!(await press(label))) console.log("no preset button", label);
      await sleep(1500);
      if (round === 1) await shot(`paused-${label}`);
    }
    console.log(`presets round ${round}`, JSON.stringify(await page.evaluate(counts)));
  }
  for (const season of ["Autumn", "Winter", "Spring", "Summer"]) {
    if (!(await press(season))) console.log("no season button", season);
    await sleep(2500);
    await shot(`season-${season}`);
    console.log(season, JSON.stringify(await page.evaluate(counts)));
  }
  await key("Escape", "Escape", 27);
  await sleep(3000);
  console.log("resumed", JSON.stringify(await page.evaluate(counts)));

  await page.evaluate("window.__held = window.__cruise.renderer; 0");
  const left = await page.evaluate(`(()=>{const a=[...document.querySelectorAll("a[href]")].find((a)=>new URL(a.href).pathname==="/cruise/");a?.click();return Boolean(a)})()`);
  await sleep(1500);
  // a long drive shows its summary before letting go
  await press("Continue leaving");
  await sleep(4000);
  console.log("left", left, JSON.stringify(await page.evaluate("({path:location.pathname,...window.__held.info.memory,programs:window.__held.info.programs.length})")));
  console.log("errors", JSON.stringify(page.errors.slice(0, 10)));
} finally {
  await page.close();
  server.close();
}
