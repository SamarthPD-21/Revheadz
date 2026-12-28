import { Box3, Ray, Triangle, Vector3 } from "three";

export interface AcousticSample {
  overhead: number;
  wall: number;
  passing: number;
}

export class AcousticChunk {
  private readonly bounds = new Box3();
  private readonly point = new Vector3();
  private readonly hit = new Vector3();
  private readonly triangle = new Triangle();
  private readonly ray = new Ray(new Vector3(), new Vector3(0, 1, 0));

  constructor(
    private readonly decks: Float32Array | number[],
    private readonly walls: Float32Array | number[],
    private readonly obstacles: Float32Array | number[],
  ) {
    this.refresh();
  }

  refresh(): void {
    this.bounds.makeEmpty();
    const { decks, walls, obstacles } = this;
    for (const vertices of [decks, walls]) {
      for (let i = 0; i < vertices.length; i += 3) this.bounds.expandByPoint(this.point.fromArray(vertices, i));
    }
    for (let i = 0; i < obstacles.length; i += 4) {
      this.bounds.expandByPoint(this.point.set(obstacles[i], obstacles[i + 1], obstacles[i + 2]));
      this.bounds.expandByPoint(this.point.set(obstacles[i], obstacles[i + 3], obstacles[i + 2]));
    }
  }

  sample(x: number, y: number, z: number, out: AcousticSample): void {
    this.point.set(x, y, z);
    if (this.bounds.distanceToPoint(this.point) > 28) return;
    this.ray.origin.copy(this.point);
    for (let i = 0; i < this.decks.length; i += 9) {
      this.readTriangle(this.decks, i);
      if (this.ray.intersectTriangle(this.triangle.a, this.triangle.b, this.triangle.c, false, this.hit)) {
        const height = this.hit.y - y;
        if (height > 0.2) out.overhead = Math.min(out.overhead, height);
      }
    }
    for (let i = 0; i < this.walls.length; i += 9) {
      this.readTriangle(this.walls, i);
      this.triangle.closestPointToPoint(this.point, this.hit);
      out.wall = Math.min(out.wall, this.hit.distanceTo(this.point));
    }
    for (let i = 0; i < this.obstacles.length; i += 4) {
      const dy = Math.max(this.obstacles[i + 1] - y, 0, y - this.obstacles[i + 3]);
      out.passing = Math.min(out.passing, Math.hypot(x - this.obstacles[i], dy, z - this.obstacles[i + 2]));
    }
  }

  private readTriangle(vertices: Float32Array | number[], i: number): void {
    this.triangle.a.fromArray(vertices, i);
    this.triangle.b.fromArray(vertices, i + 3);
    this.triangle.c.fromArray(vertices, i + 6);
  }
}
