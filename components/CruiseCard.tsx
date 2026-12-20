"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";

export function CruiseCard({ children }: { children: ReactNode }) {
  const card = useRef<HTMLAnchorElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const wantsPlayback = useRef(false);
  const [sources, setSources] = useState(false);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    const link = card.current!;
    const clip = video.current!;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    const pointer = matchMedia("(hover: hover) and (pointer: fine)");
    let hovered = false;
    let focused = false;
    let visible = false;
    let wanted = false;
    const sync = () => {
      const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;
      const next = !reduced.matches && !document.hidden && (pointer.matches ? hovered || focused : visible && !saveData);
      if (next === wanted) return;
      wanted = next;
      wantsPlayback.current = next;
      if (wanted) {
        setSources(true);
        clip.currentTime = 0;
        if (clip.querySelector("source")) void clip.play().catch(() => setPlaying(false));
      } else {
        setPlaying(false);
        clip.pause();
      }
    };
    const enter = () => { hovered = true; sync(); };
    const leave = () => { hovered = false; sync(); };
    const focus = () => { focused = link.matches(":focus-visible"); sync(); };
    const blur = (event: FocusEvent) => {
      if (!link.contains(event.relatedTarget as Node | null)) { focused = false; sync(); }
    };
    const ready = () => { if (wanted) void clip.play().catch(() => setPlaying(false)); };
    const started = () => { if (wanted) setPlaying(true); else clip.pause(); };
    const observer = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting && entry.intersectionRatio >= 0.65; sync(); }, { threshold: [0, 0.65] });
    observer.observe(link);
    link.addEventListener("pointerenter", enter);
    link.addEventListener("pointerleave", leave);
    link.addEventListener("focusin", focus);
    link.addEventListener("focusout", blur);
    clip.addEventListener("loadeddata", ready);
    clip.addEventListener("playing", started);
    reduced.addEventListener("change", sync);
    pointer.addEventListener("change", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      observer.disconnect();
      link.removeEventListener("pointerenter", enter);
      link.removeEventListener("pointerleave", leave);
      link.removeEventListener("focusin", focus);
      link.removeEventListener("focusout", blur);
      clip.removeEventListener("loadeddata", ready);
      clip.removeEventListener("playing", started);
      reduced.removeEventListener("change", sync);
      pointer.removeEventListener("change", sync);
      document.removeEventListener("visibilitychange", sync);
      clip.pause();
    };
  }, []);

  useEffect(() => {
    if (sources && video.current) {
      video.current.load();
      if (wantsPlayback.current) void video.current.play().catch(() => setPlaying(false));
    }
  }, [sources]);

  return (
    <Link ref={card} href="/cruise" className="mode-card mode-cruise" data-playing={playing || undefined}>
      <div className="mode-media">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/home/cruise.webp" alt="" width={1600} height={900} className="mode-shot" decoding="async" />
        <video ref={video} className="mode-cruise-video" preload="none" muted loop playsInline poster={sources ? "/home/cruise.webp" : undefined} aria-hidden="true">
          {sources && <><source src="/home/cruise.webm" type="video/webm" /><source src="/home/cruise.mp4" type="video/mp4" /></>}
        </video>
      </div>
      {children}
    </Link>
  );
}
