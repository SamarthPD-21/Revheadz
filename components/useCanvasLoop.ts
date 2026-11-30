"use client";

import { useEffect, useRef } from "react";

export type DrawFn = (ctx: CanvasRenderingContext2D, width: number, height: number, dt: number) => void;

/**
 * Draws onto a canvas every animation frame, outside React, at the device pixel
 * ratio for sharpness. Returns the ref to attach to the <canvas>.
 */
export function useCanvasLoop(draw: DrawFn) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawRef = useRef(draw);
  useEffect(() => {
    drawRef.current = draw;
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    let w = 0;
    let h = 0;
    const resize = () => {
      // past 2 device pixels a gauge looks no sharper, but costs more than twice the fill
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      w = rect.width;
      h = rect.height;
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    let raf = 0;
    let last = performance.now();
    const frame = (now: number) => {
      // clamped at 0: a frame's timestamp can be a little before the performance.now() it started from
      const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
      last = now;
      // hidden (a phone shows its own dash instead of the dials): nothing to draw
      if (w > 0 && h > 0) {
        ctx.clearRect(0, 0, w, h);
        drawRef.current(ctx, w, h, dt);
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, []);

  return canvasRef;
}
