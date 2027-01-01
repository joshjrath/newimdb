"use client";
import { useState } from "react";
import { api } from "@/lib/client/api";
import { useAction } from "../useAction";
import type { JobView } from "@/lib/jobs";
import { JOB_CLASS_LABEL } from "@/lib/jobClasses";

const when = (s: string | null) => (s ? s.slice(0, 16).replace("T", " ") : "—");
const OUTCOME: Record<string, string> = { running: "running", ok: "last run ok", nothing_to_do: "nothing to do", failed: "last run failed", stalled: "stalled" };

/** Background jobs: a switch each, whether it may run, and how its last run went. */
export function JobsPanel({ initial }: { initial: { freeze: boolean; jobs: JobView[] } }) {
  const [state, setState] = useState(initial);
  const { busy, run } = useAction();
  const toggle = async (key: string, enabled: boolean) => {
    const r = await run(() => api<typeof initial>("/api/jobs", { body: { key, enabled } }));
    if (r) setState(r);
  };
  const runNow = async (key: string) => {
    const r = await run(() => api<typeof initial & { started: string }>("/api/jobs", { body: { key, action: "run" } }), {
      ok: (x) => (x.started === "running" ? "Started. It shows as running until it really finishes." : x.started === "nothing_to_do" ? "Ran: nothing to do." : x.started === "failed" ? "Ran, and failed: see Last problem." : "Done."),
    });
    if (r) setState(r);
  };
  const refresh = async () => {
    const r = await run(() => api<typeof initial>("/api/jobs"));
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
          <b>Data freeze is on.</b> Jobs that can merge, delete or rewrite your records are paused until their safety checks are approved (set <code>DATA_FREEZE=off</code> on the server to lift it). Metadata jobs keep running; inbox notifications run only if you allow them during the freeze.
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
                <th scope="row">
                  {j.label}
                  {j.destructive && <span className="badge warn">edits records</span>}
                  {j.jobClass && <span className={`job-class c-${j.jobClass}`}>{JOB_CLASS_LABEL[j.jobClass]}</span>}
                </th>
                <td className="hint">{j.touches}{j.provider ? ` Uses ${j.provider}.` : ""}</td>
                <td>
                  {j.frozen ? <span className="badge">Frozen</span> : j.envDisabled ? <span className="badge">Off on server</span> : j.allowed ? <span className="badge ok">Active</span> : <span className="badge">Off</span>}
                  {j.outcome && <span className={`job-outcome o-${j.outcome}`}>{OUTCOME[j.outcome]}</span>}
                  {j.blockedBy?.length > 0 && <span className="blocked-note">{j.blockedBy.join(" ")}</span>}
                  {j.canRunNow && <button className="btn small" disabled={busy || j.outcome === "running"} onClick={() => runNow(j.key)}>{j.outcome === "failed" || j.outcome === "stalled" ? "Retry" : "Run now"}</button>}
                </td>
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
      <p className="hint">
        Status is saved, so it survives restarts (a run interrupted by a restart shows as stalled). <button className="btn small ghost" onClick={refresh} disabled={busy}>Refresh</button>
      </p>
    </section>
  );
}
