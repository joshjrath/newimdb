"use client";
import { useState } from "react";
import { api } from "@/lib/client/api";
import { useAction } from "../useAction";
import type { BackupDashboard } from "@/lib/backup/guard/dashboard";

const mb = (n: number | null | undefined) => (n == null ? "—" : n >= 1073741824 ? `${(n / 1073741824).toFixed(2)} GB` : `${(n / 1048576).toFixed(1)} MB`);
const when = (s: string | null | undefined) => (s ? new Date(s).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "never");
const KIND_LABEL: Record<string, string> = { daily: "Daily", weekly: "Weekly", monthly: "Monthly", predeploy: "Before a deployment", manual: "Manual" };
const LEVEL: Record<string, { text: string; cls: string }> = {
  ok: { text: "All good", cls: "ok" },
  attention: { text: "Needs attention", cls: "warn" },
  failing: { text: "Failing", cls: "bad" },
};

function Step({ title, last, good, next }: { title: string; last: { at: string; ok: boolean; detail: string } | null; good: { at: string } | null; next?: string }) {
  return (
    <div className="bk-card">
      <h3>{title}</h3>
      <p className={`bk-state ${last ? (last.ok ? "ok" : "bad") : "warn"}`}>{last ? (last.ok ? "Succeeded" : "Failed") : "Not run yet"}</p>
      <dl>
        <dt>Last success</dt><dd>{when(good?.at)}</dd>
        {next && (<><dt>Next</dt><dd>{Date.parse(next) <= Date.now() + 15 * 60_000 ? "due now (within 15 minutes)" : when(next)}</dd></>)}
      </dl>
      {last && <p className="hint bk-detail">{last.detail}</p>}
    </div>
  );
}

