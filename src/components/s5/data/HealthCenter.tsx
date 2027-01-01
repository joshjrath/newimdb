"use client";
import Link from "next/link";
import { useCallback, useState } from "react";
import { eco } from "@/lib/client/eco";
import { useToast } from "@/components/Toasts";
import type { HealthItem } from "@/lib/s5/health/checks";

export interface HealthData { items: HealthItem[]; total: number; counts: Record<string, number>; dismissed: number }
type Candidate = { id: number; name: string; detail: string | null; parent: string | null };

const PROVENANCE: Record<HealthItem["provenance"], string> = { user: "Your record", provider: "Provider data", derived: "Found by a check", unavailable: "Not available yet" };

/**
 * Library health: a calm overview first (one tile per check), details on demand. Every finding can
 * be opened, kept as it is (remembered), or — for an orphaned rating — reattached after you pick the
 * right record and approve. Nothing is deleted, merged or reclassified from here.
 */
export function HealthCenter({ initial, labels }: { initial: HealthData; labels: Record<string, string> }) {
  const toast = useToast();
  const [d, setD] = useState(initial);
  const [check, setCheck] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [cands, setCands] = useState<Candidate[]>([]);
  const [q, setQ] = useState("");
  const [pick, setPick] = useState<number | null>(null);
  const total = Object.values(d.counts).reduce((a, b) => a + b, 0);

  const load = useCallback(async (c: string | null, offset = 0) => {
    try {
      const r = await eco<HealthData>("data.health.list", { ...(c ? { check: c } : {}), offset, limit: 50 });
      setD((x) => (offset ? { ...r, items: [...x.items, ...r.items] } : r));
    } catch (e) { toast.push("error", (e as Error).message); }
  }, [toast]);
  const choose = (c: string | null) => { setCheck(c); setOpen(null); load(c); };
  const keyOf = (i: HealthItem) => `${i.check}\u001f${i.subject}`;

  const keep = async (i: HealthItem) => {
    try {
      await eco("data.health.dismiss", { check: i.check, subject: i.subject });
      setD((x) => ({ ...x, items: x.items.filter((y) => keyOf(y) !== keyOf(i)), total: x.total - 1, counts: { ...x.counts, [i.check]: Math.max(0, (x.counts[i.check] ?? 1) - 1) }, dismissed: x.dismissed + 1 }));
      toast.push("ok", "Kept as it is", { label: "Undo", run: () => eco("data.health.undismiss", { check: i.check, subject: i.subject }).then(() => load(check)) });
    } catch (e) { toast.push("error", (e as Error).message); }
  };
  const startReattach = async (i: HealthItem, query = "") => {
    setOpen(keyOf(i));
    setPick(null);
    try { setCands(await eco<Candidate[]>("data.health.candidates", { kind: i.reattach!.subjectKind, q: query })); } catch (e) { toast.push("error", (e as Error).message); }
  };
  const reattach = async (i: HealthItem) => {
    if (pick == null || !i.reattach) return;
    try {
      const r = await eco<{ undo: { action: string; args: unknown } }>("data.health.reattach", { ...i.reattach, toId: pick, approve: true });
      setOpen(null);
      toast.push("ok", "Reattached", { label: "Undo", run: () => eco(r.undo.action, r.undo.args).then(() => load(check)) });
      load(check);
    } catch (e) { toast.push("error", (e as Error).message); }
  };

  return (
    <section className="hc" aria-labelledby="hc-title">
      <header className="hc-head">
        <div>
          <h2 id="hc-title">Library health</h2>
          <p className="sub">{total === 0 ? "Everything checked looks consistent." : `${total} thing${total === 1 ? "" : "s"} worth a look.`} Recommendations only — nothing is ever deleted, merged or changed automatically.{d.dismissed ? ` ${d.dismissed} kept as they are.` : ""}</p>
        </div>
      </header>
      <div className="hc-tiles" role="list">
        {Object.entries(labels).map(([k, l]) => (
          <button key={k} role="listitem" className="hc-tile" data-state={d.counts[k] ? "attention" : "clear"} aria-pressed={check === k} onClick={() => choose(check === k ? null : k)}>
            <strong>{d.counts[k] ?? 0}</strong>
            <span>{l}</span>
          </button>
        ))}
      </div>
      {d.items.length === 0 ? (
        <div className="panel empty-state"><h3>{check ? `No ${labels[check]?.toLowerCase()}` : "All clear"}</h3><p>{check ? "Nothing to review for this check." : "No recommendations right now."}</p></div>
      ) : (
        <ul className="hc-list">
          {d.items.map((i) => {
            const k = keyOf(i);
            return (
              <li key={k} className="hc-item">
                <div className="hc-main">
                  <span className="hc-kind">{labels[i.check]}</span>
                  <h3>{i.title}</h3>
                  <p>{i.detail}</p>
                  <span className="hc-prov" data-prov={i.provenance}>{PROVENANCE[i.provenance]}</span>
                </div>
                <div className="hc-actions">
                  {i.reattach && <button className="btn small primary" onClick={() => (open === k ? setOpen(null) : startReattach(i))} aria-expanded={open === k}>Reattach…</button>}
                  {i.href && (i.href.startsWith("#") ? <a className="btn small" href={i.href}>Review</a> : <Link className="btn small" href={i.href}>Open</Link>)}
                  <button className="btn small ghost" onClick={() => keep(i)}>Keep as is</button>
                </div>
                {open === k && i.reattach && (
                  <div className="hc-reattach" role="group" aria-label="Choose the record to reattach to">
                    <input className="input" type="search" placeholder={`Find a ${i.reattach.subjectKind.replace("_", " ")}…`} value={q} onChange={(e) => { setQ(e.target.value); startReattach(i, e.target.value); }} />
                    {cands.length === 0 ? <p className="hint">No matching records.</p> : (
                      <ul className="hc-cands">
                        {cands.map((c) => (
                          <li key={c.id}><label><input type="radio" name={`re-${k}`} checked={pick === c.id} onChange={() => setPick(c.id)} /> {c.name}{c.parent ? <small> · {c.parent}</small> : null}{c.detail ? <small> · {c.detail}</small> : null}</label></li>
                        ))}
                      </ul>
                    )}
                    <p className="hint">Moves this {i.reattach.table.replace("_", " ")} onto the record you pick. Refused if that record already has its own value. Undoable.</p>
                    <button className="btn small primary" disabled={pick == null} onClick={() => reattach(i)}>Approve reattach</button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {d.items.length < d.total && <button className="btn" onClick={() => load(check, d.items.length)}>Show more</button>}
    </section>
  );
}
