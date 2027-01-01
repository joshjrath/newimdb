"use client";
import Link from "next/link";
import { useState } from "react";
import { eco } from "@/lib/client/eco";
import { useAction } from "@/components/useAction";
import { useToast } from "@/components/Toasts";
import type { SpoilerPrefs } from "@/lib/spoiler/prefs";

/** Settings → Spoilers: the finer rules beneath the Spoiler Shield switch. */
export function SpoilerPrefsPanel({ initial, titles }: { initial: SpoilerPrefs; titles: { id: number; title: string; href: string }[] }) {
  const [p, setP] = useState(initial);
  const { busy, run } = useAction();
  const toast = useToast();
  const set = async (patch: Partial<Pick<SpoilerPrefs, "showKnownCharacters" | "adaptationReveal">>, msg: string) => {
    const before = Object.fromEntries(Object.keys(patch).map((k) => [k, p[k as keyof SpoilerPrefs]]));
    const r = await run(() => eco<SpoilerPrefs>("ux.spoiler.setPrefs", patch));
    if (!r) return;
    setP(r);
    toast.push("ok", msg, { label: "Undo", run: async () => setP(await eco<SpoilerPrefs>("ux.spoiler.setPrefs", before)) });
  };
  return (
    <section className="panel stack" aria-labelledby="spoil-h">
      <h2 id="spoil-h" className="panel-title">Spoiler rules</h2>
      <p className="hint">These only apply while the Spoiler Shield is on. Hidden things are never sent to this device; they&apos;re counted, not shown.</p>
      <label className="check">
        <input type="checkbox" checked={p.showKnownCharacters} disabled={busy} onChange={(e) => set({ showKnownCharacters: e.target.checked }, e.target.checked ? "Characters you've rated or favourited are shown." : "Characters you've rated or favourited now wait for their first appearance too.")} />
        <span>
          <b>Show characters I&apos;ve rated or favourited, even before their first appearance</b>
          <small className="hint"> On (the default) keeps how it has always worked: if you rated, favourited or wrote about someone, you&apos;ve met them. Off hides them until your progress reaches them, like everyone else.</small>
        </span>
      </label>
      <label className="check">
        <input type="checkbox" checked={p.adaptationReveal} disabled={busy} onChange={(e) => set({ adaptationReveal: e.target.checked }, e.target.checked ? "Progress now carries across exact adaptation mappings." : "Each adaptation keeps its own progress again.")} />
        <span>
          <b>Let progress carry across adaptations</b>
          <small className="hint"> Off by default: the anime and the manga (or the film and the book) each keep their own progress. On: watching episodes reveals the matching chapters, and reading reveals the matching episodes, but only through mappings marked <i>Exact</i> or your own, with no gaps. Approximate mappings never reveal anything.</small>
        </span>
      </label>
      <div>
        <b>Finished, with incomplete episode history</b>
        {titles.length ? (
          <ul className="ux-plain-list">
            {titles.map((t) => <li key={t.id}><Link href={t.href}>{t.title}</Link></li>)}
          </ul>
        ) : (
          <p className="hint">None. On a title you marked completed whose episode marks have gaps, the title page offers “I finished this: treat every episode as seen for spoilers”. It never marks episodes watched or adds dates.</p>
        )}
      </div>
    </section>
  );
}
