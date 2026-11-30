"use client";

import { useEffect, type RefObject } from "react";

/** Phone turned this far, like a wheel, is full lock. */
const FULL_LOCK_DEG = 25;
/** Tilt under this is ignored, so holding the phone a little crooked doesn't drift the car. */
const DEAD_ZONE_DEG = 2.5;
/** How sure the reading has to be about which way round a landscape phone is before it overrules the screen angle. */
const SIDE_SURE = 0.5;
/** Each reading moves the steering this share of the way, smoothing out hand shake. */
const SMOOTHING = 0.35;
const RAD = Math.PI / 180;
/** Under this much of the up direction in the screen's plane, the phone is taken as lying flat. */
const FLAT = 0.2;

/** Which way is up, in the phone's own axes: x to its right edge and y to its top, held upright in portrait. */
export type Up = { x: number; y: number };

/**
 * Which way is up from a deviceorientation reading. Beta and gamma mean the same on iOS and
 * Android, unlike devicemotion's gravity, which iOS reports with the opposite sign.
 */
export function upFromOrientation(betaDeg: number, gammaDeg: number): Up {
  const b = betaDeg * RAD;
  const g = gammaDeg * RAD;
  return { x: -Math.cos(b) * Math.sin(g), y: Math.sin(b) };
}

/** The screen angle in 0, 90, 180 or 270; older iOS reports -90 for 270. */
export function normalAngle(screenAngle: number): number {
  return ((Math.round(screenAngle / 90) * 90) % 360 + 360) % 360;
}

/**
 * The screen angle to steer by. In landscape the phone itself says which side its top is on
 * (its right edge points up when the top is on the left), and that wins over the reported angle
 * whenever it is clear, since browsers have not always agreed on which landscape is 90.
 */
export function landscapeAngle(up: Up, screenAngle: number): number {
  const angle = normalAngle(screenAngle);
  if (angle === 0 || angle === 180 || Math.abs(up.x) < SIDE_SURE) return angle;
  return up.x > 0 ? 90 : 270;
}

/**
 * Steering, -1 (left) to 1 (right), from the phone turned like a steering wheel.
 * `screenAngle` is the screen's rotation: 0 upright, 90 with the top of the phone on the left,
 * 180 upside down, 270 with the top on the right. Turning right drops the right edge of the screen,
 * so steering follows how far the screen's right-hand direction has dipped below level.
 */
export function tiltToSteer(up: Up, screenAngle: number): number {
  const a = normalAngle(screenAngle) * RAD;
  // the screen's right in phone axes is (cos a, -sin a); how far up it points, flipped
  const dip = Math.max(-1, Math.min(1, up.y * Math.sin(a) - up.x * Math.cos(a)));
  // the wheel angle in the screen's own plane, so leaning the screen back doesn't dull the steering;
  // lying almost flat there's no plane to speak of, and the plain dip is steadier
  const inPlane = Math.hypot(up.x, up.y);
  const deg = (inPlane < FLAT ? Math.asin(dip) : Math.asin(Math.max(-1, Math.min(1, dip / inPlane)))) / RAD;
  const past = Math.max(0, Math.abs(deg) - DEAD_ZONE_DEG) * Math.sign(deg);
  return Math.max(-1, Math.min(1, past / (FULL_LOCK_DEG - DEAD_ZONE_DEG)));
}

type PermissionAsker = { requestPermission?: () => Promise<"granted" | "denied"> };

/**
 * iOS only hands out the phone's orientation after asking, and only from a tap: call this
 * straight from the tap's handler, before any other await. Elsewhere it is just there.
 */
export async function askTiltPermission(): Promise<boolean> {
  if (typeof window === "undefined") return false;
  const orientation = globalThis.DeviceOrientationEvent as unknown as PermissionAsker | undefined;
  const motion = globalThis.DeviceMotionEvent as unknown as PermissionAsker | undefined;
  const ask = orientation?.requestPermission ?? motion?.requestPermission;
  if (!ask) return typeof DeviceOrientationEvent !== "undefined";
  try {
    return (await ask.call(orientation?.requestPermission ? orientation : motion)) === "granted";
  } catch {
    return false;
  }
}

function screenAngle(): number {
  const legacy = (window as unknown as { orientation?: number }).orientation;
  if (typeof legacy === "number") return legacy;
  return screen.orientation?.angle ?? 0;
}

/** While `on`, keeps `steerRef` at the latest tilt steering (smoothed a little) for the drive loop to read. */
export function useTiltSteer(on: boolean, steerRef: RefObject<number>): void {
  useEffect(() => {
    steerRef.current = 0;
    if (!on) return;
    const onTilt = (e: DeviceOrientationEvent) => {
      if (e.beta == null || e.gamma == null) return;
      const up = upFromOrientation(e.beta, e.gamma);
      const target = tiltToSteer(up, landscapeAngle(up, screenAngle()));
      steerRef.current += (target - steerRef.current) * SMOOTHING;
    };
    // after a reload iOS wants asking again, and only from a tap: pointerdown doesn't count, the lift does
    // asked once, on the first lift of a finger: not again on every tap after a yes or a no
    const retry = () => {
      window.removeEventListener("touchend", retry);
      void askTiltPermission();
    };
    window.addEventListener("deviceorientation", onTilt);
    window.addEventListener("touchend", retry);
    return () => {
      window.removeEventListener("deviceorientation", onTilt);
      window.removeEventListener("touchend", retry);
      steerRef.current = 0;
    };
  }, [on, steerRef]);
}
