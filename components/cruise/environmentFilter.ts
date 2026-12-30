import * as THREE from "three";

// CubeUV uses padded RGBA16F atlases and a depth attachment during capture.
export function targetBytes(target: THREE.WebGLRenderTarget): number {
  return target.width * target.height * (8 + (target.depthBuffer ? 4 : 0));
}

export class EnvironmentCache {
  private readonly entries = new Map<number, THREE.WebGLRenderTarget>();
  private bytes = 0;
  private active: number | null = null;
  constructor(private readonly limit = 16 * 1024 * 1024) {}

  has(key: number) { return this.entries.has(key); }

  remove(key: number) {
    const target = this.entries.get(key);
    if (target) {
      this.entries.delete(key);
      this.bytes -= targetBytes(target);
      if (this.active === key) this.active = null;
    }
    return target;
  }

  recycle(size: number) {
    const width = 3 * Math.max(size, 112);
    const needed = width * size * 4 * 12;
    if (this.bytes + needed <= this.limit || this.entries.size < 2) return;
    for (const key of this.entries.keys()) {
      if (key === this.active) continue;
      if (this.bytes + needed <= this.limit) return;
      const target = this.remove(key)!;
      if (target.width === width && target.height === size * 4) return target;
      target.dispose();
    }
  }

  publish(key: number, target: THREE.WebGLRenderTarget) {
    const previous = this.remove(key);
    if (previous && previous !== target) previous.dispose();
    this.entries.set(key, target);
    this.bytes += targetBytes(target);
    this.active = key;
    while (this.bytes > this.limit && this.entries.size > 1) {
      let evicted = false;
      for (const oldest of this.entries.keys()) {
        if (oldest === this.active) continue;
        this.remove(oldest)!.dispose();
        evicted = true;
        break;
      }
      if (!evicted) break;
    }
  }

  dispose() {
    this.entries.forEach(target => target.dispose());
    this.entries.clear();
    this.bytes = 0;
    this.active = null;
  }
}
const FACES = 6;
const UP = [1, -1, 1, 1, 1, 1];
const FORWARD = [1, 1, 1, -1, -1, -1];
type BlurPass = [number, number, number, THREE.Vector3];

// Three's WebGL PMREM has no incremental API. Keep the split at its existing
// capture and mip boundaries so every slice uses the same shaders and samples.
interface PMREMPasses {
  _setSize(size: number): void;
  _allocateTargets(): THREE.WebGLRenderTarget;
  _applyPMREM(target: THREE.WebGLRenderTarget): void;
  _blur(target: THREE.WebGLRenderTarget, ...pass: BlurPass): void;
}

export class EnvironmentFilter {
  private readonly generator: THREE.PMREMGenerator;
  private readonly camera = new THREE.PerspectiveCamera(90, 1, 1, 2000);
  private readonly background = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial({
    name: "PMREM.Background", side: THREE.BackSide, depthWrite: false, depthTest: false,
  }));
  private captureScene: THREE.Scene | null = null;
  private face = FACES;
  private readonly passes: BlurPass[] = [];
  private target: THREE.WebGLRenderTarget | null = null;
  size = 128;
  private passSize = 0;
  private nextPass = 0;

  constructor(private readonly renderer: THREE.WebGLRenderer) {
    this.generator = new THREE.PMREMGenerator(renderer);
  }

  generate(scene: THREE.Scene): THREE.WebGLRenderTarget {
    return this.generator.fromScene(scene, 0, 1, 2000, { size: this.size });
  }

  get capturing(): boolean {
    return this.target !== null && this.face < FACES;
  }

  get ready(): boolean {
    return this.target !== null && !this.capturing && this.nextPass === this.passes.length;
  }

  begin(scene: THREE.Scene, recycled?: THREE.WebGLRenderTarget): boolean {
    const generator = this.generator as unknown as Partial<PMREMPasses>;
    if (!generator._setSize || !generator._allocateTargets || !generator._applyPMREM || !generator._blur) {
      recycled?.dispose();
      return false;
    }
    const pmrem = generator as PMREMPasses;
    this.cancel();
    pmrem._setSize(this.size);
    if (this.passSize !== this.size) {
      this.passes.length = 0;
      this.passSize = this.size;
      recycled?.dispose();
      recycled = undefined;
    }
    const target = recycled ?? pmrem._allocateTargets();
    target.scissorTest = true;
    target.depthBuffer = true;
    this.target = target;
    this.nextPass = 0;
    this.face = 0;
    this.captureScene = scene;
    if (scene.background instanceof THREE.Color) this.background.material.color.copy(scene.background);
    else this.renderer.getClearColor(this.background.material.color);
    this.renderSlice();
    return true;
  }

  step(): void {
    if (this.target && !this.ready) this.renderSlice();
  }

  take(): THREE.WebGLRenderTarget | null {
    if (!this.ready) return null;
    const target = this.target!;
    this.target = null;
    target.scissorTest = false;
    target.scissor.set(0, 0, target.width, target.height);
    target.viewport.copy(target.scissor);
    return target;
  }

  cancel(): void {
    this.target?.dispose();
    this.target = null;
    this.captureScene = null;
  }

  dispose(): void {
    this.cancel();
    this.generator.dispose();
    this.background.geometry.dispose();
    this.background.material.dispose();
  }

  private capture(target: THREE.WebGLRenderTarget): void {
    const renderer = this.renderer;
    const scene = this.captureScene!;
    const camera = this.camera;
    const face = this.face++;
    const col = face % 3;
    const background = scene.background;
    renderer.toneMapping = THREE.NoToneMapping;
    if (face === 0) {
      target.scissor.set(0, 0, target.width, target.height);
      renderer.setRenderTarget(target);
      if (typeof renderer.clearDepth === "function") renderer.clearDepth();
    }
    if (col === 0) {
      camera.up.set(0, UP[face], 0);
      camera.lookAt(FORWARD[face], 0, 0);
    } else if (col === 1) {
      camera.up.set(0, 0, UP[face]);
      camera.lookAt(0, FORWARD[face], 0);
    } else {
      camera.up.set(0, UP[face], 0);
      camera.lookAt(0, 0, FORWARD[face]);
    }
    target.viewport.set(col * this.size, face > 2 ? this.size : 0, this.size, this.size);
    target.scissor.copy(target.viewport);
    renderer.setRenderTarget(target);
    scene.background = null;
    try {
      renderer.render(this.background, camera);
      renderer.render(scene, camera);
    } finally {
      scene.background = background;
    }
    if (!this.capturing) this.captureScene = null;
  }

  private renderSlice(): void {
    const renderer = this.renderer;
    const output = this.target!;
    const target = renderer.getRenderTarget();
    const face = renderer.getActiveCubeFace();
    const mip = renderer.getActiveMipmapLevel();
    const xr = renderer.xr.enabled;
    const autoClear = renderer.autoClear;
    const toneMapping = renderer.toneMapping;
    renderer.xr.enabled = false;
    renderer.autoClear = false;
    try {
      const pmrem = this.generator as unknown as PMREMPasses;
      if (this.passes.length === 0) {
        const blur = pmrem._blur;
        pmrem._blur = (_target, ...pass) => { this.passes.push(pass); };
        try {
          pmrem._applyPMREM(output);
        } finally {
          pmrem._blur = blur;
        }
      }
      if (this.capturing) this.capture(output);
      else pmrem._blur(output, ...this.passes[this.nextPass++]);
    } finally {
      renderer.toneMapping = toneMapping;
      renderer.autoClear = autoClear;
      renderer.xr.enabled = xr;
      renderer.setRenderTarget(target, face, mip);
    }
  }
}
