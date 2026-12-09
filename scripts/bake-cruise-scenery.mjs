import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import ts from 'typescript';
const { chromium } = await import((process.env.PLAYWRIGHT_PATH || '/tmp/world-browser/node_modules/playwright-core') + '/index.mjs');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = path.join(root, 'public/textures/cruise');
const source = fs.readFileSync(path.join(root, 'components/cruise/world.ts'), 'utf8');
const geometry = source.slice(source.indexOf('function plantGeometry('), source.indexOf('\n}\n', source.indexOf('function plantGeometry(')) + 2);
const noise = fs.readFileSync(path.join(root, 'lib/cruise/noise.ts'), 'utf8');
const random = noise.slice(noise.indexOf('export function mulberry32'), noise.indexOf('/** A whole-number hash'));
const entry = ts.transpileModule(`import * as THREE from '/three.module.js';
import { mergeGeometries } from '/utils.js';
import { Tree } from '/ez.js';
const lin = (c: number) => Math.pow(c, 2.2);
type TreeKind = string;
${random}\n${geometry}
window.plantGeometry = plantGeometry; window.THREE = THREE; window.Tree = Tree;`, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ES2020 } }).outputText;
const sizes = { pine: [4.5, 7, 0], broad: [7.2, 7, 0], bush: [4, 2, -0.5], rock: [3.6, 2, -0.7] };
const seasons = ['spring', 'summer', 'autumn', 'winter'];
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || process.env.HOME + '/.cache/ms-playwright/chromium-1254/chrome-linux64/chrome', headless: true, args: ['--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--disable-dev-shm-usage'] });
try {
  const page = await browser.newPage();
  const shaderErrors = [];
  page.on('pageerror', error => shaderErrors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') shaderErrors.push(message.text()); });
  await page.route('http://bake.local/**', route => {
    const file = new URL(route.request().url()).pathname;
    if (file === '/') return route.fulfill({ contentType: 'text/html', body: '<script type="importmap">{"imports":{"three":"/three.module.js"}}</script><script type="module" src="/entry.js"></script>' });
    const files = { '/utils.js': 'node_modules/three/examples/jsm/utils/BufferGeometryUtils.js', '/ez.js': 'node_modules/@dgreenheck/ez-tree/build/ez-tree.es.js' };
    const body = file === '/entry.js' ? entry : fs.readFileSync(path.join(root, files[file] || 'node_modules/three/build' + file), 'utf8');
    return route.fulfill({ contentType: 'text/javascript', body });
  });
  await page.goto('http://bake.local/');
  await page.waitForFunction(() => window.Tree);
  await page.evaluate(async () => {
    const T = window.THREE;
    const tree = new window.Tree(); tree.loadPreset('Oak Small');
    await Promise.all([tree.branchesMesh.material.map, tree.leavesMesh.material.map].map(t => t.image?.decode?.()));
    window.treeScales = {};
    window.makeTree = (kind, variant, low = false) => {
      const tree = new window.Tree();
      tree.loadPreset(kind === 'pine' ? 'Pine Small' : kind === 'bush' ? 'Bush 1' : variant ? 'Ash Small' : 'Oak Small');
      const o = tree.options;
      o.seed = 137 + variant * 811;
      o.branch.levels = kind === 'pine' ? 1 : 2;
      o.branch.children = {0: kind === 'pine' ? 34 : kind === 'bush' ? 3 : 5, 1: kind === 'bush' ? 1 : 3, 2: 0};
      o.branch.sections = {0: low ? 3 : 12, 1: low ? 1 : 6, 2: 1, 3: 1};
      o.branch.segments = {0: low ? 5 : 8, 1: 3, 2: 3, 3: 3};
      if (kind !== 'pine') {
        o.branch.length = {0: kind === 'bush' ? 4 : 14, 1: kind === 'bush' ? 3 : 12, 2: kind === 'bush' ? 2 : 8, 3: 1};
        o.branch.start[1] = 0.3;
        o.leaves.start = 0.05;
        o.leaves.sizeVariance = 0.3;
      }
      o.leaves.count = kind === 'pine' ? (low ? 1 : 12) : (low ? 3 : 36);
      o.leaves.size *= kind === 'pine' ? 3.5 * (low ? 2 : 1) : (low ? 8 : 5);
      o.leaves.billboard = 'single';
      o.leaves.tint = 0xffffff;
      tree.generate();
      const box = new T.Box3().setFromObject(tree), size = box.getSize(new T.Vector3());
      const height = kind === 'bush' ? 1.9 : 6.8;
      const reference = low && kind === 'pine' ? window.treeScales[kind + variant] : {size, box};
      if (!low) window.treeScales[kind + variant] = reference;
      const scale = height / reference.size.y;
      const width = kind === 'pine' ? 4.2 : kind === 'bush' ? 3.8 : 6.9;
      const horizontal = kind === 'pine' ? Math.min(scale, width / Math.max(reference.size.x, reference.size.z)) : width / Math.max(reference.size.x, reference.size.z);
      for (const mesh of [tree.branchesMesh, tree.leavesMesh]) {
        mesh.geometry.scale(horizontal, scale, horizontal);
        mesh.geometry.translate(-reference.box.getCenter(new T.Vector3()).x * horizontal, -reference.box.min.y * scale, -reference.box.getCenter(new T.Vector3()).z * horizontal);
      }
      tree.leavesMesh.material.onBeforeCompile = () => {};
      tree.branchesMesh.material.onBeforeCompile = () => {};
      return tree;
    };
  });
  for (const [kind, size] of Object.entries(sizes)) {
    const data = await page.evaluate(async ({kind, size, seasons}) => {
      const T = window.THREE, [w, h, bottom] = size, tile = kind === 'rock' ? 128 : 192, variants = kind === 'rock' ? 1 : 2;
      const renderer = new T.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true });
      renderer.setSize(tile, tile); renderer.setClearColor(0, 0);
      const scene = new T.Scene();
      const camera = new T.OrthographicCamera(-w / 2, w / 2, h / 2, -h / 2, 0.1, 50);
      const atlases = [false, true].map(() => { const c = document.createElement('canvas'); c.width = tile * 8; c.height = tile * variants * (kind === 'rock' ? 1 : seasons.length); return c; });
      const near = [];
      const leafSheet = document.createElement('canvas'); leafSheet.width = 512; leafSheet.height = 256;
      const ctx = leafSheet.getContext('2d');
      for (let variant = 0; variant < variants; variant++) {
        let tree;
        if (kind === 'rock') tree = new T.Mesh(window.plantGeometry(kind), new T.MeshBasicMaterial({vertexColors:true}));
        else tree = window.makeTree(kind, variant);
        const meshes = kind === 'rock' ? [tree] : [tree.branchesMesh, tree.leavesMesh];
        await Promise.all(meshes.map(m => m.material.map?.image?.decode?.()));
        if (kind !== 'rock') {
          if (!variant) ctx.drawImage(meshes[0].material.map.image, 0, 0, 256, 256);
          ctx.drawImage(meshes[1].material.map.image, 256 + variant * 128, 0, 128, 256);
          const low = window.makeTree(kind, variant, true);
          const attrs = {position:[], normal:[], uv:[], foliage:[]}, index = [];
          for (const [i, mesh] of [low.branchesMesh, low.leavesMesh].entries()) {
            const g = mesh.geometry, offset = attrs.position.length / 3;
            attrs.position.push(...g.attributes.position.array); attrs.normal.push(...g.attributes.normal.array);
            const uv = g.attributes.uv;
            for (let v = 0; v < uv.count; v++) {
              attrs.uv.push(i ? 0.5 + variant * 0.25 + uv.getX(v) * 0.25 : (uv.getX(v) % 1) * 0.49, i ? uv.getY(v) : uv.getY(v) % 1);
              attrs.foliage.push(i);
            }
            const indices = Array.from(g.index.array);
            for (let j = 0; j < indices.length; j += 3) {
              // Foliage covers fine twigs; retain the trunk and larger branches near the road.
              if (i === 0 && j >= 90 && Math.floor((j - 90) / 18) % (kind === 'pine' ? 4 : 2) !== 0) continue;
              index.push(indices[j] + offset, indices[j + 1] + offset, indices[j + 2] + offset);
            }
          }
          near.push({...attrs,index});
        }
        scene.add(tree);
        for (let season = 0; season < (kind === 'rock' ? 1 : seasons.length); season++) {
          for (let normal = 0; normal < 2; normal++) {
            for (let i = 0; i < meshes.length; i++) {
              const mesh = meshes[i], old = mesh.material;
              mesh.userData.map ??= old.map;
              mesh.material = normal ? new T.MeshNormalMaterial({map:mesh.userData.map, alphaTest:0.4, side:T.DoubleSide}) : new T.MeshBasicMaterial({map:mesh.userData.map, vertexColors:kind==='rock', alphaTest:0.4, side:T.DoubleSide});
              mesh.material.customProgramCacheKey = () => `${kind}:${season}:${normal}:${i}`;
              if (normal && mesh.userData.map) { mesh.material.alphaMap = mesh.userData.map; mesh.material.onBeforeCompile = shader => {shader.fragmentShader = shader.fragmentShader.replace('#include <alphamap_fragment>', 'diffuseColor.a *= texture2D(alphaMap, vAlphaMapUv).a;');}; }
              mesh.visible = !(i === 1 && season === 3 && kind !== 'pine');
              if (!normal && i === 1) {
                mesh.material.color.set(season === 0 ? 0xa9cf71 : season === 2 && kind !== 'pine' ? (variant ? 0xe9ac44 : 0xcf6527) : season === 3 ? 0xe0e9df : 0xc5d5b4);
                mesh.material.onBeforeCompile = shader => {
                  shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vPlant;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvPlant = position;');
                  shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vPlant;').replace('#include <color_fragment>', `#include <color_fragment>\ndiffuseColor.rgb *= 0.65 + 0.35 * clamp(vPlant.y / 7.0, 0.0, 1.0); ${season === 2 && kind !== 'pine' ? 'float leafLight = dot(diffuseColor.rgb, vec3(0.2126,0.7152,0.0722)); float leafPatch = fract(sin(dot(floor(vPlant.xz*0.7),vec2(13.1,7.7)))*437.5); vec3 autumn = leafPatch < 0.15 ? vec3(0.3,0.48,0.06) : leafPatch < 0.4 ? vec3(1.0,0.65,0.025) : leafPatch < 0.72 ? vec3(1.0,0.24,0.015) : vec3(0.8,0.035,0.008); diffuseColor.rgb = autumn * (0.65 + leafLight * 2.5);' : season === 3 ? 'diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.85,0.9,0.94), 0.65);' : season === 0 && kind !== 'pine' ? 'if (sin(vPlant.x*19.0+vPlant.z*13.0)>0.88) diffuseColor.rgb=mix(diffuseColor.rgb,vec3(0.95,0.72,0.75),0.7);' : ''}`);
                };
              }
              old.dispose();
            }
            renderer.outputColorSpace = normal ? T.LinearSRGBColorSpace : T.SRGBColorSpace;
            for (let angle = 0; angle < 8; angle++) {
              const theta = angle * Math.PI / 4;
              camera.position.set(Math.sin(theta) * 15, bottom + h / 2, Math.cos(theta) * 15); camera.lookAt(0, bottom + h / 2, 0);
              renderer.render(scene, camera);
              atlases[normal].getContext('2d').drawImage(renderer.domElement, angle * tile, (season * variants + variant) * tile);
            }
          }
        }
        scene.remove(tree);
        for (const mesh of meshes) {mesh.geometry.dispose(); mesh.material.dispose();}
      }
      renderer.dispose();
      return {maps:atlases.map(c => c.toDataURL('image/png').split(',')[1]), near, leaf:leafSheet.toDataURL('image/png').split(',')[1]};
    }, {kind,size,seasons});
    const webp = (base64, name, quality = 85) => { const dest = path.join(output,name); execFileSync('ffmpeg',['-y','-f','image2pipe','-i','pipe:0','-c:v','libwebp',...(kind === 'rock' ? ['-lossless','1'] : ['-q:v',String(quality)]),dest],{input:Buffer.from(base64,'base64'),stdio:['pipe','ignore','pipe']}); console.log(name,fs.statSync(dest).size); };
    data.maps.forEach((m,i) => webp(m,`${kind}-${i ? 'normal' : 'atlas'}.webp`, i ? 70 : 84));
    if (kind !== 'rock') {
      webp(data.leaf, `${kind}-leaves.webp`, 88);
      fs.writeFileSync(path.join(root,`components/cruise/${kind}-mesh.json`),JSON.stringify(data.near.map(v => Object.fromEntries(Object.entries(v).map(([k,a]) => [k,a.map(x=>Math.round(x*10000)/10000)]))))+'\n');
      console.log(kind,'near triangles',data.near[0].index.length/3);
    }
  }
  if (shaderErrors.length) throw new Error(shaderErrors.join('\n'));
} finally { await browser.close(); }
