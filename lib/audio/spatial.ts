const unit = (value: number): number => Math.min(1, Math.max(0, value));

export function windGain(speedKmh: number, bonnet = false, rain = 0, snow = 0, time = 0): number {
  const speed = unit((Math.abs(speedKmh) - 25) / 235);
  const gust = 0.88 + 0.08 * Math.sin(time * 0.47) + 0.04 * Math.sin(time * 0.19 + 1.2);
  return (0.5 * speed * speed + unit(snow) * 0.025) * (bonnet ? 0.38 : 1) * (1 + unit(rain) * 0.18) * gust;
}

export function windCutoff(speedKmh: number, snow = 0): number {
  return (220 + 2800 * unit(Math.abs(speedKmh) / 280)) * (1 - unit(snow) * 0.35);
}

export function enclosureReverb(overheadDistance: number, wallDistance: number): number {
  const overhead = Number.isFinite(overheadDistance) && overheadDistance > 0 ? 0.65 * unit(1 - overheadDistance / 18) : 0;
  const wall = Number.isFinite(wallDistance) ? 0.32 * unit(1 - wallDistance / 28) : 0;
  return Math.min(0.75, overhead + wall);
}

export function passByGain(speedKmh: number, distance: number): number {
  const close = unit(1 - distance / 7);
  return 0.095 * unit((Math.abs(speedKmh) - 60) / 160) * close * close;
}
