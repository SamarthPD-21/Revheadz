import type { Metadata } from "next";
import Link from "next/link";
import credits from "../../credits.json";
import models from "../../model-credits.json";
import environment from "../../environment-credits.json";
import { Logo } from "../../components/Logo";

const soundsByVehicle = credits.reduce((groups, entry) => {
  const entries = groups.get(entry.vehicle) ?? [];
  entries.push(entry);
  groups.set(entry.vehicle, entries);
  return groups;
}, new Map<string, typeof credits>());

export const metadata: Metadata = { title: "Sound, model and scenery credits", description: "Sources, authors and licenses for vehicle models and engine sounds in Revheadz." };

export default function Credits() {
  return (
    <main className="credits-page mx-auto min-h-dvh max-w-3xl px-4 py-10">
      <Link href="/" aria-label="Back to home" className="inline-block transition hover:brightness-110">
        <Logo size="md" />
      </Link>
      <h1 className="mt-8">Sound, model and scenery credits</h1>
      <nav aria-label="Credits sections" className="credits-nav mt-6">
        <a href="#vehicle-models">Vehicle models</a>
        <a href="#scenery-textures">Scenery textures</a>
        <a href="#engine-sounds">Engine sounds</a>
      </nav>
      <section id="vehicle-models" className="mt-8 scroll-mt-6">
        <h2>Vehicle models</h2>
        <p className="credits-secondary mt-2">These models were adapted for the game in Blender and compressed for the web.</p>
        <ul className="mt-4 space-y-3">
          {models.map((model) => (
            <li key={model.vehicle}>
              <h3>{model.vehicle}</h3>
              <p className="credits-metadata mt-1">
                <a className="underline" href={model.url}>{model.title}</a> by{" "}
                <a className="underline" href={model.profile}>{model.author}</a>
                {" · "}<a className="underline" href={model.licenseUrl ?? "https://creativecommons.org/licenses/by/4.0/"}>{model.license}</a>
              </p>
            </li>
          ))}
        </ul>
      </section>
      <section id="scenery-textures" className="mt-8 scroll-mt-6">
        <h2>Scenery textures</h2>
        <p className="credits-secondary mt-2">Ground textures from Poly Haven, resized and compressed for the web.</p>
        <ul className="mt-4 space-y-3">
          {environment.map((asset) => (
            <li key={asset.files} className="credits-metadata">
              <a className="underline" href={asset.source}>{asset.title}</a> by {asset.author}
              {" · "}<a className="underline" href={asset.licenseUrl}>{asset.license}</a>
            </li>
          ))}
        </ul>
      </section>
      <section id="engine-sounds" className="mt-8 scroll-mt-6">
        <h2>Engine sounds</h2>
        <p className="credits-secondary mt-2">Engine sounds come from Sonniss GDC bundle recordings, YouTube videos (personal use, credited to each channel) and the original engine model. Not affiliated with any manufacturer.</p>
        <div className="credits-sounds mt-6">
          {[...soundsByVehicle].map(([vehicle, entries]) => (
            <details key={vehicle} className="credits-sound-group">
              <summary>{vehicle} <span className="credits-secondary">({entries.length} {entries.length === 1 ? "source" : "sources"})</span></summary>
              {entries.map((entry, index) => (
                <dl key={`${vehicle}-${index}`} className="credits-source-list credits-metadata">
                  <dt>Files</dt><dd>{entry.files}</dd>
                  <dt>Author</dt><dd>{entry.author}</dd>
                  <dt>Source</dt>
                  <dd>{/^https?:/.test(entry.source) ? <a className="underline" href={entry.source}>{entry.source}</a> : entry.source}</dd>
                  <dt>License</dt><dd>{entry.license}</dd>
                </dl>
              ))}
            </details>
          ))}
        </div>
      </section>
    </main>
  );
}
