"use client";
import { useState, useSyncExternalStore } from "react";
import { ACCENTS, MILESTONES, driveSummary, totalKm, type Drive, type Journey } from "../../lib/cruise/journey";
import { copyText, shareOrCopy, type ShareResult } from "../../lib/ui/share";

export function DriveSummary({ drive, onLeave }: { drive: Drive; onLeave?: () => void }) {
  const summary = `Revheadz · ${driveSummary(drive)}`;
  return <section className="journey-summary" aria-label="Drive summary">
    <small>A little further from the everyday</small>
    <h3>Your drive · {(drive.metres / 1000).toFixed(1)} km</h3>
    <dl className="journey-stats">
      <div><dt>Time moving</dt><dd>{Math.floor(drive.seconds / 3600)}h {Math.floor(drive.seconds / 60) % 60}m</dd></div>
      <div><dt>Average</dt><dd>{drive.seconds ? Math.round(drive.metres / drive.seconds * 3.6) : 0} km/h</dd></div>
      <div><dt>Top speed</dt><dd>{Math.round(drive.topKmh)} km/h</dd></div>
      <div><dt>Places passed</dt><dd>{drive.places.length}</dd></div>
      <div><dt>Best flow</dt><dd>{Math.floor(drive.bestFlow)}s</dd></div>
    </dl>
    <SummaryShare key={summary} summary={summary} onLeave={onLeave} />
  </section>;
}

const subscribe = () => () => {};

function SummaryShare({ summary, onLeave }: { summary: string; onLeave?: () => void }) {
  const [result, setResult] = useState<ShareResult | null>(null);
  const [pending, setPending] = useState(false);
  const [fallback, setFallback] = useState<"text" | "copy" | null>(null);
  const nativeShare = useSyncExternalStore(subscribe, () => typeof navigator.share === "function", () => true);

  const sendSummary = async (copyOnly: boolean) => {
    if (pending) return;
    setPending(true);
    setResult(null);
    const outcome = copyOnly ? await copyText(summary) : await shareOrCopy({ text: summary }, summary);
    setResult(outcome);
    setPending(false);
    if (outcome.status === "failed" && outcome.method === "share") setFallback("copy");
    else if (outcome.status === "failed" || outcome.status === "unavailable") setFallback((previous) => previous ?? "text");
  };

  let feedback = "";
  if (result?.status === "shared") feedback = "Summary shared";
  if (result?.status === "copied") feedback = "Summary copied";
  if (result?.status === "unavailable") feedback = "Clipboard unavailable. Select the summary to copy it manually.";
  if (result?.status === "failed") {
    feedback = result.method === "share" ? "Couldn’t share. Try copying the summary." : "Couldn’t copy. Select the summary to copy it manually.";
  }

  return <>
    <div className="menu-actions">
      <button type="button" className="chip" aria-disabled={pending} onClick={() => void sendSummary(false)}>{nativeShare ? "Share summary" : "Copy summary"}</button>
      {fallback === "copy" && <button type="button" className="chip" aria-disabled={pending} onClick={() => void sendSummary(true)}>Copy summary</button>}
      {onLeave && <button type="button" className="chip" onClick={onLeave}>Continue leaving</button>}
      <span role="status">{feedback}</span>
    </div>
    {fallback && <textarea
      className="mt-2 w-full select-text rounded border border-zinc-700 bg-zinc-950 p-2 text-sm text-zinc-100"
      aria-label="Drive summary text"
      readOnly
      rows={3}
      value={summary}
      onFocus={(event) => event.currentTarget.select()}
    />}
  </>;
}

export function JourneyPanel({ journey, drive, carId, cars = [], current, onAccent }: { journey: Journey; drive: Drive; carId: string; cars?: readonly { id: string; name: string }[]; current: { time: string; weather: string; trip: string; pace: string }; onAccent: (id: string) => void }) {
  const km = totalKm(journey);
  const places = Object.entries(journey.places);
  return <>
    <dl className="journey-stats cruise-menu-live-stats" aria-label="Current road">
      <div><dt>Time</dt><dd>{current.time}</dd></div>
      <div><dt>Weather</dt><dd>{current.weather}</dd></div>
      <div><dt>Trip</dt><dd>{current.trip}</dd></div>
      <div><dt>Easy pace</dt><dd>{current.pace}</dd></div>
    </dl>
    <dl className="journey-stats">
      <div><dt>All cars</dt><dd>{km.toFixed(1)} km</dd></div>
      <div><dt>This car</dt><dd>{(journey.cars[carId] ?? 0).toFixed(1)} km</dd></div>
      <div><dt>Longest drive</dt><dd>{Math.max(journey.longestKm, drive.metres / 1000).toFixed(1)} km</dd></div>
      <div><dt>Collected places</dt><dd>{places.length}</dd></div>
    </dl>
    <details className="menu-more"><summary>Garage distance</summary><dl className="journey-stats">{Object.entries(journey.cars).map(([id, km]) => <div key={id}><dt>{cars.find((car) => car.id === id)?.name ?? id.replaceAll("_", " ")}</dt><dd>{km.toFixed(1)} km</dd></div>)}</dl></details>
    <div className="journey-milestones" aria-label="Distance milestones">{MILESTONES.map((m) => <span key={m} data-earned={km >= m}>{km >= m ? "✓ " : ""}{m} km</span>)}</div>
    <p className="cruise-hint">Find a gentle rhythm near the road’s suggested pace. Flow fades softly; everything you discover stays.</p>
    <p className="cruise-label">HUD colours · best flow {Math.floor(Math.max(journey.bestFlow, drive.bestFlow))}s</p>
    <div className="journey-colours" role="group" aria-label="HUD accent colours">{ACCENTS.map((a) => <button type="button" className="chip" key={a.id} disabled={Math.max(journey.bestFlow, drive.bestFlow) < a.seconds} aria-pressed={journey.accent === a.id} onClick={() => onAccent(a.id)}><i style={{ background: a.color || "currentColor" }} />{a.name}{Math.max(journey.bestFlow, drive.bestFlow) < a.seconds ? ` · ${a.seconds}s flow` : ""}</button>)}</div>
    {places.length > 0 && <details className="menu-more"><summary>Places passed · {places.length}</summary><ul className="journey-places">{places.slice(-40).reverse().map(([id, name]) => <li key={id}>{name}</li>)}</ul></details>}
    {journey.lastDrive && journey.lastDrive !== drive && journey.lastDrive.metres >= 5000 && <details className="menu-more"><summary>Last saved drive</summary><DriveSummary drive={journey.lastDrive} /></details>}
  </>;
}
