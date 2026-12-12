"use client";
import { useState } from "react";
import { ACCENTS, MILESTONES, driveSummary, totalKm, type Drive, type Journey } from "../../lib/cruise/journey";

export function DriveSummary({ drive, onLeave }: { drive: Drive; onLeave?: () => void }) {
  const [copied, setCopied] = useState("");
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
    <div className="menu-actions"><button type="button" className="chip" onClick={async () => {
      try { await navigator.clipboard.writeText(`Revheadz · ${driveSummary(drive)}`); setCopied("Copied"); }
      catch { setCopied("Copy unavailable. Your drive is saved in Journey."); }
    }}>Share</button>{onLeave && <button type="button" className="chip" onClick={onLeave}>Continue leaving</button>}<span role="status">{copied}</span></div>
  </section>;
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
