"use client";

import Link from "next/link";
import { useState } from "react";
import { api } from "@/lib/client/api";
import type { HomeCard } from "@/lib/repo/home";
import { useToast } from "../Toasts";
import { Poster } from "../Poster";

/**
 * A show you're in the middle of. "Watched" marks the next episode straight from the homepage
 * (shown at once, saved in the background, with Undo on the toast).
 */
export function ContinueCard({ card }: { card: HomeCard }) {
  const toast = useToast();
  const [logged, setLogged] = useState<HomeCard["next"]>(null);
  const [busy, setBusy] = useState(false);
  const p = card.progress;
  const watched = (p?.watched ?? 0) + (logged ? 1 : 0);
  const pct = p && p.total ? Math.min(100, Math.round((watched / p.total) * 100)) : null;

  const mark = async () => {
    const next = card.next;
    if (!next || busy) return;
    setBusy(true);
    setLogged(next);
    try {
      await api(`/api/media/${card.id}/episodes/${next.episodeId}`, { method: "PATCH", body: { state: "watched" } });
      toast.push("ok", `${card.title} ${next.code} watched.`, {
        label: "Undo",
        run: async () => {
          setLogged(null);
          try {
            await api(`/api/media/${card.id}/episodes/${next.episodeId}`, { method: "PATCH", body: { state: "unwatched" } });
          } catch (e) {
            setLogged(next);
            toast.push("error", `Couldn't undo: ${(e as Error).message}`);
          }
        },
      });
    } catch (e) {
      setLogged(null);
      toast.push("error", `Not saved: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <article className="cw-card">
      <Link className="cw-art" href={card.href} aria-label={`${card.title}, ${card.line}`}>
        <Poster url={card.posterUrl} title={card.title} />
      </Link>
      <div className="cw-body">
        <Link className="cw-title" href={card.href}>{card.title}</Link>
        <p className="cw-line">{logged ? `${logged.code} watched` : card.line}</p>
        {pct != null && (
          <div className="meter" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={`${pct}% watched`}>
            <span style={{ transform: `scaleX(${pct / 100})` }} />
          </div>
        )}
        {card.next && !logged && (
          <button type="button" className="btn small cw-log" onClick={mark} disabled={busy}>
            ✓ Watched {card.next.code}
          </button>
        )}
        {logged && (
          <Link className="btn small ghost cw-log" href={card.href}>
            Open episodes
          </Link>
        )}
      </div>
    </article>
  );
}
