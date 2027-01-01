"use client";

import { useCallback, useState } from "react";
import { eco } from "@/lib/client/eco";
import { api } from "@/lib/client/api";
import { useToast } from "@/components/Toasts";
import { Sheet } from "@/components/ui/Sheet";

type App = "ash_hq" | "specular_hq" | "mock";
type Retention = "keep" | "hide" | "delete";
interface ScopeDef { scope: string; direction: "export" | "import"; resource: string; label: string }
interface Conn {
  id: number; uid: string; app: App; label: string; baseUrl: string | null; status: string; state: string; tokenExpiresAt: string | null; lastActivity: string | null;
  lastSuccessfulSync: string | null; scopes: { scope: string; direction: string }[]; importedCopies: number; outbound: string; mock: boolean; hasOutboundToken: boolean;
  allowedHost: string | null; retention: Retention; lastError: string | null; errorExplained: string | null; provenance: "mock" | "live" | "disconnected";
  queue: { pending: number; failed: number; suspended: number; cancelled: number; rejected: number; conflicts: number };
  copies: { active: number; retained: number; hidden: number; deleted: number };
  checkpoints: { resource: string; acknowledgedAt: string; snapshotComplete: boolean }[];
}
interface Status { protocol: { version: string; status: string; features?: string[] }; outboundKey: string; connections: Conn[] }
interface HistoryItem { id: number; direction: string; type: string; resource: string; resource_id: string; status: string; error: string | null; created_at: string; scope: string | null; next_attempt_at: string | null; explained: string | null; attempts: number }
interface Copy { id: number; originId: string; kind: string; data: Record<string, unknown> | null; updatedAt: string; state: "active" | "retained" | "deleted"; provenance: "live" | "mock" }
interface Window { id: string; origin: string; provenance: "live" | "mock"; start: string; end: string; tz: string; startsAt: string; usableMinutes: number; activeNow: boolean; validUntil: string | null; weekday: number | null; date: string | null }
interface Suggestions {
  leisureWindows: unknown[]; vacations: { id: string; origin: App; from: string; to: string; label?: string; provenance?: string }[];
  researchPriorities: unknown[]; researchSuggestions: { key: string; franchise: string; title: string; release: string | null; precision: string; why: string }[];
}
interface Research { suggestions: Suggestions["researchSuggestions"]; approved: { key: string; franchise: string; title: string; release: string | null; approvedAt: string; note: string }[] }
interface WorkItems { priorities: { id: string; topic: string; priority?: string; provenance: string }[]; requests: { id: string; topic: string; franchise?: string; detail?: string; priority?: string; provenance: string }[]; context: { id: string; topic: string; summary: string; provenance: string }[]; note: string }
interface Leisure { windows: Window[]; hint: { note: string; suggestion: { title: string; what: string; href: string } | null } | null }

const APP_NAME: Record<App, string> = { ash_hq: "Ash HQ", specular_hq: "Specular HQ", mock: "Mock counterpart" };
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const when = (s: string | null) => (s ? new Date(s).toLocaleString() : "never");
const STATE_LABEL: Record<Copy["state"], string> = { active: "Actively authorised", retained: "Retained historical copy", deleted: "Deleted by the other app" };
const PROV: Record<string, string> = { mock: "Mock", live: "Live", disconnected: "Disconnected" };
type Tab = "permissions" | "activity" | "copies" | "settings";

