"use client";
import { useState } from "react";
import { api } from "@/lib/client/api";
import { useAction } from "../useAction";
import type { JobView } from "@/lib/jobs";

const when = (s: string | null) => (s ? s.slice(0, 16).replace("T", " ") : "—");

/** Background jobs: a switch each, whether it may run, and how its last run went. */
export function JobsPanel({ initial }: { initial: { freeze: boolean; jobs: JobView[] } }) {
  const [state, setState] = useState(initial);
  const { busy, run } = useAction();
  const toggle = async (key: string, enabled: boolean) => {
    const r = await run(() => api<typeof initial>("/api/jobs", { body: { key, enabled } }));
    if (r) setState(r);
  };
  return (
    <section className="panel" aria-labelledby="jobs-h">
      <header>
        <h2 id="jobs-h">Background jobs</h2>
        <span className="hint">Each runs on its own; one failing never stops the others.</span>
      </header>
      {state.freeze && (
        <p className="notice">
          <b>Data freeze is on.</b> Jobs that can merge, delete or rewrite your records are paused until their safety checks are approved (set <code>DATA_FREEZE=off</code> on the server to lift it). Metadata jobs keep running.
        </p>
      )}
      <div className="table-wrap">
        <table className="jobs-table">
          <thead>
            <tr><th scope="col">Job</th><th scope="col">Changes</th><th scope="col">State</th><th scope="col">Last success</th><th scope="col">Last problem</th><th scope="col">On</th></tr>
          </thead>
          <tbody>
            {state.jobs.map((j) => (
              <tr key={j.key}>
                <th scope="row">{j.label}{j.destructive && <span className="badge warn">edits records</span>}</th>
                <td className="hint">{j.touches}{j.provider ? ` Uses ${j.provider}.` : ""}</td>
                <td>{j.frozen ? <span className="badge">Frozen</span> : j.allowed ? <span className="badge ok">Active</span> : <span className="badge">Off</span>}</td>
                <td>{when(j.lastOk)}</td>
                <td className={j.lastError ? "bad" : "hint"}>{j.lastError ?? (j.failures ? `${j.failures} failures` : "none")}</td>
                <td>
                  <label className="switch">
                    <input type="checkbox" role="switch" checked={j.enabled} disabled={busy} onChange={(e) => toggle(j.key, e.target.checked)} aria-label={`${j.label} on`} />
                    <span aria-hidden="true" />
                  </label>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="hint">Status is kept since the server last started.</p>
    </section>
  );
}
