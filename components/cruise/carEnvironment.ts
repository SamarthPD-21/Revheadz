import * as THREE from "three";

/** Cars use the scene's cached sky reflections, including its night and weather changes. */
export function loadCarEnvironment(_renderer: THREE.WebGLRenderer): Promise<THREE.Texture | null> {
  void _renderer;
  return Promise.resolve(null);
}

/** Clears a previous override so paint, glass and metal all follow the world environment. */
export class CarReflections {
  attach(root: THREE.Object3D, _env?: THREE.Texture): void {
    void _env;
    root.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
        if (!(m instanceof THREE.MeshStandardMaterial)) continue;
        m.envMap = null;
        m.envMapIntensity = 1;
        m.needsUpdate = true;
      }
    });
  }

  /** The scene already scales its environment with daylight. */
  setDaylight(_day: number): void {
    void _day;
  }
}
