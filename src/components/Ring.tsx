/** A progress ring with the number in the middle. */
export function Ring({ pct, label }: { pct: number | null; label: string }) {
  const r = 46;
  const c = 2 * Math.PI * r;
  return (
    <div className="ring" role="img" aria-label={`${label}: ${pct ?? 0}%`}>
      <svg viewBox="0 0 110 110" aria-hidden="true">
        <circle cx="55" cy="55" r={r} className="ring-track" />
        <circle cx="55" cy="55" r={r} className="ring-fill" strokeDasharray={`${((pct ?? 0) / 100) * c} ${c}`} transform="rotate(-90 55 55)" />
      </svg>
      <div className="ring-v">
        <b>{pct != null ? `${pct}%` : "–"}</b>
        <span>{label}</span>
      </div>
    </div>
  );
}
