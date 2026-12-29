"use client";

import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/client/api";
import { useToast } from "../Toasts";
import { Poster } from "../Poster";
import type { Card } from "@/lib/repo/discover";
import { formatLabel } from "@/lib/domain/discoverText";


/** A catalogue title: poster, how well it fits you, and quick add / not for me. */
export function DiscoverCard({ c, why = true, extra }: { c: Card; why?: boolean; extra?: string }) {
  const router = useRouter();
  const toast = useToast();
  const [gone, setGone] = useState(false);
  const [added, setAdded] = useState<string | null>(c.mine?.href ?? null);
  const [busy, setBusy] = useState(false);
  if (gone) return null;
  const add = async () => {
    setBusy(true);
    try {
      const r = await api<{ href: string; folded: boolean }>(`/api/discover/${c.id}/add${c.follows ? `?into=${c.follows.mediaId}` : ""}`, { method: "POST" });
      setAdded(r.href);
      toast.push("ok", r.folded ? `Added to ${c.follows?.title ?? "your series"} as the next part` : `${c.title} is on your Plan to watch`);
      router.refresh();
    } catch (e) {
      toast.push("error", (e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const dismiss = async () => {
    setGone(true);
    await api(`/api/discover/${c.id}/dismiss`, { method: "POST" }).catch(() => {});
    toast.push("info", `Won't suggest ${c.title} again`, {
      label: "Undo",
      run: () => {
        setGone(false);
        void api(`/api/discover/${c.id}/dismiss`, { method: "DELETE" });
      },
    });
  };
  return (
    <article className="dc">
      <Link href={`/discover/anime/${c.id}`} className="dc-poster" draggable={false}>
        <Poster url={c.cover} title={c.title} />
        {!c.mine && <span className="dc-match" title="How well it fits your taste">{c.match}%</span>}
        {c.mine && <span className="dc-mine">In your list</span>}
      </Link>
      {!c.mine && !added && (
        <div className="dc-acts">
          <button type="button" onClick={add} disabled={busy} title={c.follows ? `Add to ${c.follows.title}` : "Plan to watch"}>{busy ? "…" : "+ Plan"}</button>
          <button type="button" onClick={dismiss} title="Not for me" aria-label={`Not for me: ${c.title}`}>✕</button>
        </div>
      )}
      <Link href={`/discover/anime/${c.id}`} className="dc-title">{c.title}</Link>
      <span className="dc-meta">
        {[c.year, formatLabel(c.format), c.episodes && c.format !== "MOVIE" ? `${c.episodes} ep` : null].filter(Boolean).join(" · ")}
        {c.score != null && <> · <b className="dc-score">{c.score}%</b></>}
      </span>
      {extra && <span className="dc-why">{extra}</span>}
      {why && !extra && (c.fans.length > 0 ? <span className="dc-why">Fans of {c.fans[0]} love it</span> : c.why.length > 0 ? <span className="dc-why">{c.why.slice(0, 3).join(" · ")}</span> : null)}
      {added && !c.mine && <Link className="dc-why ok" href={added}>✓ Added</Link>}
    </article>
  );
}
