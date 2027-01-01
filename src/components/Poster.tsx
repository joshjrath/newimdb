"use client";
import { useState } from "react";
import { posterSrc } from "@/lib/client/api";

/**
 * Up to two initials for posters too small to show the title: "Starfall Tides" → "ST",
 * "Starfall Tides: Red Harbor" → "SR" (main title + subtitle, so a series' entries differ).
 */
function monogram(title: string) {
  const initials = (part: string) =>
    part.split(/\s+/).map((w) => w.replace(/^[^\p{L}\p{N}]+/u, "")).filter((w) => w && !/^(the|a|an|of|and)$/i.test(w)).map((w) => [...w][0]);
  const [main, sub] = title.replace(/\s*[([].*$/, "").split(/\s*[:–—]\s*|\s+-\s+/);
  const a = initials(main ?? ""), b = initials(sub ?? "");
  const out = (b.length ? [a[0], b[0]] : a.slice(0, 2)).filter(Boolean).join("");
  return (out || [...title.trim()][0] || "?").toUpperCase();
}

export function Poster({ url, title, contain, priority }: { url: string | null; title: string; contain?: boolean; priority?: boolean }) {
  const [failed, setFailed] = useState(false);
  const src = posterSrc(url);
  return (
    <div className={`poster${contain ? " contain" : ""}`}>
      {src && !failed ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt={`Poster for ${title}`} loading={priority ? "eager" : "lazy"} decoding="async" onError={() => setFailed(true)} />
      ) : (
        <div className="poster-fallback" aria-label={`${title} (no poster)`}>
          <span className="pf-full">{title}</span>
          <span className="pf-mono" aria-hidden="true">{monogram(title)}</span>
        </div>
      )}
    </div>
  );
}
