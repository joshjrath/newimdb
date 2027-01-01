"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { eco } from "@/lib/client/eco";
import { posterSrc } from "@/lib/client/api";
import { TitlePicker } from "@/components/eco/social/TitlePicker";
import type { SubjectCard } from "@/lib/s4/contracts";
import type { CharacterListItem } from "@/lib/s4/depth/characters";

/** A subject (title, character, moment…) as a compact row. Withheld ones show no details. */
export function SubjectChip({ card, size = "m", children }: { card: SubjectCard; size?: "s" | "m"; children?: React.ReactNode }) {
  const img = card.imageUrl ? posterSrc(card.imageUrl) : null;
  const body = (
    <>
      <span className={`dp-thumb ${size}`} aria-hidden="true">
        {img && !card.withheld ? <img src={img} alt="" loading="lazy" decoding="async" /> : <span className="dp-thumb-ph">{card.withheld ? "?" : card.title.slice(0, 1)}</span>}
      </span>
      <span className="dp-chip-text">
        <span className="dp-chip-title">{card.title}</span>
        {card.subtitle && <span className="dp-chip-sub">{card.subtitle}</span>}
        {card.withheld && <span className="dp-chip-sub">Hidden by the Spoiler Shield</span>}
      </span>
    </>
  );
  return (
    <div className={`dp-chip ${card.withheld ? "withheld" : ""}`}>
      {card.href && !card.withheld ? <Link href={card.href} className="dp-chip-link">{body}</Link> : <span className="dp-chip-link">{body}</span>}
      {children && <span className="dp-chip-actions">{children}</span>}
    </div>
  );
}

/** Search your characters (only ones you may see). */
export function CharacterPicker({ onPick, label = "Find a character", exclude }: { onPick: (c: { id: number; name: string }) => void; label?: string; exclude?: Set<number> }) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<CharacterListItem[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    const term = q.trim();
    if (term.length < 1) return setHits([]);
    let live = true;
    timer.current = setTimeout(() => {
      eco<{ items: CharacterListItem[] }>("character.list", { q: term }).then((r) => live && setHits(r.items.slice(0, 8)), () => {});
    }, 200);
    return () => {
      live = false;
    };
  }, [q]);
  const shown = hits.filter((h) => !exclude?.has(h.id));
  return (
    <div className="tpick">
      <label className="field">
        <span>{label}</span>
        <input className="input" type="search" value={q} placeholder="Name or alias" onChange={(e) => setQ(e.target.value)} />
      </label>
      {shown.length > 0 && (
        <ul className="dp-picks" role="listbox" aria-label="Characters">
          {shown.map((h) => (
            <li key={h.id}>
              <button type="button" className="dp-pick" onClick={() => (onPick({ id: h.id, name: h.name }), setQ(""), setHits([]))}>
                <strong>{h.name}</strong>
                {h.versionLabel && <span className="pill">{h.versionLabel}</span>}
                <span className="muted">{h.titles.map((t) => t.title).slice(0, 2).join(", ")}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Pick a title or a character. */
export function SubjectPicker({ subjects, onPick }: { subjects: ("media" | "character")[]; onPick: (s: { subject: "media" | "character"; id: number; title: string }) => void }) {
  const [which, setWhich] = useState(subjects[0]);
  return (
    <div className="stack tight">
      {subjects.length > 1 && (
        <div className="chips" role="group" aria-label="What to add">
          {subjects.map((s) => (
            <button key={s} type="button" className="chip" aria-pressed={which === s} onClick={() => setWhich(s)}>{s === "media" ? "Title" : "Character"}</button>
          ))}
        </div>
      )}
      {which === "media" ? <TitlePicker onPick={(t) => onPick({ subject: "media", id: t.id, title: t.title })} label="Find a title" /> : <CharacterPicker onPick={(c) => onPick({ subject: "character", id: c.id, title: c.name })} />}
    </div>
  );
}

/** "4.5★" or an honest dash. */
export const stars = (v: number | null | undefined) => (v == null ? "—" : `${v}★`);
