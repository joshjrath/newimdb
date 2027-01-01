"use client";
import Link from "next/link";
import { useState } from "react";
import { api } from "@/lib/client/api";
import { useAction } from "../useAction";
import { plural } from "@/lib/domain/text";
import type { MergeLogEntry } from "@/lib/repo/safeMerge";

const SWITCHABLE = (c: MergeLogEntry["conflicts"][number]) => c.switchable;
const show = (v: unknown): string =>
  v == null || v === ""
    ? "—"
    : typeof v === "object"
      ? Object.entries(v as Record<string, unknown>).map(([k, x]) => `${k.replace(/_/g, " ")}: ${show(x)}`).join(" · ")
      : typeof v === "string" && v.length > 80
        ? `${v.slice(0, 80)}…`
        : String(v);

/**
 * Every merge and franchise fold, newest first. Values that differed are listed: the kept
 * value is live, the other is saved and can be switched in (and back) with one click.
 */
export function MergeHistory({ initial }: { initial: MergeLogEntry[] }) {
  const [rows, setRows] = useState(initial);
  const [openOnly, setOpenOnly] = useState(initial.some((r) => !r.resolvedAt));
  const { busy, run } = useAction();
  const act = async (id: number, index: number | null, action: "use_other" | "keep") => {
    const r = await run(() => api<{ merge: MergeLogEntry | null }>(`/api/merges/${id}`, { body: { index, action } }), {
      ok: action === "use_other" ? "Switched. Switch again to go back." : "Marked as reviewed.",
    });
    if (r?.merge) setRows((xs) => xs.map((x) => (x.id === id ? r.merge! : x)));
  };
  const shown = openOnly ? rows.filter((r) => !r.resolvedAt) : rows;
  const open = rows.filter((r) => !r.resolvedAt).length;
  return (
    <section className="panel" aria-labelledby="merges-h">
      <header>
        <h2 id="merges-h">Merge history</h2>
        <label className="hint">
          <input type="checkbox" checked={openOnly} onChange={(e) => setOpenOnly(e.target.checked)} /> Only ones to review ({open})
        </label>
      </header>
      {!rows.length && <p className="muted">No merges yet. When duplicates are merged or anime films fold into their series, each one is recorded here with a full copy of what was folded in.</p>}
      {rows.length > 0 && !shown.length && <p className="muted">Nothing to review. Every merge&apos;s differing values have been checked.</p>}
      <ul className="plain-list merges">
        {shown.map((m) => (
          <li key={m.id} className={`merge${m.resolvedAt ? " done" : ""}`}>
            <div className="merge-line">
              <span className={`badge ${m.kind}`}>{m.kind === "franchise" ? "Folded" : "Merged"}</span>
              <span>
                <b>{m.removedTitle}</b> into {m.keptMediaId ? <Link href={`/studio/${m.keptMediaId}`}>{m.keptTitle}</Link> : <>{m.keptTitle} <span className="hint">(since removed)</span></>}
              </span>
              <span className="hint push-left">{m.at.slice(0, 16).replace("T", " ")}</span>
            </div>
            {m.conflicts.length > 0 && (
              <table className="conflict-table">
                <caption className="visually-hidden">Values that differed</caption>
                <thead>
                  <tr><th scope="col">What</th><th scope="col">Live now</th><th scope="col">Saved other value</th><th scope="col"><span className="visually-hidden">Actions</span></th></tr>
                </thead>
                <tbody>
                  {m.conflicts.map((c, i) => (
                    <tr key={i}>
                      <td>{c.field}{c.where ? <span className="hint"> · {c.where}</span> : null}</td>
                      <td>{show(c.kept)}</td>
                      <td>{show(c.other)}</td>
                      <td>{m.keptMediaId && SWITCHABLE(c) ? <button className="btn small" disabled={busy} onClick={() => act(m.id, i, "use_other")}>Use saved value</button> : <span className="hint">{c.resolved ? "reviewed" : "acknowledge below"}</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {!m.resolvedAt && (
              <button className="btn small ghost" disabled={busy} onClick={() => act(m.id, null, "keep")}>
                Looks right: mark reviewed
              </button>
            )}
            {m.resolvedAt && m.conflicts.length > 0 && <p className="hint">Reviewed {m.resolvedAt.slice(0, 10)} · {plural(m.conflicts.length, "value", "values")} recorded</p>}
          </li>
        ))}
      </ul>
    </section>
  );
}