export function ConnectionsClient({ initial, scopeDefs, lists, initialSuggestions, initialResearch, initialWork, initialLeisure }: { initial: Status; scopeDefs: Record<App, ScopeDef[]>; lists: { id: number; name: string }[]; initialSuggestions: Suggestions; initialResearch: Research; initialWork: WorkItems; initialLeisure: Leisure }) {
  const { push } = useToast();
  const [st, setSt] = useState(initial);
  const [sugg, setSugg] = useState(initialSuggestions);
  const [research, setResearch] = useState(initialResearch);
  const [work, setWork] = useState(initialWork);
  const [leisure, setLeisure] = useState(initialLeisure);
  const [newApp, setNewApp] = useState<App>("ash_hq");
  const [newUrl, setNewUrl] = useState("");
  const [token, setToken] = useState<{ label: string; token: string } | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [tab, setTab] = useState<Tab>("permissions");
  const [hist, setHist] = useState<{ id: number; items: HistoryItem[]; total: number; page: number; filter: string } | null>(null);
  const [copies, setCopies] = useState<{ id: number; items: Copy[]; hidden: number } | null>(null);
  const [disc, setDisc] = useState<Conn | null>(null);
  const [keep, setKeep] = useState<Retention>("keep");
  const [wl, setWl] = useState<Record<number, { queue: boolean; lists: number[] }>>({});
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    const [s, g, r, w, l] = await Promise.all([eco<Status>("bridge.status", {}), eco<Suggestions>("bridge.suggestions", {}), eco<Research>("bridge.research", {}), eco<WorkItems>("bridge.workItems", {}), eco<Leisure>("bridge.leisure", {})]);
    setSt(s);
    setSugg(g);
    setResearch(r);
    setWork(w);
    setLeisure(l);
  }, []);
  const loadHistory = useCallback(async (id: number, page = 1, filter = "all") => {
    const r = await eco<{ items: HistoryItem[]; total: number; page: number }>("bridge.events", { id, page, filter });
    setHist({ id, ...r, filter });
  }, []);
  const loadCopies = useCallback(async (id: number) => setCopies({ id, ...(await eco<{ items: Copy[]; hidden: number }>("bridge.copiesState", { id })) }), []);
  const run = async <T,>(fn: () => Promise<T>, ok?: string | ((r: T) => string)) => {
    setBusy(true);
    try {
      const r = await fn();
      if (ok) push("ok", typeof ok === "function" ? ok(r) : ok);
      await refresh();
      if (open) {
        loadHistory(open, 1, hist?.filter ?? "all").catch(() => {});
        loadCopies(open).catch(() => {});
      }
      return r;
    } catch (e) {
      push("error", (e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  async function create() {
    const r = await run(() => eco<{ token: string; connection: { label: string } }>("bridge.create", { app: newApp, baseUrl: newUrl.trim() || null }));
    if (r) {
      setToken({ label: r.connection.label, token: r.token });
      setNewUrl("");
    }
  }
  async function toggleOpen(c: Conn) {
    const next = open === c.id ? null : c.id;
    setOpen(next);
    setTab("permissions");
    if (next) {
      loadHistory(c.id).catch(() => {});
      loadCopies(c.id).catch(() => {});
      if (c.app !== "specular_hq") setWl({ ...wl, [c.id]: await eco("bridge.watchlists", { id: c.id }) });
    }
  }
  const scopeToggle = (c: Conn, scope: string, granted: boolean) =>
    run(
      () => eco<{ effects?: { cancelled: number; withdrawn: number; deleted: number } }>("bridge.scope", { id: c.id, scope, granted }),
      (r) => {
        if (granted) return "Permission granted.";
        const e = r.effects;
        const parts = [e?.cancelled ? `${e.cancelled} queued event${e.cancelled === 1 ? "" : "s"} cancelled (never sent)` : "", e?.withdrawn ? `${e.withdrawn} received cop${e.withdrawn === 1 ? "y" : "ies"} no longer used` : "", e?.deleted ? `${e.deleted} deleted` : ""].filter(Boolean);
        return `Permission revoked${parts.length ? `: ${parts.join(", ")}` : ""}.`;
      },
    );

  const anySugg = sugg.vacations.length || leisure.windows.length || leisure.hint;
  return (
    <div className="bx-stack">
      <section className="panel bx-banner" aria-label="Protocol status">
        <strong>Provisional protocol v{st.protocol.version}.</strong> Ash HQ and Specular HQ haven&apos;t agreed a shared specification yet, so this is a provisional interface tested only against synthetic counterparts. Each app keeps its own data, sign-in and backups; nothing is merged, and no live connection is enabled until you set one up.
        <div className="hint">Outbound notices: {st.outboundKey === "configured" ? "encryption key configured" : "not configured (BRIDGE_SECRET_KEY unset) — other apps can still pull what you allow"}.</div>
      </section>

      <section className="panel" aria-labelledby="bx-new">
        <h2 id="bx-new">Connect an app</h2>
        <p className="hint">You get a token to paste into the other app. Nothing is shared until you switch on individual permissions. Every permission is read-only and can be revoked on its own.</p>
        <div className="bx-row bx-wrap">
          <label className="field"><span>App</span>
            <select className="select" value={newApp} onChange={(e) => setNewApp(e.target.value as App)}>
              <option value="ash_hq">Ash HQ (life OS)</option>
              <option value="specular_hq">Specular HQ (business)</option>
            </select>
          </label>
          <label className="field bx-grow"><span>Its address (optional, HTTPS). Saving it approves that host for outbound notices.</span>
            <input className="input" type="url" inputMode="url" placeholder="https://ash.example.com" value={newUrl} onChange={(e) => setNewUrl(e.target.value)} />
          </label>
          <button type="button" className="btn primary" disabled={busy} onClick={create}>Create connection</button>
        </div>
        <button type="button" className="btn small ghost" disabled={busy} onClick={() => run(() => api("/api/bridge/owner", { body: { action: "bridge.synthetic" } }), "Synthetic test ran against a mock counterpart. See its sync history below.")}>
          Run synthetic test (mock, fictional data)
        </button>
      </section>

      {!st.connections.length && (
        <div className="panel bx-empty">
          <p><strong>No connected apps.</strong></p>
          <p className="hint">Entertainment OS works fully on its own. Connect Ash HQ or Specular HQ only if and when you want them to see selected information.</p>
        </div>
      )}

      {st.connections.map((c) => {
        const granted = new Set(c.scopes.map((s) => s.scope));
        const defs = scopeDefs[c.app] ?? [];
        const title = c.label;
        const provLabel = c.provenance;
        return (
          <section key={c.id} className={`panel bx-conn app-${c.app}`} aria-labelledby={`bx-c-${c.id}`} data-connection={c.id}>
            <div className="bx-row bx-between">
              <div className="bx-conn-head">
                <h2 id={`bx-c-${c.id}`}><span className={`bx-app-badge app-${c.app}`} aria-hidden="true">{c.app === "ash_hq" ? "AH" : c.app === "specular_hq" ? "SH" : "M"}</span>{title}<span className={`bx-prov p-${provLabel}`}>{PROV[provLabel]}</span></h2>
                <div className="hint">{APP_NAME[c.app]} · {c.state} · last successful sync: {when(c.lastSuccessfulSync)} · outbound: {c.outbound}</div>
                <div className="bx-counts" aria-label="Outgoing events">
                  {c.queue.pending > 0 && <span className="bx-count">{c.queue.pending} pending</span>}
                  {c.queue.failed > 0 && <span className="bx-count warn">{c.queue.failed} failed (retrying)</span>}
                  {c.queue.suspended > 0 && <span className="bx-count">{c.queue.suspended} suspended</span>}
                  {c.queue.cancelled > 0 && <span className="bx-count muted">{c.queue.cancelled} cancelled</span>}
                  {c.queue.rejected + c.queue.conflicts > 0 && <span className="bx-count warn">{c.queue.rejected + c.queue.conflicts} refused by the other app</span>}
                </div>
                {c.errorExplained && <p className="bx-error" role="status">{c.errorExplained}</p>}
              </div>
              <button type="button" className="btn small" aria-expanded={open === c.id} onClick={() => toggleOpen(c)}>{open === c.id ? "Close" : "Manage"}</button>
            </div>
            {open === c.id && (
              <div className="bx-stack">
                <div className="chips bx-tabs" role="tablist" aria-label="Connection sections">
                  {(["permissions", "activity", "copies", "settings"] as Tab[]).map((t) => (
                    <button key={t} type="button" role="tab" className="chip" aria-selected={tab === t} aria-pressed={tab === t} onClick={() => setTab(t)}>
                      {t === "permissions" ? "Permissions" : t === "activity" ? "Sync history" : t === "copies" ? `Received copies (${c.importedCopies})` : "Settings"}
                    </button>
                  ))}
                </div>

                {tab === "permissions" && (c.status !== "revoked" ? (
                  <>
                    <fieldset className="bx-scopes">
                      <legend>What {APP_NAME[c.app]} may read from here</legend>
                      {defs.filter((d) => d.direction === "export").map((d) => (
                        <label key={d.scope} className="bx-scope">
                          <span className="switch"><input type="checkbox" checked={granted.has(d.scope)} disabled={busy} onChange={(e) => scopeToggle(c, d.scope, e.target.checked)} /><span /></span>
                          <span>{d.label}<span className="hint bx-mono"> {d.scope}</span></span>
                        </label>
                      ))}
                    </fieldset>
                    <fieldset className="bx-scopes">
                      <legend>What this app accepts from {APP_NAME[c.app]} (kept as separate copies)</legend>
                      {defs.filter((d) => d.direction === "import").map((d) => (
                        <label key={d.scope} className="bx-scope">
                          <span className="switch"><input type="checkbox" checked={granted.has(d.scope)} disabled={busy} onChange={(e) => scopeToggle(c, d.scope, e.target.checked)} /><span /></span>
                          <span>{d.label}<span className="hint bx-mono"> {d.scope}</span></span>
                        </label>
                      ))}
                    </fieldset>
                    <p className="hint">Revoking a permission works on its own, without disconnecting: queued notices for it are cancelled and never sent, and copies received under it stop being used immediately.</p>
                    {wl[c.id] && granted.has("entertainment.watchlist.read") && (
                      <fieldset className="bx-scopes">
                        <legend>Which watchlists are shared</legend>
                        <label className="bx-check"><input type="checkbox" checked={wl[c.id].queue} onChange={async (e) => setWl({ ...wl, [c.id]: await eco("bridge.watchlists", { id: c.id, queue: e.target.checked }) })} /> Your Up next queue</label>
                        {lists.map((l) => (
                          <label key={l.id} className="bx-check"><input type="checkbox" checked={wl[c.id].lists.includes(l.id)} onChange={async (e) => setWl({ ...wl, [c.id]: await eco("bridge.watchlists", { id: c.id, lists: e.target.checked ? [...wl[c.id].lists, l.id] : wl[c.id].lists.filter((x) => x !== l.id) }) })} /> {l.name}</label>
                        ))}
                      </fieldset>
                    )}
                  </>
                ) : (
                  <p className="hint">Revoked. This connection never syncs again; create a new one if you want to reconnect.</p>
                ))}

                {tab === "activity" && hist?.id === c.id && (
                  <div className="bx-stack">
                    <div className="chips" role="group" aria-label="Filter sync history">
                      {(["all", "waiting", "problems", "cancelled"] as const).map((f) => (
                        <button key={f} type="button" className="chip" aria-pressed={hist.filter === f} onClick={() => loadHistory(c.id, 1, f)}>{f === "all" ? "All" : f === "waiting" ? "Pending" : f === "problems" ? "Failed / refused" : "Cancelled / suspended"}</button>
                      ))}
                    </div>
                    {!hist.items.length ? <p className="hint bx-empty">Nothing here yet.</p> : (
                      <ul className="bx-rows bx-history" data-testid="sync-history">
                        {hist.items.map((h) => (
                          <li key={h.id} className={`bx-ev s-${h.status}`}>
                            <span className={`bx-ev-status s-${h.status}`}>{h.status.replace("_", " ")}</span>
                            <span className="bx-ev-main">{h.direction === "in" ? "← incoming" : "→ outgoing"} · {h.type} · {h.resource}<span className="hint"> · {when(h.created_at)}{h.attempts > 1 ? ` · ${h.attempts} attempts` : ""}{h.next_attempt_at && (h.status === "failed" || h.status === "pending") ? ` · next try ${when(h.next_attempt_at)}` : ""}</span>
                              {(h.error || h.explained) && <span className="hint bx-ev-why">{h.error ?? h.explained}</span>}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                    {hist.total > 50 && (
                      <div className="bx-row"><button type="button" className="btn small" disabled={hist.page <= 1} onClick={() => loadHistory(c.id, hist.page - 1, hist.filter)}>Newer</button><button type="button" className="btn small" disabled={hist.page * 50 >= hist.total} onClick={() => loadHistory(c.id, hist.page + 1, hist.filter)}>Older</button></div>
                    )}
                    {c.checkpoints.length > 0 && (
                      <div>
                        <h3>Feed checkpoints acknowledged by {APP_NAME[c.app]}</h3>
                        <ul className="bx-rows">{c.checkpoints.map((k) => <li key={k.resource} className="hint">{k.resource}: {when(k.acknowledgedAt)}{k.snapshotComplete ? " · initial snapshot complete" : ""}</li>)}</ul>
                      </div>
                    )}
                  </div>
                )}

                {tab === "copies" && copies?.id === c.id && (
                  <div className="bx-stack">
                    <fieldset className="bx-scopes">
                      <legend>When a permission is withdrawn, copies received under it are…</legend>
                      {(["keep", "hide", "delete"] as Retention[]).map((r) => (
                        <label key={r} className="bx-check"><input type="radio" name={`ret-${c.id}`} checked={c.retention === r} disabled={busy} onChange={() => run(() => eco("bridge.retention", { id: c.id, retention: r }), "Retention choice saved.")} /> {r === "keep" ? "Kept as retained historical copies (visible, never used)" : r === "hide" ? "Kept but hidden" : "Deleted"}</label>
                      ))}
                    </fieldset>
                    {!copies.items.length && !copies.hidden ? <p className="hint bx-empty">No copies received from {APP_NAME[c.app]}.</p> : (
                      <ul className="bx-rows">
                        {copies.items.map((x) => (
                          <li key={x.id} className={`bx-copy st-${x.state}`}>
                            <span className={`bx-copy-state st-${x.state}`}>{STATE_LABEL[x.state]}</span>
                            <span>{x.kind.replace(/_/g, " ")} · {summarise(x)}</span>
                            <span className="hint">{x.provenance === "mock" ? "Mock" : "Live"} · {when(x.updatedAt)}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                    {copies.hidden > 0 && <p className="hint">{copies.hidden} hidden cop{copies.hidden === 1 ? "y" : "ies"} (kept, not shown).</p>}
                  </div>
                )}

                {tab === "settings" && (c.status !== "revoked" ? (
                  <div className="bx-stack">
                    <div className="bx-row bx-wrap">
                      <button type="button" className="btn small" disabled={busy} onClick={async () => { const r = await run(() => eco<{ token: string }>("bridge.rotate", { id: c.id })); if (r) setToken({ label: title, token: r.token }); }}>New token</button>
                      <button type="button" className="btn small" disabled={busy} onClick={() => run(() => eco("bridge.pause", { id: c.id, paused: c.status !== "paused" }), c.status === "paused" ? "Resumed; held notices are released if still permitted." : "Paused; queued notices are held.")}>{c.status === "paused" ? "Resume" : "Pause"}</button>
                      {c.baseUrl && <button type="button" className="btn small" disabled={busy} onClick={() => run(() => api<{ result: { delivered: number; failed: number; cancelled: number; state: string; message?: string } }>("/api/bridge/owner", { body: { action: "bridge.sync", id: c.id } }), (r) => r.result.state === "ok" ? `Sent: ${r.result.delivered} acknowledged, ${r.result.failed} not acknowledged, ${r.result.cancelled} cancelled.` : `Nothing sent (${r.result.message ?? r.result.state}).`)}>Send pending notices now</button>}
                      {c.baseUrl && <button type="button" className="btn small" disabled={busy} onClick={() => run(() => eco("bridge.reauthorize", { id: c.id }), "Host approved again; failed notices will be retried.")}>Re-authorise</button>}
                      <button type="button" className="btn small danger" onClick={() => { setKeep(c.retention); setDisc(c); }}>Disconnect…</button>
                    </div>
                    <p className="hint">Approved host: {c.allowedHost ?? "none"}{c.tokenExpiresAt ? ` · token expires ${new Date(c.tokenExpiresAt).toLocaleDateString()}` : ""}</p>
                    <form className="bx-row bx-wrap" onSubmit={(e) => { e.preventDefault(); const v = (new FormData(e.currentTarget).get("t") as string) || null; run(() => eco("bridge.outboundToken", { id: c.id, token: v }), v ? "Token stored encrypted." : "Token removed."); e.currentTarget.reset(); }}>
                      <label className="field bx-grow"><span>Token issued by {APP_NAME[c.app]} (for outbound notices; stored encrypted){c.hasOutboundToken ? " — set" : ""}</span><input className="input" name="t" type="password" autoComplete="off" minLength={20} /></label>
                      <button type="submit" className="btn small">Save</button>
                    </form>
                  </div>
                ) : <p className="hint">Revoked on {when(c.lastActivity)}. Copies: {c.copies.retained} retained, {c.copies.hidden} hidden.</p>)}
              </div>
            )}
          </section>
        );
      })}

      <section className="panel" aria-labelledby="bx-sugg">
        <h2 id="bx-sugg">From Ash HQ: free time and context</h2>
        <p className="hint">Only what you currently allow, and only while it&apos;s fresh. Read-only hints: nothing is added to your plans, queue, goals or calendar.</p>
        {!anySugg ? <p className="hint bx-empty">Nothing from Ash HQ right now.</p> : (
          <ul className="bx-rows">
            {leisure.hint && <li className="bx-hint-row"><strong>Planner hint:</strong> {leisure.hint.suggestion ? <><a href={leisure.hint.suggestion.href}>{leisure.hint.suggestion.title}</a> — {leisure.hint.suggestion.what}. </> : null}<span className="hint">{leisure.hint.note}</span></li>}
            {leisure.windows.map((w) => <li key={w.id}>Free {w.date ?? (w.weekday != null ? DAYS[w.weekday] : "daily")} {w.start}–{w.end} <span className="hint">{w.tz} · next {when(w.startsAt)} · ~{w.usableMinutes} min{w.validUntil ? ` · valid until ${when(w.validUntil)}` : ""} · {w.provenance === "mock" ? "Mock" : "Live"}</span></li>)}
            {sugg.vacations.map((v) => <li key={v.id}>Vacation: {v.from} → {v.to} {v.label ?? ""} <span className="hint">{v.provenance === "mock" ? "Mock" : "Live"}</span></li>)}
          </ul>
        )}
      </section>

      <section className="panel" aria-labelledby="bx-research">
        <h2 id="bx-research">Research for Specular HQ</h2>
        <p className="hint">Franchise research possibilities. Approving one shares it with Specular HQ (if you allowed research) as a suggestion — never an assignment, deadline or schedule. Ratings, history, journal and preferences are never included.</p>
        {!research.suggestions.length && !research.approved.length ? <p className="hint bx-empty">No research suggestions. They appear when a franchise you flagged or Specular HQ asked about has a release coming.</p> : (
          <ul className="bx-rows">
            {research.suggestions.map((s) => {
              const ok = research.approved.some((a) => a.key === s.key);
              return (
                <li key={s.key} className="bx-item">
                  <div className="bx-item-head">
                    <div><strong>{s.title}</strong> <span className="hint">({s.franchise}) · {s.release ?? "date TBA"}{s.precision !== "day" ? ` (${s.precision})` : ""}</span><div className="hint">{s.why} Not an assignment.</div></div>
                    {ok ? <button type="button" className="btn small ghost" disabled={busy} onClick={() => run(() => eco("bridge.research.unapprove", { key: s.key }), "Withdrawn; Specular HQ gets a removal.")}>Withdraw</button> : <button type="button" className="btn small" disabled={busy} onClick={() => run(() => eco("bridge.research.approve", { key: s.key }), "Approved for Specular HQ (a suggestion only).")}>Approve for Specular HQ</button>}
                  </div>
                </li>
              );
            })}
            {research.approved.filter((a) => !research.suggestions.some((s) => s.key === a.key)).map((a) => (
              <li key={a.key} className="bx-item"><div className="bx-item-head"><div><strong>{a.title}</strong> <span className="hint">({a.franchise}) · approved {when(a.approvedAt)}</span></div><button type="button" className="btn small ghost" disabled={busy} onClick={() => run(() => eco("bridge.research.unapprove", { key: a.key }), "Withdrawn.")}>Withdraw</button></div></li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel bx-work" aria-labelledby="bx-work">
        <h2 id="bx-work">Work items from Specular HQ</h2>
        <p className="hint">{work.note} Kept apart from your personal library, search and recommendations.</p>
        {!work.priorities.length && !work.requests.length && !work.context.length ? <p className="hint bx-empty">No work items.</p> : (
          <ul className="bx-rows">
            {work.requests.map((r) => <li key={r.id} className="bx-item"><strong>Research request:</strong> {r.topic}{r.franchise ? ` (${r.franchise})` : ""}{r.priority ? ` · ${r.priority}` : ""}{r.detail ? <div className="hint">{r.detail}</div> : null}<span className="hint"> · {r.provenance === "mock" ? "Mock" : "Live"}</span></li>)}
            {work.priorities.map((r) => <li key={r.id} className="bx-item"><strong>Research priority:</strong> {r.topic}{r.priority ? ` · ${r.priority}` : ""}<span className="hint"> · {r.provenance === "mock" ? "Mock" : "Live"}</span></li>)}
            {work.context.map((r) => <li key={r.id} className="bx-item"><strong>Context:</strong> {r.topic}<div className="hint">{r.summary}</div></li>)}
          </ul>
        )}
      </section>

      <Sheet open={!!token} onClose={() => setToken(null)} title="Copy this token now">
        {token && (
          <div className="bx-stack">
            <p>Paste it into {token.label}. It is shown only once; only a fingerprint is stored here.</p>
            <code className="bx-token">{token.token}</code>
            <div className="bx-row"><button type="button" className="btn primary" onClick={() => navigator.clipboard?.writeText(token.token).then(() => push("ok", "Copied."), () => push("error", "Couldn't copy; select it manually."))}>Copy</button><button type="button" className="btn ghost" onClick={() => setToken(null)}>Done</button></div>
          </div>
        )}
      </Sheet>
      <Sheet open={!!disc} onClose={() => setDisc(null)} title={`Disconnect ${disc?.label ?? ""}?`}>
        {disc && (
          <div className="bx-stack">
            <p>Access stops immediately: its token and every permission are revoked, and {disc.queue.pending + disc.queue.failed + disc.queue.suspended} queued notice(s) are cancelled — never sent. Your own records are not touched.</p>
            <p className="hint">Anything already delivered stays in {APP_NAME[disc.app]} under its own rules; this app can&apos;t delete remote copies. A removal notice is not sent after disconnecting.</p>
            <fieldset className="bx-scopes">
              <legend>Copies received from {APP_NAME[disc.app]} ({disc.importedCopies})</legend>
              <label className="bx-check"><input type="radio" name="keep" checked={keep === "keep"} onChange={() => setKeep("keep")} /> Keep them as retained historical copies (never used)</label>
              <label className="bx-check"><input type="radio" name="keep" checked={keep === "hide"} onChange={() => setKeep("hide")} /> Keep them hidden</label>
              <label className="bx-check"><input type="radio" name="keep" checked={keep === "delete"} onChange={() => setKeep("delete")} /> Delete them</label>
            </fieldset>
            <div className="bx-row"><button type="button" className="btn danger" disabled={busy} onClick={async () => { await run(() => eco("bridge.disconnect", { id: disc.id, retention: keep }), "Disconnected."); setDisc(null); }}>Disconnect</button><button type="button" className="btn ghost" onClick={() => setDisc(null)}>Cancel</button></div>
          </div>
        )}
      </Sheet>
    </div>
  );
}

function summarise(x: Copy): string {
  const d = x.data ?? {};
  const s = (k: string) => (typeof d[k] === "string" ? (d[k] as string) : null);
  if (x.kind === "leisure_window") return `${s("date") ?? (typeof d.weekday === "number" ? DAYS[d.weekday as number] : "daily")} ${s("start")}–${s("end")} ${s("tz") ?? ""}`;
  if (x.kind === "vacation") return `${s("from")} → ${s("to")}`;
  if (x.kind === "shared_interest") return `${s("name")} (with ${Array.isArray(d.people) ? (d.people as string[]).join(", ") : ""})`;
  return s("name") ?? s("title") ?? s("topic") ?? x.originId;
}
