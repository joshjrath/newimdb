"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Poster } from "@/components/Poster";
import { eco } from "@/lib/client/eco";
import type { Candidate, PlayCard, Pool } from "@/lib/s5/play/entities";

/** Artwork for a draft pick / entrant. Withheld (spoiler) cards show a lock, never a name or image. */
export function CardArt({ card, className = "" }: { card: PlayCard; className?: string }) {
  if (card.withheld)
    return (
      <div className={`pl-art pl-hidden ${className}`} aria-label="Hidden by the Spoiler Shield">
        <span aria-hidden="true">🔒</span>
      </div>
    );
  return (
    <div className={`pl-art ${className}`}>
      <Poster url={card.imageUrl} title={card.title} />
    </div>
  );
}

export const ENTITY_LABEL: Record<PlayCard["entity"], string> = { media: "Title", character: "Character", franchise: "Franchise", faction: "Faction", custom: "Custom" };

/** Arena sub-navigation (Arena · Drafts · Tournaments · Matchups). */
export function PlayNav({ at }: { at: "arena" | "drafts" | "tournaments" | "matchups" }) {
  const items = [
    { key: "arena", href: "/arena", label: "Head-to-head" },
    { key: "drafts", href: "/arena/drafts", label: "Drafts" },
    { key: "tournaments", href: "/arena/tournaments", label: "Tournaments" },
    { key: "matchups", href: "/arena/matchups", label: "Matchups" },
  ];
  return (
    <nav className="seg pl-nav" aria-label="Arena">
      {items.map((i) => (
        <Link key={i.key} href={i.href} aria-current={at === i.key ? "page" : undefined}>
          {i.label}
        </Link>
      ))}
    </nav>
  );
}

/** Shown when the page is in the explicit spoiler view (?spoilers=1). */
export function SpoilerBanner({ reveal, href }: { reveal: boolean; href: string }) {
  if (!reveal) return null;
  return (
    <p className="pl-spoil" role="status">
      Showing spoilers: characters and story points beyond where you&apos;ve got to are visible. <Link href={href}>Hide them again</Link>
    </p>
  );
}

/**
 * Search your library for picks/entrants. Results come from the server already spoiler-checked.
 * `fetcher` lets a draft search only what it can still pick.
 */
export function useCandidateSearch(fetcher: (q: string) => Promise<Candidate[]>, deps: unknown[] = []) {
  const [q, setQ] = useState("");
  const [items, setItems] = useState<Candidate[]>([]);
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);
  const run = useCallback(
    async (term: string) => {
      const n = ++seq.current;
      setLoading(true);
      try {
        const r = await fetcher(term);
        if (n === seq.current) setItems(r);
      } catch {
        if (n === seq.current) setItems([]);
      } finally {
        if (n === seq.current) setLoading(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    deps,
  );
  useEffect(() => {
    const t = setTimeout(() => void run(q), q ? 180 : 0);
    return () => clearTimeout(t);
  }, [q, run]);
  return { q, setQ, items, loading, refresh: () => run(q) };
}

export const searchPool = (pool: Pool, q: string, reveal: boolean) => eco<Candidate[]>("play.search", { pool, q, ...(reveal ? { reveal: true } : {}) });

/** A grid of candidate tiles. */
export function CandidateGrid({ items, onPick, disabled, label = "Pick" }: { items: Candidate[]; onPick: (c: Candidate) => void; disabled?: boolean; label?: string }) {
  return (
    <ul className="pl-cands" role="list">
      {items.map((c) => (
        <li key={`${c.entity}:${c.entityId}`}>
          <button type="button" className="pl-cand" onClick={() => onPick(c)} disabled={disabled} aria-label={`${label} ${c.title}`}>
            <CardArt card={c} />
            <span className="pl-cand-t">{c.title}</span>
            <span className="pl-cand-s">{c.subtitle ?? ENTITY_LABEL[c.entity]}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export const when = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "");
