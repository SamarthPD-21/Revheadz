import Link from "next/link";
import { CruiseCard } from "../components/CruiseCard";
import { Logo } from "../components/Logo";
import { HeroRev } from "../components/HeroRev";
import { garageList } from "../lib/vehicles/garage";

const FEEDBACK_URL = process.env.NEXT_PUBLIC_FEEDBACK_URL;

/** The cars you can rev at the top of the page, in this order (ones with a downloaded, detailed model). */
const HERO = ["supra_mk4", "skyline_r34", "rx7_fd", "aventador_svj", "honda_s2000", "bugatti_chiron", "mustang_gt", "audi_r8_v10", "flat6_sports", "v12_gt"];

export default function Home() {
  const list = garageList();
  const hero = HERO.map((id) => list.find((v) => v.id === id)).flatMap((v) => (v?.card && v.preview ? [{ ...v, card: v.card, preview: v.preview }] : []))
    .map((v) => ({ ...v, driveHref: `/cruise/${v.id}` }));
  const count = list.length;

  return (
    <div className="relative overflow-hidden">
    <div className="relative mx-auto flex min-h-dvh max-w-6xl flex-col px-4 py-6 sm:py-8">
      <header className="flex items-center justify-between">
        <Logo size="md" />
        <Link href="/credits" className="text-sm text-zinc-400 hover:text-zinc-100">
          Credits
        </Link>
      </header>

      <section className="hero mt-8 sm:mt-14">
        <div className="hero-copy">
          <h1 className="display text-5xl text-zinc-50 sm:text-7xl">Hear the real thing</h1>
          <p className="hero-intro mt-3 max-w-md text-lg text-zinc-400 sm:mt-5">
            <span>A driving game in your browser, built on real engine recordings.</span>
            <span>Cruise endless roads, or race a friend down the strip.</span>
          </p>
          <nav className="hero-links" aria-label="Ways to play">
            <Link href="/cruise" className="hero-link hero-link-cruise">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/home/cruise.webp" alt="" width={96} height={54} decoding="async" />
              <span>Cruise</span>
            </Link>
            <Link href="/playground" className="hero-link">
              <span>Playground</span>
            </Link>
            <Link href="/drag" className="hero-link">
              <span>Drag</span>
            </Link>
            <Link href="/playground" className="hero-link hero-link-all">
              <span>Browse all {count}</span>
            </Link>
          </nav>
          <p className="hero-quiet mt-3 text-sm text-zinc-500">No installation. No account.</p>
        </div>
        {hero.length > 0 && <HeroRev cars={hero} />}
      </section>

      <section className="modes mt-16 sm:mt-24" aria-label="Modes">
        <CruiseCard>
          <div className="mode-copy">
            <h2 className="display">Cruise</h2>
            <p>Explore endless mountain roads through changing weather, day and night. Take the wheel or let autopilot drive.</p>
            <span className="mode-arrow" aria-hidden="true">→</span>
          </div>
        </CruiseCard>

        <Link href="/playground" className="mode-card mode-playground">
          <div className="mode-media">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/home/playground.webp" alt="" width={1200} height={720} className="mode-shot" loading="lazy" decoding="async" />
          </div>
          <div className="mode-copy">
            <h2 className="display">Playground</h2>
            <p>Pick any car, chase the redline and perfect your shifts on the test strip.</p>
            <span className="mode-arrow" aria-hidden="true">→</span>
          </div>
        </Link>

        <Link href="/drag" className="mode-card mode-drag">
          <div className="mode-media">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/home/drag.webp" alt="" width={1200} height={720} className="mode-shot" loading="lazy" decoding="async" />
          </div>
          <div className="mode-copy">
            <h2 className="display">Drag racing</h2>
            <p>Race a friend or the CPU in matched classes. Nail the launch and every shift over a quarter mile.</p>
            <span className="mode-arrow" aria-hidden="true">→</span>
          </div>
        </Link>
      </section>

      <footer className="mt-auto flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-[#1c1c22] pt-6 text-sm text-zinc-500 sm:mt-20">
        <Link href="/credits" className="hover:text-zinc-200">
          Sound and model credits
        </Link>
        {FEEDBACK_URL && (
          <a href={FEEDBACK_URL} className="hover:text-zinc-200" target="_blank" rel="noreferrer">
            Send feedback
          </a>
        )}
        <span className="text-xs text-zinc-600">Not affiliated with any manufacturer.</span>
      </footer>
    </div>
    </div>
  );
}
