import Link from "next/link";
import { CruiseCard } from "../components/CruiseCard";
import { Logo } from "../components/Logo";
import { HeroRev } from "../components/HeroRev";
import { Parade } from "../components/Parade";
import { Silhouette } from "../components/Silhouette";
import { garageList } from "../lib/vehicles/garage";

const FEEDBACK_URL = process.env.NEXT_PUBLIC_FEEDBACK_URL;

/** Cars shown drifting across the Playground card (first that exist, in this order). */
const SHOWCASE = ["supra_mk4", "ferrari_f40", "skyline_r34", "lexus_lfa", "porsche_gt3rs", "mustang_gt", "rx7_fd", "gp_racer"];

/** The cars you can rev at the top of the page, in this order (ones with a downloaded, detailed model). */
const HERO = ["supra_mk4", "skyline_r34", "rx7_fd", "aventador_svj", "honda_s2000", "bugatti_chiron", "mustang_gt", "audi_r8_v10", "flat6_sports", "v12_gt"];

export default function Home() {
  const list = garageList();
  const showcase = SHOWCASE.map((id) => list.find((v) => v.id === id)).filter((v) => v !== undefined);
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
          <div className="mode-cruise-text">
            <h2 className="display text-4xl text-white sm:text-5xl">Cruise</h2>
            <p className="mt-2 max-w-md text-zinc-200">
              A 3D road that keeps going through hills, forest and mountains. Day turns to night, weather comes and goes, and there&apos;s an
              autopilot if you just want to listen.
            </p>
          </div>
        </CruiseCard>

        <Link href="/playground" className="mode-card">
          <h2 className="display text-4xl text-white">Playground</h2>
          <p className="mt-2 max-w-sm text-sm text-zinc-400">Pick any car and drive it up and down the strip. Rev it, shift it, hit the limiter.</p>
          <div className="mode-parade relative mt-auto pt-6" aria-hidden>
            <Parade>
              {[...showcase, ...showcase].map((v, i) => (
                <div key={`${v.id}-${i}`} className="shrink-0 pr-6">
                  <div className="w-36 sm:w-44">
                    {v.card ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={v.card} alt="" loading="lazy" className="h-16 w-full object-contain" />
                    ) : (
                      <Silhouette kind={v.silhouette} accent="#a1a1aa" className="h-14 w-full" />
                    )}
                  </div>
                </div>
              ))}
            </Parade>
          </div>
        </Link>

        <Link href="/drag" className="mode-card">
          <h2 className="display text-4xl text-white">Drag racing</h2>
          <p className="mt-2 max-w-sm text-sm text-zinc-400">
            Quarter mile against a friend or the CPU. Cars are matched by class, so it comes down to your launch and shifts.
          </p>
          <div className="mt-auto flex justify-center gap-2.5 pt-8" aria-hidden>
            {["#facc15", "#facc15", "#facc15", "#22c55e"].map((c, i) => (
              <span key={i} className="tree-light" style={{ "--c": c, animationDelay: `${i * 0.45}s` } as React.CSSProperties} />
            ))}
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
