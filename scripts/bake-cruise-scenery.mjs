import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import ts from 'typescript';
const { chromium } = await import((process.env.PLAYWRIGHT_PATH || '/tmp/world-browser/node_modules/playwright-core') + '/index.mjs');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'components/cruise/world.ts'), 'utf8');
const geometry = source.slice(source.indexOf('function plantGeometry('), source.indexOf('\n}\n', source.indexOf('function plantGeometry(')) + 2);
const noise = fs.readFileSync(path.join(root, 'lib/cruise/noise.ts'), 'utf8');
const random = noise.slice(noise.indexOf('export function mulberry32'), noise.indexOf('/** A whole-number hash'));
const entry = ts.transpileModule(`import * as THREE from '/three.module.js';
import { mergeGeometries } from '/utils.js';
const lin = (c: number) => Math.pow(c, 2.2);
type TreeKind = string;
${random}
${geometry}
window.plantGeometry = plantGeometry; window.THREE = THREE;`, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ES2020 } }).outputText;
const sizes = { pine: [4.5, 7, 0], broad: [7.2, 7, 0], bush: [4, 2, -0.5], rock: [3.6, 2, -0.7] };

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || process.env.HOME + '/.cache/ms-playwright/chromium-1254/chrome-linux64/chrome', headless: true, args: ['--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--disable-dev-shm-usage'] });
  const page = await browser.newPage();
  await page.route('http://bake.local/**', route => {
    const file = new URL(route.request().url()).pathname;
    let body;
    if (file === '/') return route.fulfill({ contentType: 'text/html', body: '<script type="importmap">{"imports":{"three":"/three.module.js"}}</script><script type="module" src="/entry.js"></script>' });
    if (file === '/entry.js') body = entry;
    else body = fs.readFileSync(path.join(root, file === '/utils.js' ? 'node_modules/three/examples/jsm/utils/BufferGeometryUtils.js' : 'node_modules/three/build' + file), 'utf8');
    return route.fulfill({ contentType: 'text/javascript', body });
  });
  await page.goto('http://bake.local/');
  await page.waitForFunction(() => window.plantGeometry);
  const output = path.join(root, 'public/textures/cruise');
  fs.mkdirSync(output, { recursive: true });
  for (const [kind, size] of Object.entries(sizes)) {
    const maps = await page.evaluate(({ kind, size }) => {
      const T = window.THREE, [w, h, bottom] = size;
      const renderer = new T.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true });
      renderer.setSize(128, 128); renderer.setClearColor(0, 0); renderer.outputColorSpace = T.SRGBColorSpace;
      const scene = new T.Scene();
      const mesh = new T.Mesh(window.plantGeometry(kind), new T.MeshBasicMaterial({ vertexColors: true, side: T.DoubleSide }));
      scene.add(mesh);
      const camera = new T.OrthographicCamera(-w / 2, w / 2, h / 2, -h / 2, 0.1, 50);
      const results = [];
      for (const normal of [false, true]) {
        if (normal) { mesh.material.dispose(); mesh.material = new T.MeshNormalMaterial({ side: T.DoubleSide }); renderer.outputColorSpace = T.LinearSRGBColorSpace; }
        const atlas = document.createElement("canvas"); atlas.width = 1024; atlas.height = 128;
        const context = atlas.getContext("2d");
        for (let angle = 0; angle < 8; angle++) {
          const theta = angle * Math.PI / 4;
          camera.position.set(Math.sin(theta) * 15, bottom + h / 2, Math.cos(theta) * 15);
          camera.lookAt(0, bottom + h / 2, 0);
          renderer.render(scene, camera);
          context.drawImage(renderer.domElement, angle * 128, 0);
        }
        results.push(atlas.toDataURL('image/png').split(',')[1]);
      }
      mesh.geometry.dispose(); mesh.material.dispose(); renderer.dispose();
      return results;
    }, { kind, size });
    for (let i = 0; i < maps.length; i++) {
      const dest = path.join(output, `${kind}-${i ? 'normal' : 'atlas'}.webp`);
      execFileSync('ffmpeg', ['-y', '-f', 'image2pipe', '-i', 'pipe:0', '-c:v', 'libwebp', '-lossless', '1', dest], { input: Buffer.from(maps[i], 'base64'), stdio: ['pipe', 'ignore', 'pipe'] });
      console.log(path.relative(root, dest), fs.statSync(dest).size);
    }
  }
  await browser.close();
})().catch(error => { console.error(error); process.exitCode = 1; });