/** Backups: what's protected, when it last worked, what's next, and where the copies are. */
export function BackupsDashboard({ initial }: { initial: BackupDashboard }) {
  const [d, setD] = useState(initial);
  const { busy, run } = useAction();
  const act = async (action: "backup" | "restore-test" | "offsite" | "disconnect-offsite", extra: Record<string, string> = {}) => {
    const r = await run(() => api<{ message: string; dashboard: BackupDashboard }>("/api/backup/status", { body: { action, ...extra } }), { ok: (x) => x.message });
    if (r) setD(r.dashboard);
    return r;
  };
  const [token, setToken] = useState("");
  const connect = async () => {
    const r = await run(() => api<{ message: string; dashboard: BackupDashboard }>("/api/backup/status", { body: { action: "connect-offsite", token } }), { ok: (x) => x.message });
    setToken(""); // never kept in the page
    if (r) setD(r.dashboard);
  };
  const refresh = async () => {
    const r = await run(() => api<BackupDashboard>("/api/backup/status"));
    if (r) setD(r);
  };
  const lvl = LEVEL[d.health.level];
  const s = d.status;
  const usedPct = d.disk && d.disk.totalBytes ? Math.round((100 * d.disk.usedBytes) / d.disk.totalBytes) : null;

  return (
    <div className="stack loose bk">
      <section className="panel" aria-labelledby="bk-sum">
        <header>
          <h2 id="bk-sum">Status: <span className={`bk-level ${lvl.cls}`}>{lvl.text}</span></h2>
          <span className="hint">Last verified backup: <b>{when(s.lastSuccessfulBackup?.at)}</b></span>
        </header>
        {d.health.issues.length > 0 ? (
          <ul className="bk-issues">
            {d.health.issues.map((i) => <li key={i.key} className={i.level === "failing" ? "bad" : "warn"}>{i.text}</li>)}
          </ul>
        ) : (
          <p className="hint">Backups, restore tests and off-site copies are all up to date.</p>
        )}
        <div className="bk-actions">
          <button className="btn" disabled={busy || d.busy} onClick={() => act("backup")}>Back up now</button>
          <button className="btn ghost" disabled={busy || d.busy} onClick={() => act("restore-test")}>Test a restore now</button>
          <button className="btn ghost" disabled={busy || d.busy || !d.offsite.configured} onClick={() => act("offsite")}>Send off-site now</button>
          <button className="btn ghost small" disabled={busy} onClick={refresh}>Refresh</button>
        </div>
        <p className="hint">Each of these only reads your library: a backup is a copy, and a restore test restores into a separate temporary folder that is deleted afterwards.</p>
      </section>


      {!d.offsite.configured && d.offsite.onlyTokenMissing && d.offsite.createUrl && (
        <section className="panel bk-connect" aria-labelledby="bk-connect">
          <header><h2 id="bk-connect">Connect off-site backups</h2><span className="hint">one time, about a minute</span></header>
          <ol className="bk-steps">
            <li>
              <a className="btn primary" href={d.offsite.createUrl} target="_blank" rel="noopener noreferrer">Create the token on GitHub ↗</a>
              <span className="hint"> Name, expiry and <b>Contents: Read and write</b> are filled in. Under <b>Repository access</b> choose <b>Only select repositories</b> → <code>{d.offsite.repo}</code>, then <b>Generate token</b> and copy it.</span>
            </li>
            <li>
              <form className="bk-token" onSubmit={(e) => { e.preventDefault(); if (token.trim()) connect(); }}>
                <input type="password" autoComplete="off" spellCheck={false} placeholder="Paste the token (github_pat_…)" value={token} onChange={(e) => setToken(e.target.value)} aria-label="GitHub token for off-site backups" />
                <button className="btn primary" disabled={busy || d.busy || token.trim().length < 20}>{busy ? "Checking and uploading…" : "Connect and back up"}</button>
              </form>
              <span className="hint">It goes straight to your server, is checked (private repository, write access, nothing else), stored where only the app can read it and never inside a backup, then the first encrypted copy is uploaded and verified.</span>
            </li>
          </ol>
        </section>
      )}
      <div className="bk-grid">
        <Step title="Verified backup" last={s.lastBackup} good={s.lastSuccessfulBackup} next={d.upcoming.daily} />
        <Step title="Restore test" last={s.lastRestoreTest} good={s.lastSuccessfulRestoreTest} next={d.upcoming.restoreTest} />
        <Step title="Off-site copy (encrypted)" last={s.lastOffsite} good={s.lastSuccessfulOffsite} next={d.offsite.configured ? d.upcoming.offsite : undefined} />
        <div className="bk-card">
          <h3>Deployments</h3>
          <p className={`bk-state ${s.lastRelease ? (s.lastRelease.ok ? "ok" : "bad") : "warn"}`}>{s.lastRelease ? (s.lastRelease.ok ? "Last one passed the guard" : "Last one was blocked") : "No deployment checked yet"}</p>
          {s.lastRelease && (
            <dl>
              <dt>Version</dt><dd><code>{s.lastRelease.commit.slice(0, 7)}</code></dd>
              <dt>Checked</dt><dd>{when(s.lastRelease.at)}</dd>
              {s.lastRelease.migratedFrom != null && s.lastRelease.migratedFrom !== s.lastRelease.migratedTo && (<><dt>Schema</dt><dd>{s.lastRelease.migratedFrom} → {s.lastRelease.migratedTo}</dd></>)}
            </dl>
          )}
          <p className="hint bk-detail">{s.lastRelease?.detail ?? "Every new version takes a verified, restore-tested backup before it starts; schema updates are rehearsed on a copy first. If anything fails, the new version doesn't start."}</p>
        </div>
      </div>

      <section className="panel" aria-labelledby="bk-store">
        <header>
          <h2 id="bk-store">Storage</h2>
          {d.disk && <span className="hint">Data volume: {mb(d.disk.usedBytes)} of {mb(d.disk.totalBytes)} used{usedPct != null ? ` (${usedPct}%)` : ""}</span>}
        </header>
        {d.disk && usedPct != null && (
          <div className="bk-meter" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={usedPct} aria-label="Data volume used">
            <span style={{ width: `${Math.min(100, usedPct)}%` }} className={usedPct > 80 ? "warn" : ""} />
          </div>
        )}
        <div className="table-wrap">
          <table className="bk-table">
            <thead><tr><th scope="col">Where</th><th scope="col">Copies</th><th scope="col">Kept</th><th scope="col">Size</th></tr></thead>
            <tbody>
              {d.perKind.map((k) => (
                <tr key={k.kind}><th scope="row">{KIND_LABEL[k.kind]} (on the volume)</th><td>{k.count}</td><td>newest {k.keep}</td><td>{mb(k.bytes)}</td></tr>
              ))}
              <tr>
                <th scope="row">Off-site (private GitHub repository, encrypted)</th>
                <td>{d.offsite.configured ? (d.offsite.count ?? "—") : "not set up"}</td>
                <td>newest {d.offsite.retention.weekly} weekly + 1 a month for {d.offsite.retention.monthly} months{d.offsite.configured ? `, at most ${mb(d.offsite.maxTotalBytes)} in all` : ""}</td>
                <td>{d.offsite.configured ? mb(d.offsite.bytes) : "—"}</td>
              </tr>
              {d.railway.schedules.map((r) => (
                <tr key={r.kind}><th scope="row">Railway {r.kind.toLowerCase()} volume snapshot</th><td>managed by Railway</td><td>{r.kept}</td><td>incremental</td></tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="hint">
          {d.offsite.configured
            ? <>{d.offsite.token.source === "saved" && <>Token saved on the server (…{d.offsite.token.hint}). <button className="btn tiny ghost" disabled={busy} onClick={() => confirm("Remove the saved token from the server? Off-site copies stop until you add one again.") && act("disconnect-offsite")}>Remove</button> </>}Off-site copies go to <code>{d.offsite.repo}</code>, encrypted with the public key <code>{d.offsite.keyFingerprint}</code>. Only your private key can open them; the server never has it. They are release files, not commits, so retention really frees their space{d.offsite.gitBytes != null ? ` (the repository's Git history is ${mb(d.offsite.gitBytes)})` : ""}.</>
            : <>Off-site copies need three server variables: {d.offsite.missing.map((m, i) => <span key={m}>{i ? ", " : ""}<code>{m}</code></span>)}.</>}
          {" "}Your four locked Railway snapshots and the backup sets in <code>preserved/</code> and <code>backups/</code> are never touched by the automatic retention.
        </p>
      </section>

      <section className="panel" aria-labelledby="bk-list">
        <header><h2 id="bk-list">Verified backups on the volume</h2><span className="hint">{d.backups.length} copies, newest first</span></header>
        <div className="table-wrap">
          <table className="bk-table">
            <thead><tr><th scope="col">Taken</th><th scope="col">Kind</th><th scope="col">Checks</th><th scope="col">Titles</th><th scope="col">Schema</th><th scope="col">Size</th><th scope="col">SHA-256</th></tr></thead>
            <tbody>
              {d.backups.length === 0 && <tr><td colSpan={7} className="hint">None yet: the first is taken within a few minutes of the server starting.</td></tr>}
              {d.backups.map((b) => (
                <tr key={`${b.kind}/${b.name}`}>
                  <td>{when(b.createdAt)}</td>
                  <td>{KIND_LABEL[b.kind]}{b.commit && b.kind === "predeploy" ? <> · <code>{b.commit}</code></> : null}</td>
                  <td className={b.integrityOk ? "ok" : "bad"}>{b.integrityOk ? "integrity ok" : "failed"}</td>
                  <td>{b.titles}</td>
                  <td>{b.schema ?? "—"}</td>
                  <td>{mb(b.bytes)}</td>
                  <td><code title={b.sha256}>{b.sha256.slice(0, 12)}…</code></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="hint">Restoring is always a deliberate step you approve. See <code>AUTOMATED_BACKUPS.md</code> for how to restore from any of these, from an off-site copy, or from a Railway snapshot.</p>
      </section>
    </div>
  );
}
