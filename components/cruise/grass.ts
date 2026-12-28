import { BufferGeometry, Float32BufferAttribute } from "three";

export function meadowDetail(geometry: BufferGeometry, ring: number) {
  const blades = ring <= 3 ? 6 : ring === 4 ? 7 : ring === 5 ? 9 : 11;
  geometry.setDrawRange(0, blades * 9);
  return 60 + (blades - 6) * 6;
}

// Golden-angle order keeps even the shortest draw range spread around the root.
export function grassTuft() {
  const geometry = new BufferGeometry();
  const positions: number[] = [], colors: number[] = [], normals: number[] = [], indices: number[] = [];
  for (let i = 0; i < 11; i++) {
    const a = i * 2.39996, x = Math.cos(a), z = Math.sin(a);
    const spread = (i * 7 % 11) / 10;
    const height = 0.49 - spread * 0.22;
    const vertex = (t: number, width: number, light: number) => {
      const radius = spread * 0.09 + (0.07 + spread * 0.23) * t * t;
      positions.push(x * radius - z * width, height * t, z * radius + x * width);
      normals.push(x * 0.32, 0.947, z * 0.32);
      colors.push(light * (0.94 + t * 0.16), light, light * 0.94);
    };
    vertex(0, -0.034, 0.39);
    vertex(0, 0.034, 0.39);
    vertex(0.62, -0.022, 0.93);
    vertex(0.62, 0.022, 0.93);
    vertex(1, 0, 1.36);
    const k = i * 5;
    indices.push(k, k + 1, k + 2, k + 2, k + 1, k + 3, k + 2, k + 3, k + 4);
  }
  geometry.setIndex(indices);
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  geometry.setAttribute("normal", new Float32BufferAttribute(normals, 3));
  geometry.setAttribute("color", new Float32BufferAttribute(colors, 3));
  return geometry;
}
