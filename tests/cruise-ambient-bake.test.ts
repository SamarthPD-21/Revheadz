import { expect, it } from "vitest";
import * as THREE from "three";
import { ContactMask, contactRadius, farCavity, skyVisibility } from "../lib/cruise/ambientBake";
import { bakeAssembly } from "../components/cruise/carCavity";
import { packRigidObject } from "../lib/cruise/meshPacking";
import { ExhaustFlames } from "../components/cruise/effects";

// the lattices are wide enough for the longest horizon reach around the middle sample
for (const tier of ["low", "medium", "high", "ultra"] as const) {
  it(`keeps flat ground and exposed ridges open and bounds valley shading on ${tier}`, () => {
    const h = new Float32Array(729);
    expect(skyVisibility(h,364,27,4,tier)).toBe(1);
    h[364] = 10;
    expect(skyVisibility(h,364,27,4,tier)).toBe(1);
    h[364] = -10;
    const valley = skyVisibility(h,364,27,4,tier);
    expect(valley).toBeGreaterThan(0.43);
    expect(valley).toBeLessThan(0.65);
  });

  it(`matches world-aligned horizon and soft contacts across a ${tier} seam`, () => {
    const mask = new ContactMask();
    const edge = (origin: number) => {
      const h = Float32Array.from({length: 841}, (_, i) => Math.abs(origin + i%29 - 16) + Math.sin(i/29|0));
      return skyVisibility(h,14*29+16-origin,29,4,tier);
    };
    expect(edge(0)).toBe(edge(4));
    mask.reset(tier,41);
    mask.stamp(160,0,12,160);
    const peak = mask.sample(1,0);
    expect(peak).toBeCloseTo(0.34);
    expect(mask.sample(1,0.04)).toBeLessThan(peak);
    expect(mask.sample(1,0.04)).toBeGreaterThan(0);
    expect(mask.sample(1,0.2)).toBe(0);
    mask.reset(tier,41);
    mask.stamp(0,0,12,160);
    mask.stamp(0,0,12,160);
    expect(mask.sample(0,0)).toBe(peak);
  });
}

it("preserves authored occlusion and diffuse atlases and bounds cabin shading", () => {
  const texture = new THREE.Texture();
  for (const params of [{aoMap:texture},{map:texture}]) {
    const mat = new THREE.MeshStandardMaterial(params);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(),mat);
    const compile = mat.onBeforeCompile;
    bakeAssembly(mesh,false);
    expect(mat.onBeforeCompile).toBe(compile);
    expect(mat.aoMap ?? mat.map).toBe(texture);
    expect(mesh.geometry.hasAttribute("cavity")).toBe(false);
  }
  const seat = new THREE.Mesh(new THREE.BoxGeometry(1,1,1,20,20,20),new THREE.MeshStandardMaterial());
  seat.name = "seat";
  for (const fine of [false,true]) {
    bakeAssembly(seat,fine);
    const a = seat.geometry.getAttribute("cavity");
    const values = Array.from({length:a.count},(_,i) => a.getX(i));
    expect(Math.max(...values)).toBeLessThanOrEqual(0.61);
    expect(Math.max(...values)).toBeGreaterThan(0.4);
    // the cabin's own share, on faces nothing else closes in
    expect(Math.min(...values)).toBeGreaterThan(0.2);
  }
});

it("bakes packed car parts at their real size", () => {
  const build = () => {
    const car = new THREE.Group();
    // a wide floor, a wall on it, and a small badge far from both
    for (const [w, h, d, x, y] of [[4,0.1,2,0,0], [0.1,1,2,-1,0.55], [0.1,0.1,0.1,1.5,1.5]]) {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w,h,d,8,8,8), new THREE.MeshStandardMaterial());
      mesh.position.set(x,y,0);
      car.add(mesh);
    }
    return car;
  };
  const shading = (car: THREE.Group) => car.children.map(node => Array.from((node as THREE.Mesh).geometry.getAttribute("cavity").array));
  const plain = build(), packed = build();
  expect(packRigidObject(packed).packed).toBe(3);
  bakeAssembly(plain,true);
  bakeAssembly(packed,true);
  const a = shading(plain), b = shading(packed);
  a.forEach((part, m) => {
    // rounding can move a vertex on a voxel boundary into the next one, and nudges packed normals
    const moved = part.filter((v, i) => Math.abs(v - b[m][i]) > 4).length;
    expect(moved).toBeLessThan(part.length * 0.05);
  });
});

it("leaves open panels clear and shades a recess facing into the body", () => {
  const car = new THREE.Group();
  const panel = (y: number) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(4,0.05,2,40,1,20), new THREE.MeshStandardMaterial());
    mesh.position.y = y;
    car.add(mesh);
    return mesh;
  };
  const roof = panel(2);
  panel(1.5);
  panel(0);
  bakeAssembly(car,true);
  const at = (side: number) => {
    const { position, normal, cavity } = roof.geometry.attributes;
    for (let i = 0; i < position.count; i++) {
      if (normal.getY(i) === side && Math.abs(position.getX(i)) < 0.11 && Math.abs(position.getZ(i)) < 0.11) return cavity.getX(i);
    }
    return NaN;
  };
  expect(at(1)).toBe(0);
  expect(at(-1)).toBeGreaterThan(0.4);
});

