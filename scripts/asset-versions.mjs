#!/usr/bin/env node
/**
 * Writes lib/assets/versions.json: a short content hash for each vehicle's model, card picture
 * and sounds. lib/assets/versioned.ts adds it to the file's address, so a replaced file is
 * fetched again although /vehicles/* is cached for a year.
 *
 * Run it after adding, replacing or removing anything in public/vehicles:
 *
 *   node scripts/asset-versions.mjs
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const LENGTH = 10;

/** Plain code unit order: the same on every machine, whatever its language. */
const byText = (/** @type {string} */ a, /** @type {string} */ b) => (a < b ? -1 : a > b ? 1 : 0);

/** @param {string} file */
function fileVersion(file) {
  if (!existsSync(file)) return undefined;
  return createHash("sha256").update(readFileSync(file)).digest("hex").slice(0, LENGTH);
}

/**
 * Every file below `dir`, as sorted paths with "/" separators. Finder's .DS_Store is left out:
 * git ignores it, so it would give one machine a different version.
 * @param {string} dir
 * @returns {string[]}
 */
function filesIn(dir, prefix = "") {
  return readdirSync(path.join(dir, prefix), { withFileTypes: true })
    .flatMap((entry) => {
      const relative = prefix + entry.name;
      if (entry.isDirectory()) return filesIn(dir, `${relative}/`);
      return entry.name === ".DS_Store" ? [] : [relative];
    })
    .sort(byText);
}

/** @param {string} dir */
function folderVersion(dir) {
  if (!existsSync(dir)) return undefined;
  const files = filesIn(dir);
  if (!files.length) return undefined;
  const hash = createHash("sha256");
  for (const file of files) {
    const bytes = readFileSync(path.join(dir, file));
    // the length marks where each file ends, so bytes can't move between files unnoticed
    hash.update(`${file}\0${bytes.length}\0`).update(bytes);
  }
  return hash.digest("hex").slice(0, LENGTH);
}

/**
 * The versions of every folder in `root`/public/vehicles. A missing file has no key.
 * @param {string} root the repo folder
 * @returns {Record<string, { model?: string, card?: string, sounds?: string }>}
 */
export function assetVersions(root) {
  const base = path.join(root, "public", "vehicles");
  /** @type {Record<string, { model?: string, card?: string, sounds?: string }>} */
  const versions = {};
  const ids = readdirSync(base, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort(byText);
  for (const id of ids) {
    const model = fileVersion(path.join(base, id, "model.glb"));
    const card = fileVersion(path.join(base, id, "card.webp"));
    const sounds = folderVersion(path.join(base, id, "sounds"));
    versions[id] = { ...(card && { card }), ...(model && { model }), ...(sounds && { sounds }) };
  }
  return versions;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(import.meta.dirname, "..");
  const versions = assetVersions(root);
  writeFileSync(path.join(root, "lib", "assets", "versions.json"), `${JSON.stringify(versions, null, 2)}\n`);
  console.log(`lib/assets/versions.json: ${Object.keys(versions).length} vehicles`);
}
