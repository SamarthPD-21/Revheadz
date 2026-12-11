import type { CameraFade } from "./cameraFade";
import * as THREE from "three";
import { JOINT_SPACING, RUMBLE_SPACING, rumbleContact } from "../../lib/cruise/roadFeel";
import { bankOf, surfaceY, type RoadPoint } from "../../lib/cruise/road";

export class RoadDetails {
  private readonly box = new THREE.BoxGeometry(1, 1, 1);
  private readonly joint = new THREE.MeshStandardMaterial({ color: 0x353739, roughness: 0.95 });
  private readonly strip = new THREE.MeshStandardMaterial({ color: 0xc8bb9a, roughness: 0.95 });
  private readonly metal = new THREE.MeshStandardMaterial({ color: 0x8c979c, roughness: 0.6, metalness: 0.5 });
  private readonly sign: THREE.MeshStandardMaterial;

  constructor(anisotropy: number, fade?: CameraFade) {
    const canvas = document.createElement("canvas");
    canvas.width = 1024;
    canvas.height = 128;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#164b37";
    ctx.fillRect(0, 0, 1024, 128);
    ctx.fillStyle = "#f2efe1";
    ctx.font = "bold 76px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (let i = 0; i < 10; i++) ctx.fillText(String(i), i * 85 + 42.5, 64);
    ctx.font = "bold 42px sans-serif";
    ctx.fillText("km", 935, 64);
    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = anisotropy;
    this.sign = new THREE.MeshStandardMaterial({ map, roughness: 0.7, emissive: 0xffffff, emissiveMap: map, emissiveIntensity: 0.12, side: THREE.DoubleSide });
    fade?.apply(this.metal);
    fade?.apply(this.sign);
  }

  shaderSamples(group: THREE.Group, geometry: THREE.BufferGeometry): void {
    for (const material of [this.joint, this.strip, this.metal]) {
      const mesh = new THREE.InstancedMesh(geometry, material, 1);
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      group.add(mesh);
    }
    const mesh = new THREE.Mesh(geometry, this.sign);
    mesh.frustumCulled = false;
    group.add(mesh);
  }

  build(group: THREE.Group, start: number, end: number, at: (s: number) => RoadPoint, bridge: (p: RoadPoint) => boolean): void {
    const work = this.buildSteps(group, start, end, at, bridge);
    while (!work.next().done) {}
  }

  *buildSteps(group: THREE.Group, start: number, end: number, at: (s: number) => RoadPoint, bridge: (p: RoadPoint) => boolean): Generator<void> {
    const joints = new THREE.InstancedMesh(this.box, this.joint, 6);
    const strips = new THREE.InstancedMesh(this.box, this.strip, Math.ceil((end - start) / RUMBLE_SPACING) + 1);
    const frames = new THREE.InstancedMesh(this.box, this.metal, 12);
    const matrix = new THREE.Matrix4();
    const rotation = new THREE.Quaternion();
    const position = new THREE.Vector3();
    const scale = new THREE.Vector3();
    const euler = new THREE.Euler();
    let nj = 0, nr = 0, nf = 0;
    const place = (mesh: THREE.InstancedMesh, index: number, p: RoadPoint, d: number, y: number, w: number, h: number, length: number) => {
      position.set(p.x - Math.sin(p.heading) * d - group.position.x, surfaceY(p, d) + y - group.position.y, p.z + Math.cos(p.heading) * d - group.position.z);
      euler.set(-Math.atan(p.grade), Math.PI / 2 - p.heading, Math.atan(p.bank ?? bankOf(p.curvature)), "YXZ");
      rotation.setFromEuler(euler);
      scale.set(w, h, length);
      mesh.setMatrixAt(index, matrix.compose(position, rotation, scale));
    };
    for (let s = Math.ceil(start / JOINT_SPACING) * JOINT_SPACING; s < end; s += JOINT_SPACING) {
      const p = at(s);
      if (bridge(p)) place(joints, nj++, p, 0, 0.008, (p.halfWidth ?? 4.2) * 2, 0.016, 0.12);
    }
    for (let n = Math.ceil(start / RUMBLE_SPACING); n * RUMBLE_SPACING < end; n++) {
      if (n % 32 === 0) yield;
      const p = at(n * RUMBLE_SPACING);
      const half = p.halfWidth ?? 4.2;
      const side = p.curvature > 0 ? -1 : 1;
      if (rumbleContact(p.curvature, side * (half - 0.8), half, 1.8) === 0) continue;
      place(strips, nr++, p, side * (half - 0.35), 0.014, 0.65, 0.028, 0.24);
    }
    const vertices: number[] = [], uv: number[] = [];
    const label = (p: RoadPoint, d: number, y: number, text: string, width: number) => {
      const angle = p.heading + Math.PI / 2;
      const dx = Math.cos(angle), dz = Math.sin(angle);
      const x = p.x - Math.sin(p.heading) * d - group.position.x;
      const z = p.z + Math.cos(p.heading) * d - group.position.z;
      const base = surfaceY(p, d) + y - group.position.y;
      const chars = [...text, "k"];
      const cell = width / chars.length;
      for (let i = 0; i < chars.length; i++) {
        const left = -width / 2 + i * cell, right = left + cell;
        const u0 = chars[i] === "k" ? 850 / 1024 : Number(chars[i]) * 85 / 1024;
        const u1 = chars[i] === "k" ? 1 : u0 + 85 / 1024;
        for (const [a, b, u, v] of [[left, 0, u0, 0], [right, 0, u1, 0], [left, 0.65, u0, 1], [right, 0, u1, 0], [right, 0.65, u1, 1], [left, 0.65, u0, 1]]) {
          vertices.push(x + dx * a, base + b, z + dz * a);
          uv.push(u, v);
        }
      }
    };
    for (let s = Math.max(1000, Math.ceil(start / 1000) * 1000); s < end; s += 1000) {
      const p = at(s);
      const d = (p.halfWidth ?? 4.2) + 3.6;
      place(frames, nf++, p, d, 0.7, 0.08, 1.4, 0.08);
      label(p, d, 1.2, String(Math.floor(s / 1000)), 1.5);
    }
    for (let s = Math.ceil(start / 1200) * 1200; s < end; s += 1200) {
      const p = at(s);
      const half = p.halfWidth ?? 4.2;
      if (half < 7.5) continue;
      for (const side of [-1, 1]) place(frames, nf++, p, side * (half + 3.6), 3.7, 0.25, 7.4, 0.3);
      place(frames, nf++, p, 0, 7.3, (half + 3.6) * 2, 0.3, 0.35);
      label(p, half * 0.5, 6.4, String(Math.floor(s / 1000)), 3.5);
    }
    joints.count = nj; strips.count = nr; frames.count = nf;
    joints.name = "expansion joints"; strips.name = "bend rumble strips"; frames.name = "distance markers and gantries";
    for (const mesh of [joints, strips, frames]) {
      if (mesh.count) { mesh.receiveShadow = true; group.add(mesh); }
      else mesh.dispose();
    }
    if (vertices.length) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3));
      geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
      geometry.computeVertexNormals();
      const mesh = new THREE.Mesh(geometry, this.sign);
      mesh.name = "kilometre signs";
      group.add(mesh);
    }
  }

  dispose(): void {
    this.box.dispose();
    this.joint.dispose(); this.strip.dispose(); this.metal.dispose();
    this.sign.map?.dispose(); this.sign.dispose();
  }
}
