"use client";
import { useState } from "react";
import { Sheet } from "@/components/ui/Sheet";
import { useEco } from "@/components/eco/hub/useEco";

type Section = { key: string; label: string; blurb: string };

/**
 * Customise Home: reorder with Move up / Move down (keyboard and touch friendly, no dragging
 * needed) and show or hide each section. Reset brings back the defaults.
 */
export function HomeCustomizer({ sections, order: initialOrder, hidden: initialHidden }: { sections: Section[]; order: string[]; hidden: string[] }) {
  const { busy, run } = useEco();
  const [open, setOpen] = useState(false);
  const [order, setOrder] = useState(initialOrder);
  const [hidden, setHidden] = useState(new Set(initialHidden));
  const byKey = new Map(sections.map((s) => [s.key, s]));
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= order.length) return;
    const next = [...order];
    [next[i], next[j]] = [next[j], next[i]];
    setOrder(next);
  };
  const reopen = () => (setOrder(initialOrder), setHidden(new Set(initialHidden)), setOpen(true));
  return (
    <>
      <button className="btn small ghost" onClick={reopen} aria-haspopup="dialog">Customise</button>
      <Sheet open={open} onClose={() => setOpen(false)} title="Customise Home">
        <p className="hint">Choose what Home shows and in which order. Nothing is deleted by hiding a section.</p>
        <ol className="hc-list">
          {order.map((k, i) => {
            const s = byKey.get(k);
            if (!s) return null;
            return (
              <li key={k} className={hidden.has(k) ? "off" : ""}>
                <label className="check">
                  <input type="checkbox" checked={!hidden.has(k)} onChange={(e) => { const h = new Set(hidden); if (e.target.checked) h.delete(k); else h.add(k); setHidden(h); }} />
                  <span><b>{s.label}</b><small>{s.blurb}</small></span>
                </label>
                <span className="hc-move">
                  <button type="button" className="btn small ghost" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move ${s.label} up`}>↑</button>
                  <button type="button" className="btn small ghost" disabled={i === order.length - 1} onClick={() => move(i, 1)} aria-label={`Move ${s.label} down`}>↓</button>
                </span>
              </li>
            );
          })}
        </ol>
        <div className="toolbar">
          <button className="btn primary" disabled={busy || hidden.size >= order.length} onClick={() => run("home.layoutSet", { order, hidden: [...hidden] }, { ok: "Home updated." }).then((r) => r && setOpen(false))}>Save</button>
          <button className="btn ghost" disabled={busy} onClick={() => run("home.layoutReset", {}, { ok: "Home is back to the default layout." }).then((r) => r && setOpen(false))}>Reset to default</button>
        </div>
      </Sheet>
    </>
  );
}
