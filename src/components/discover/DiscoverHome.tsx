"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/client/api";
import { DiscoverCard } from "./DiscoverCard";
import type { DiscoverHome as Home } from "@/lib/repo/discover";

/** Recommended → Anime: rows built from your taste and the local catalogue. */
export function DiscoverHome({ home }: { home: Home }) {
  const router = useRouter();
  const [cat, setCat] = useState(home.catalog);
  // while the catalogue builds, check in and refresh the rows when it's done
  useEffect(() => {
    if (!cat.running) return;
    const t = setInterval(async () => {
      const s = await api<typeof cat & { size: number }>("/api/discover/catalog").catch(() => null);
      if (!s) return;
      setCat({ size: s.size, running: s.running, step: s.step, done: s.done, total: s.total });
      if (!s.running) router.refresh();
    }, 4000);
    return () => clearInterval(t);
  }, [cat.running, router]);
  const start = async () => {
    const s = await api<typeof cat & { size: number }>("/api/discover/catalog", { method: "POST" });
    setCat({ size: s.size, running: true, step: s.step, done: s.done, total: s.total });
  };

  if (cat.size === 0)
    return (
      <div className="panel dh-empty">
        <h2>Building your anime catalogue</h2>
        <p>Discover reads from a local copy of AniList&apos;s anime (with every title&apos;s detailed tags), so matches come from what a show is actually about. The first build takes about five minutes and then refreshes weekly.</p>
        {cat.running ? (
          <>
            <div className="dh-bar"><i style={{ width: `${cat.total ? Math.round((cat.done / cat.total) * 100) : 4}%` }} /></div>
            <p className="hint">{cat.step}{cat.total ? ` · ${cat.done} of ${cat.total}` : ""}</p>
          </>
        ) : (
          <button type="button" className="btn primary" onClick={start}>Build it now</button>
        )}
      </div>
    );

  return (
    <div className="dh">
      <section className="dh-taste panel">
        <div>
          <span className="label">Your anime taste</span>
          <p>
            Learned from {home.taste.examples} anime you&apos;ve rated or dropped (your average: {home.taste.mean.toFixed(1)}★).
            {home.taste.loves.length > 0 && <> You rate highest: <b>{home.taste.loves.join(", ")}</b>.</>}
            {home.taste.avoids.length > 0 && <> Less your thing: {home.taste.avoids.join(", ")}.</>}
          </p>
        </div>
        <Link className="btn" href="/discover/anime">Browse all anime →</Link>
      </section>
      {home.taste.examples < 5 && <p className="hint">Rate a few more anime (or episodes) and these get sharper.</p>}
      {home.rows.map((r) => (
        <section key={r.key} className="dh-row" aria-labelledby={`dh-${r.key}`}>
          <header>
            <h2 id={`dh-${r.key}`}>{r.title}</h2>
            {r.sub && <span className="hint">{r.sub}</span>}
          </header>
          <div className="dh-strip">
            {r.cards.map((c) => (
              <DiscoverCard key={c.id} c={c} extra={c.follows ? `After ${c.follows.title}` : undefined} />
            ))}
          </div>
        </section>
      ))}
      {cat.running && <p className="hint">Refreshing the catalogue: {cat.step}…</p>}
    </div>
  );
}
