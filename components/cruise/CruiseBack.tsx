import Link from "next/link";

/** Top-left way out of the drive, to the page where a car is chosen. It never fades with the HUD. */
export function CruiseBack() {
  return (
    <Link href="/cruise" className="cruise-back" aria-label="Back to car selection" title="Back to car selection">
      <svg viewBox="0 0 24 24" className="h-6 w-6" aria-hidden>
        <path d="M19 12H5M11 6l-6 6 6 6" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </Link>
  );
}
