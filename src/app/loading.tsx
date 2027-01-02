import { Shell } from "@/components/Shell";

/**
 * Shown the moment you click a link (Next prefetches it), while the page renders on the server.
 * The rail and top bar are the real ones, so the click answers at once; the placeholder only
 * fades in if the page takes longer than a moment, so quick pages never flash a skeleton.
 */
export default function Loading() {
  return (
    <Shell>
      <div className="page-loading" role="status" aria-live="polite">
        <span className="sr-only">Loading…</span>
        <div className="pl-bar pl-title" />
        <div className="pl-bar pl-line" />
        <div className="pl-grid">
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="pl-card" />
          ))}
        </div>
      </div>
    </Shell>
  );
}
