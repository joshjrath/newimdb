"use client";
import Link from "next/link";
import { useCallback, useState } from "react";
import { eco } from "@/lib/client/eco";
import { useToast } from "@/components/Toasts";
import type { ReviewItem } from "@/lib/s4/memory/review";

const PROV: Record<NonNullable<ReviewItem["provenance"]>, string> = { provider: "Provider data", user: "Your correction", derived: "Found by a check", fixture: "Fixture data", mock: "Mock data", unavailable: "Not available" };

export interface ReviewData { items: ReviewItem[]; total: number; counts: Record<string, number>; dismissed: number }

/** Metadata Review: each suggestion shows where it came from and what it would touch. Nothing changes without an explicit approval. */
export function ReviewCenter({ initial, labels }: { initial: ReviewData; labels: Record<string, string> }) {
  const toast = useToast();
  const [d, setD] = useState(initial);
  const [cat, setCat] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const load = useCallback(async (category: string | null, offset = 0) => {
    try {
      const r = await eco<ReviewData>("review.list", { ...(category ? { category } : {}), offset, limit: 50 });
      setD((x) => (offset ? { ...r, items: [...x.items, ...r.items] } : r));
    } catch (e) { toast.push("error", (e as Error).message); }
  }, [toast]);
  const choose = (c: string | null) => { setCat(c); load(c); };
  const dismiss = async (key: string) => {
    try {
      await eco("review.dismiss", { key });
      setD((x) => ({ ...x, items: x.items.filter((i) => i.key !== key), total: x.total - 1 }));
      toast.push("ok", "Dismissed", { label: "Undo", run: () => eco("review.undismiss", { key }).then(() => load(cat)) });
    } catch (e) { toast.push("error", (e as Error).message); }
  };
  const apply = async (i: ReviewItem) => {
    try {
      const r = await eco<{ undo: { action: string; args: unknown } | null }>("review.apply", { key: i.key, approve: true });
      setConfirming(null);
      toast.push("ok", "Applied", r.undo ? { label: "Undo", run: () => eco(r.undo!.action, r.undo!.args).then(() => load(cat)) } : undefined);
      load(cat);
    } catch (e) { toast.push("error", (e as Error).message); }
  };
  return (
    <div className="rv-page">
      <nav className="mo-kinds" aria-label="Categories">
        <button className="chip" aria-pressed={!cat} onClick={() => choose(null)}>All <small>{Object.values(d.counts).reduce((a, b) => a + b, 0)}</small></button>
        {Object.entries(labels).map(([k, l]) => <button key={k} className="chip" aria-pressed={cat === k} onClick={() => choose(k)} disabled={!d.counts[k]}>{l} <small>{d.counts[k] ?? 0}</small></button>)}
      </nav>
      <p className="sub">{d.total} {d.total === 1 ? "suggestion" : "suggestions"}{d.dismissed ? ` · ${d.dismissed} dismissed` : ""}. Nothing is merged, deleted or replaced from here.</p>
      {d.items.length === 0 ? (
        <div className="panel empty-state"><h2>Nothing to review</h2><p>Your metadata looks consistent for these checks.</p></div>
      ) : (
        <ul className="rv-list">
          {d.items.map((i) => (
            <li key={i.key} className="panel rv-item">
              <header>
                <span className="mo-kind">{labels[i.category]}</span>
                <h3>{i.title}</h3>
              </header>
              <dl>
                <dt>Source</dt><dd>{i.source}{i.provenance ? <> <span className="hc-prov" data-prov={i.provenance}>{PROV[i.provenance]}</span></> : null}</dd>
                {i.protectedFields?.length ? <><dt>Your corrections</dt><dd>{i.protectedFields.join(", ")} — protected; a provider refresh never overwrites them</dd></> : null}
                <dt>Suggestion</dt><dd>{i.suggestion}</dd>
                <dt>Affected records</dt>
                <dd><ul className="rv-preview">{i.preview.map((p, k) => <li key={k}>{p.href ? <Link href={p.href}>{p.label}</Link> : p.label}{p.detail ? <small> · {p.detail}</small> : null}</li>)}</ul></dd>
              </dl>
              <div className="mv-actions">
                {i.apply && (confirming === i.key ? (
                  <span className="mv-confirm" role="alertdialog" aria-label="Confirm change">
                    <span>{i.apply.effect}</span>
                    <button className="btn small primary" onClick={() => apply(i)}>Approve</button>
                    <button className="btn small ghost" onClick={() => setConfirming(null)}>Cancel</button>
                  </span>
                ) : <button className="btn small primary" onClick={() => setConfirming(i.key)}>{i.apply.label}…</button>)}
                {i.href && <Link className="btn small" href={i.href}>Open</Link>}
                <button className="btn small ghost" onClick={() => dismiss(i.key)}>Dismiss</button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {d.items.length < d.total && <button className="btn" onClick={() => load(cat, d.items.length)}>Show more</button>}
    </div>
  );
}