it("darkens the body around a wheel hub and leaves the rest of the panel", () => {
  const panel = new THREE.Mesh(new THREE.BoxGeometry(4,1,0.05,40,10,1), new THREE.MeshStandardMaterial());
  panel.position.y = 0.5;
  const car = new THREE.Group().add(panel);
  const shading = () => Array.from(panel.geometry.getAttribute("cavity").array);
  bakeAssembly(car,true);
  const plain = shading();
  bakeAssembly(car,true,false,[{x:-1.3,y:0.3,z:0,r:0.35}]);
  const arched = shading();
  const { position } = panel.geometry.attributes;
  arched.forEach((v, i) => {
    const d = Math.hypot(position.getX(i)+1.3, position.getY(i)+0.2);
    if (d < 0.35) expect(v).toBeGreaterThan(plain[i] + 30);
    if (d > 0.6) expect(v).toBe(plain[i]);
  });
});

it("shades distant gullies but leaves far flats, slopes and ridges open", () => {
  const lattice = (height: (x: number) => number) => farCavity(Float32Array.from({length:81}, (_, i) => height(i%9 - 4)), 9, 4, 4, 50);
  expect(lattice(() => 0)).toBe(0);
  expect(lattice(x => x*20)).toBeCloseTo(0);
  expect(lattice(x => -Math.abs(x)*10)).toBe(0);
  expect(lattice(x => Math.abs(x)*10)).toBeGreaterThan(0.15);
});

it("keeps small contacts between Medium samples and clears them on reuse", () => {
  const mask = new ContactMask();
  mask.reset("medium", 41);
  mask.stamp(80, 80, 3.5, 160);
  expect(mask.sample(0.5, 0.5)).toBeCloseTo(0.085);
  mask.reset("medium", 41);
  expect(mask.sample(0.5, 0.5)).toBe(0);
});

it("distinguishes a shallow fold from a steady hillside on High", () => {
  const slope = Float32Array.from({length:729}, (_, i) => (i%27 - 13)*0.8);
  const fold = slope.map(Math.abs);
  const open = skyVisibility(slope,364,27,4,"high");
  expect(open).toBeGreaterThan(0.94);
  expect(skyVisibility(fold,364,27,4,"high")).toBeLessThan(open - 0.15);
  // a hollow too wide for the neighbouring samples still reads
  const broad = slope.map(v => Math.max(0, Math.abs(v) - 1.6));
  expect(skyVisibility(broad,364,27,4,"high")).toBeLessThan(0.9);
});

it("retains a tree footprint between terrain vertices after High mask filtering", () => {
  const mask = new ContactMask();
  mask.reset("high",41);
  mask.stamp(78,78,contactRadius(4),160);
  for (const x of [76,80]) for (const z of [76,80]) {
    expect(mask.sample(x/160,z/160)).toBeGreaterThan(0.2);
  }
  expect(mask.sample(92/160,80/160)).toBe(0);
});

it("reaches past the crown on High while open ground stays between trees", () => {
  const mask = new ContactMask();
  mask.reset("high",41);
  mask.stamp(78,78,contactRadius(4,true),160);
  // still seen on the terrain vertices around the trunk
  for (const x of [76,80]) for (const z of [76,80]) {
    expect(mask.sample(x/160,z/160)).toBeGreaterThan(0.2);
  }
  expect(mask.sample(84/160,78/160)).toBeGreaterThan(0.03);
  expect(mask.sample(92/160,78/160)).toBe(0);
});

it("ignores the exhaust flame planes when a mounted car is baked again", () => {
  const build = () => {
    const body = new THREE.Group();
    // a floor and a side standing clear of the road, with the origin below them
    for (const [w, h, d, y, z] of [[4,0.05,2,0.25,0], [4,0.8,0.05,0.65,1]]) {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w,h,d,40,8,8), new THREE.MeshStandardMaterial());
      mesh.position.set(2,y,z);
      body.add(mesh);
    }
    return body;
  };
  const shading = (body: THREE.Group) => body.children.slice(0,2).map(node => Array.from((node as THREE.Mesh).geometry.getAttribute("cavity").array));
  const clean = build(), mounted = build();
  bakeAssembly(clean,true);
  bakeAssembly(mounted,false);
  const flames = new ExhaustFlames([{ position: new THREE.Vector3(0,0.3,0.5), direction: new THREE.Vector3(-1,0,0), radius: 0.04 }]);
  mounted.add(flames.group);
  bakeAssembly(mounted,true);
  expect(shading(mounted)).toEqual(shading(clean));
  flames.dispose();
});
