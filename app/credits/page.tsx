import type { Metadata } from "next";
import Link from "next/link";
import credits from "../../credits.json";
import models from "../../model-credits.json";
import environment from "../../environment-credits.json";
import { Logo } from "../../components/Logo";

export const metadata: Metadata = { title: "Sound, model and scenery credits", description: "Sources, authors and licenses for vehicle models and engine sounds in Revheadz." };

export default function Credits() {
  return (
    <div className="mx-auto min-h-dvh max-w-3xl px-4 py-10">
      <Link href="/" aria-label="Back to home" className="inline-block transition hover:brightness-110">
        <Logo size="md" />
      </Link>
      <h1 className="mt-8 text-3xl font-bold">Sound, model and scenery credits</h1>
      <h2 className="mt-8 text-2xl font-bold">Vehicle models</h2>
      <p className="mt-2 text-zinc-400">These models were adapted for the game in Blender and compressed for the web.</p>
      <ul className="mt-4 space-y-3">
        {models.map((model) => (
          <li key={model.vehicle}>
            <h3 className="font-semibold">{model.vehicle}</h3>
            <p className="text-sm text-zinc-300">
              <a className="underline" href={model.url}>{model.title}</a> by{" "}
              <a className="underline" href={model.profile}>{model.author}</a>
              {" · "}<a className="underline" href={model.licenseUrl ?? "https://creativecommons.org/licenses/by/4.0/"}>{model.license}</a>
            </p>
          </li>
        ))}
      </ul>
      <h2 className="mt-8 text-2xl font-bold">Scenery textures</h2>
      <p className="mt-2 text-zinc-400">Ground textures from Poly Haven, resized and compressed for the web.</p>
      <ul className="mt-4 space-y-3">
        {environment.map((asset) => (
          <li key={asset.files}>
            <a className="underline" href={asset.source}>{asset.title}</a> by {asset.author}
            {" · "}<a className="underline" href={asset.licenseUrl}>{asset.license}</a>
          </li>
        ))}
      </ul>
      <h2 className="mt-8 text-2xl font-bold">Engine sounds</h2>
      <p className="mt-2 text-zinc-400">Engine sounds come from Sonniss GDC bundle recordings, YouTube videos (personal use, credited to each channel) and the original engine model. Not affiliated with any manufacturer.</p>
      <ul className="mt-6 space-y-4">
        {credits.map((c) => (
          <li key={c.vehicle + c.files} className="rounded-xl border border-white/10 bg-white/5 p-4">
            <h3 className="font-semibold">{c.vehicle}</h3>
            <dl className="mt-2 grid grid-cols-[6rem_1fr] gap-y-1 text-sm text-zinc-300">
              <dt className="text-zinc-500">Files</dt><dd>{c.files}</dd>
              <dt className="text-zinc-500">Author</dt><dd>{c.author}</dd>
              <dt className="text-zinc-500">Source</dt>
              <dd>{/^https?:/.test(c.source) ? <a className="underline" href={c.source}>{c.source}</a> : c.source}</dd>
              <dt className="text-zinc-500">License</dt><dd>{c.license}</dd>
            </dl>
          </li>
        ))}
      </ul>
    </div>
  );
}
