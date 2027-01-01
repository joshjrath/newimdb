"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { eco } from "@/lib/client/eco";
import { useAction } from "@/components/useAction";
import { useToast } from "@/components/Toasts";
import type { SubjectCard } from "@/lib/s4/contracts";
import type { HallEntry } from "@/lib/s4/depth/hall";
import { SubjectChip, SubjectPicker } from "./ui";

/** Your Hall of Fame: reorder with buttons (keyboard and touch friendly), notes, remove with undo. */
export function HallBoard({ categories, defaults }: { categories: { name: string; entries: HallEntry[] }[]; defaults: string[] }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useAction();
  const refresh = () => router.refresh();
  const move = async (cat: string, entries: HallEntry[], i: number, d: -1 | 1) => {
    const ids = entries.map((e) => e.id);
    const j = i + d;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    const r = await run(() => eco<{ before: number[] }>("hall.reorder", { category: cat, ids }));
    if (!r) return;
    refresh();
    toast.push("ok", "Moved.", { label: "Undo", run: () => void eco("hall.reorder", { category: cat, ids: r.before }).then(refresh) });
  };
  if (!categories.length)
    return (
      <div className="panel empty-panel">
        <h2>Your Hall of Fame is empty</h2>
        <p className="muted">Induct the titles, characters and moments you hold highest. Suggestions below come from your records, but only you decide what goes in. Categories to start with: {defaults.slice(0, 5).join(", ")}…</p>
      </div>
    );
  return (
    <div className="stack loose">
      {categories.map((cat) => (
        <section key={cat.name} className="panel dp-section" aria-labelledby={`hc-${cat.name}`}>
          <h2 id={`hc-${cat.name}`}>{cat.name}</h2>
          <ol className="dp-hall">
            {cat.entries.map((e, i) => (
              <li key={e.id}>
                <span className="dp-rank">{i + 1}</span>
                <SubjectChip card={e.card}>
                  <button type="button" className="btn ghost small" disabled={busy || i === 0} aria-label={`Move ${e.card.title} up`} onClick={() => move(cat.name, cat.entries, i, -1)}>↑</button>
                  <button type="button" className="btn ghost small" disabled={busy || i === cat.entries.length - 1} aria-label={`Move ${e.card.title} down`} onClick={() => move(cat.name, cat.entries, i, 1)}>↓</button>
                  <button type="button" className="btn ghost small" aria-label={`Remove ${e.card.title}`} onClick={() => void run(() => eco("hall.remove", { id: e.id }), { ok: "Removed from the Hall of Fame.", onUndone: refresh }).then((x) => x && refresh())}>Remove</button>
                </SubjectChip>
                {e.note && <p className="dp-small muted dp-hall-note">{e.note}</p>}
              </li>
            ))}
          </ol>
        </section>
      ))}
    </div>
  );
}

export function HallAdd({ categories, preset }: { categories: string[]; preset?: { subject: string; id: number; card: SubjectCard | null } }) {
  const [category, setCategory] = useState(categories[0] ?? "All-time favourites");
  const [custom, setCustom] = useState("");
  const [note, setNote] = useState("");
  const [pick, setPick] = useState<{ subject: string; id: number; title: string } | null>(preset?.card ? { subject: preset.subject, id: preset.id, title: preset.card.title } : null);
  const { busy, run } = useAction();
  const router = useRouter();
  const cat = custom.trim() || category;
  return (
    <section className="panel dp-section" aria-labelledby="ha-h">
      <h2 id="ha-h">Induct</h2>
      {pick ? <p>Adding <strong>{pick.title}</strong> <button type="button" className="btn ghost small" onClick={() => setPick(null)}>Change</button></p> : <SubjectPicker subjects={["media", "character"]} onPick={(s) => setPick({ subject: s.subject, id: s.id, title: s.title })} />}
      <div className="dp-row">
        <label className="field"><span>Category</span><select className="select" value={category} onChange={(e) => setCategory(e.target.value)}>{categories.map((c) => <option key={c} value={c}>{c}</option>)}</select></label>
        <label className="field"><span>…or a new category</span><input className="input" value={custom} onChange={(e) => setCustom(e.target.value)} maxLength={80} placeholder="e.g. Comfort rewatches" /></label>
      </div>
      <label className="field"><span>Why (optional)</span><input className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} /></label>
      <div><button type="button" className="btn primary small" disabled={busy || !pick} onClick={() => void run(() => eco("hall.induct", { category: cat, subject: pick!.subject, subjectId: pick!.id, note }), { ok: `Inducted into ${cat}.` }).then((r) => r && (setPick(null), setNote(""), router.replace("/hall"), router.refresh()))}>Induct</button></div>
    </section>
  );
}

export function SuggestionAdd({ card, category }: { card: SubjectCard; category: string }) {
  const { busy, run } = useAction();
  const router = useRouter();
  return <button type="button" className="btn small" disabled={busy} onClick={() => void run(() => eco("hall.induct", { category, subject: card.subject, subjectId: card.id }), { ok: `Added to ${category}.` }).then((r) => r && router.refresh())}>Induct</button>;
}
