import versions from "./versions.json";

type Kind = "model" | "card" | "sounds";

const byId = new Map<string, Partial<Record<Kind, string>>>(Object.entries(versions));

const VEHICLE_FILE = /^\/vehicles\/([^/?#]+)\/(?:(model)\.glb|(card)\.webp|(sounds)\/[^?#]+)$/;

/**
 * The address of a vehicle's model, card picture or sound with its content version added, so a
 * replaced file isn't served from an old cache. Any other address comes back unchanged.
 * The versions are written by scripts/asset-versions.mjs.
 */
export function versioned(url: string): string {
  const match = VEHICLE_FILE.exec(url);
  if (!match) return url;
  const kind = (match[2] ?? match[3] ?? match[4]) as Kind;
  const version = byId.get(match[1])?.[kind];
  return version ? `${url}?v=${version}` : url;
}
