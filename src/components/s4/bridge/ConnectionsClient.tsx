"use client";

import { useCallback, useState } from "react";
import { eco } from "@/lib/client/eco";
import { api } from "@/lib/client/api";
import { useToast } from "@/components/Toasts";
import { Sheet } from "@/components/ui/Sheet";

type App = "ash_hq" | "specular_hq" | "mock";
interface ScopeDef { scope: string; direction: "export" | "import"; resource: string; label: string }
interface Conn {
  id: number; uid: string; app: App; label: string; baseUrl: string | null; status: string; state: string; tokenExpiresAt: string | null; lastActivity: string | null;
  scopes: { scope: string; direction: string }[]; importedCopies: number; outbound: string; mock: boolean; hasOutboundToken: boolean;
}
interface Status { protocol: { version: string; status: string }; outboundKey: string; connections: Conn[] }
interface HistoryItem { id: number; direction: string; type: string; resource: string; resource_id: string; status: string; error: string | null; created_at: string }
interface Suggestions { leisureWindows: { id: string; origin: App; weekday?: number | null; date?: string | null; start: string; end: string; tz: string }[]; vacations: { id: string; origin: App; from: string; to: string; label?: string }[]; researchPriorities: { id: string; origin: App; topic: string; priority?: string }[]; researchSuggestions: { key: string; franchise: string; title: string; release: string | null; precision: string; why: string }[] }

const APP_NAME: Record<App, string> = { ash_hq: "Ash HQ", specular_hq: "Specular HQ", mock: "Mock counterpart" };
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function ConnectionsClient({ initial, scopeDefs, lists, initialSuggestions }: { initial: Status; scopeDefs: Record<App, ScopeDef[]>; lists: { id: number; name: string }[]; initialSuggestions: Suggestions }) {
  const { push } = useToast();
  const [st, setSt] = useState(initial);
  const [sugg, setSugg] = useState(initialSuggestions);
  const [newApp, setNewApp] = useState<App>("ash_hq");
  const [newUrl, setNewUrl] = useState("");
  const [token, setToken] = useState<{ label: string; token: string } | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [hist, setHist] = useState<{ id: number; items: HistoryItem[]; total: number; page: number } | null>(null);
  const [disc, setDisc] = useState<Conn | null>(null);
  const [keep, setKeep] = useState(true);
  const [wl, setWl] = useState<Record<number, { queue: boolean; lists: number[] }>>({});
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    setSt(await eco<Status>("bridge.status", {}));
    setSugg(await eco<Suggestions>("bridge.suggestions", {}));
  }, []);
  const run = async <T,>(fn: () => Promise<T>, ok?: string) => {
    setBusy(true);
    try {
      const r = await fn();
      if (ok) push("ok", ok);
      await refresh();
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
  async function loadHistory(id: number, page = 1) {
    const r = await eco<{ items: HistoryItem[]; total: number; page: number }>("bridge.history", { id, page });
    setHist({ id, ...r });
  }
  async function toggleOpen(c: Conn) {
    const next = open === c.id ? null : c.id;
    setOpen(next);
    if (next) {
      loadHistory(c.id).catch(() => {});
      if (c.app !== "specular_hq") setWl({ ...wl, [c.id]: await eco("bridge.watchlists", { id: c.id }) });
    }
  }

  return (
    <div className="bx-stack">
      <section className="panel bx-banner" aria-label="Protocol status">
        <strong>Provisional protocol v{st.protocol.version}.</strong> Ash HQ and Specular HQ haven&apos;t agreed a shared specification yet, so this is a provisional interface tested against synthetic counterparts. Each app keeps its own data, sign-in and backups; nothing is merged.
        <div className="hint">Outbound notifications: {st.outboundKey === "configured" ? "encryption key configured" : "not configured (BRIDGE_SECRET_KEY unset) — other apps can still pull the feeds you allow"}.</div>
      </section>

      <section className="panel" aria-labelledby="bx-new">
        <h2 id="bx-new">Connect an app</h2>
        <p className="hint">You get a token to paste into the other app. Nothing is shared until you switch on individual permissions below. All permissions are read-only.</p>
        <div className="bx-row bx-wrap">
          <label className="field"><span>App</span>
            <select className="select" value={newApp} onChange={(e) => setNewApp(e.target.value as App)}>
              <option value="ash_hq">Ash HQ (life OS)</option>
              <option value="specular_hq">Specular HQ (business)</option>
            </select>
          </label>
          <label className="field bx-grow"><span>Its address (optional, HTTPS)</span>
            <input className="input" type="url" inputMode="url" placeholder="https://ash.example.com" value={newUrl} onChange={(e) => setNewUrl(e.target.value)} />
          </label>
          <button type="button" className="btn primary" disabled={busy} onClick={create}>Create connection</button>
        </div>
        <button type="button" className="btn small ghost" disabled={busy} onClick={() => run(() => api("/api/bridge/owner", { body: { action: "bridge.synthetic" } }), "Synthetic test ran against a mock counterpart. See its sync history below.")}>
          Run synthetic test (mock, fictional data)
        </button>
      </section>

      {!st.connections.length && <p className="hint panel">No connected apps. This app works fully on its own.</p>}

      {st.connections.map((c) => {
        const granted = new Set(c.scopes.map((s) => s.scope));
        const defs = scopeDefs[c.app] ?? [];
        return (
          <section key={c.id} className={`panel bx-conn app-${c.app}`} aria-labelledby={`bx-c-${c.id}`}>
            <div className="bx-row bx-between">
              <div>
                <h2 id={`bx-c-${c.id}`}><span className={`bx-app-dot app-${c.app}`} aria-hidden="true" />{c.label}{c.mock && <span className="badge warn">Mock</span>}</h2>
                <div className="hint">{APP_NAME[c.app]} · {c.state} · {c.lastActivity ? `last activity ${new Date(c.lastActivity).toLocaleString()}` : "no activity yet"} · outbound: {c.outbound}</div>
                {c.tokenExpiresAt && c.status !== "revoked" && <div className="hint">Token expires {new Date(c.tokenExpiresAt).toLocaleDateString()}</div>}
              </div>
              <button type="button" className="btn small" aria-expanded={open === c.id} onClick={() => toggleOpen(c)}>{open === c.id ? "Close" : "Manage"}</button>
            </div>
            {open === c.id && (
              <div className="bx-stack">
                {c.status !== "revoked" ? (
                  <>
                    <fieldset className="bx-scopes">
                      <legend>What {APP_NAME[c.app]} may read from here</legend>
                      {defs.filter((d) => d.direction === "export").map((d) => (
                        <label key={d.scope} className="bx-scope">
                          <span className="switch"><input type="checkbox" checked={granted.has(d.scope)} disabled={busy} onChange={(e) => run(() => eco("bridge.scope", { id: c.id, scope: d.scope, granted: e.target.checked }))} /><span /></span>
                          <span>{d.label}<span className="hint bx-mono"> {d.scope}</span></span>
                        </label>
                      ))}
                    </fieldset>
                    <fieldset className="bx-scopes">
                      <legend>What this app accepts from {APP_NAME[c.app]} (kept as separate copies)</legend>
                      {defs.filter((d) => d.direction === "import").map((d) => (
                        <label key={d.scope} className="bx-scope">
                          <span className="switch"><input type="checkbox" checked={granted.has(d.scope)} disabled={busy} onChange={(e) => run(() => eco("bridge.scope", { id: c.id, scope: d.scope, granted: e.target.checked }))} /><span /></span>
                          <span>{d.label}<span className="hint bx-mono"> {d.scope}</span></span>
                        </label>
                      ))}
                    </fieldset>
                    {wl[c.id] && granted.has("entertainment.watchlist.read") && (
                      <fieldset className="bx-scopes">
                        <legend>Which watchlists are shared</legend>
                        <label className="bx-check"><input type="checkbox" checked={wl[c.id].queue} onChange={async (e) => setWl({ ...wl, [c.id]: await eco("bridge.watchlists", { id: c.id, queue: e.target.checked }) })} /> Your Up next queue</label>
                        {lists.map((l) => (
                          <label key={l.id} className="bx-check"><input type="checkbox" checked={wl[c.id].lists.includes(l.id)} onChange={async (e) => setWl({ ...wl, [c.id]: await eco("bridge.watchlists", { id: c.id, lists: e.target.checked ? [...wl[c.id].lists, l.id] : wl[c.id].lists.filter((x) => x !== l.id) }) })} /> {l.name}</label>
                        ))}
                      </fieldset>
                    )}
                    <div className="bx-row bx-wrap">
                      <button type="button" className="btn small" disabled={busy} onClick={async () => { const r = await run(() => eco<{ token: string }>("bridge.rotate", { id: c.id })); if (r) setToken({ label: c.label, token: r.token }); }}>New token</button>
                      <button type="button" className="btn small" disabled={busy} onClick={() => run(() => eco("bridge.pause", { id: c.id, paused: c.status !== "paused" }))}>{c.status === "paused" ? "Resume" : "Pause"}</button>
                      {c.baseUrl && <button type="button" className="btn small" disabled={busy} onClick={() => run(() => api("/api/bridge/owner", { body: { action: "bridge.sync", id: c.id } }), "Sync attempted; see history.")}>Send pending notices now</button>}
                      <button type="button" className="btn small danger" onClick={() => { setKeep(true); setDisc(c); }}>Disconnect…</button>
                    </div>
                    <form className="bx-row bx-wrap" onSubmit={(e) => { e.preventDefault(); const v = (new FormData(e.currentTarget).get("t") as string) || null; run(() => eco("bridge.outboundToken", { id: c.id, token: v }), v ? "Token stored encrypted." : "Token removed."); e.currentTarget.reset(); }}>
                      <label className="field bx-grow"><span>Token issued by {APP_NAME[c.app]} (for outbound notices; stored encrypted){c.hasOutboundToken ? " — set" : ""}</span><input className="input" name="t" type="password" autoComplete="off" minLength={20} /></label>
                      <button type="submit" className="btn small">Save</button>
                    </form>
                  </>
                ) : (
                  <p className="hint">Revoked{c.importedCopies ? `; ${c.importedCopies} received copies were kept and are marked as from a disconnected app` : ""}.</p>
                )}
                {hist?.id === c.id && (
                  <div>
                    <h3>Sync history</h3>
                    {!hist.items.length ? <p className="hint">Nothing yet.</p> : (
                      <ul className="bx-rows bx-history">
                        {hist.items.map((h) => (
                          <li key={h.id}><span className={`badge ${h.status === "applied" || h.status === "delivered" ? "ok" : h.status === "pending" ? "" : "warn"}`}>{h.status}</span> {h.direction === "in" ? "←" : "→"} {h.type} · {h.resource} <span className="hint">{new Date(h.created_at).toLocaleString()}{h.error ? ` · ${h.error}` : ""}</span></li>
                        ))}
                      </ul>
                    )}
                    {hist.total > 50 && (
                      <div className="bx-row"><button type="button" className="btn small" disabled={hist.page <= 1} onClick={() => loadHistory(c.id, hist.page - 1)}>Newer</button><button type="button" className="btn small" disabled={hist.page * 50 >= hist.total} onClick={() => loadHistory(c.id, hist.page + 1)}>Older</button></div>
                    )}
                  </div>
                )}
              </div>
            )}
          </section>
        );
      })}

      <section className="panel" aria-labelledby="bx-sugg">
        <h2 id="bx-sugg">Suggestions from connected apps</h2>
        <p className="hint">Read-only hints. Nothing is added to your plans, queue, goals or calendar unless you do it yourself.</p>
        {!sugg.leisureWindows.length && !sugg.vacations.length && !sugg.researchSuggestions.length && !sugg.researchPriorities.length ? <p className="hint">None yet.</p> : (
          <ul className="bx-rows">
            {sugg.leisureWindows.map((w) => <li key={w.id}>Free time ({APP_NAME[w.origin] ?? w.origin}): {w.date ?? (w.weekday != null ? DAYS[w.weekday] : "")} {w.start}–{w.end} {w.tz}</li>)}
            {sugg.vacations.map((v) => <li key={v.id}>Vacation ({APP_NAME[v.origin] ?? v.origin}): {v.from} → {v.to} {v.label ?? ""}</li>)}
            {sugg.researchPriorities.map((r) => <li key={r.id}>Research topic ({APP_NAME[r.origin] ?? r.origin}): {r.topic}{r.priority ? ` · ${r.priority}` : ""}</li>)}
            {sugg.researchSuggestions.map((s) => <li key={s.key}>Research idea: {s.title} ({s.franchise}) — {s.release ?? "date TBA"}{s.precision !== "day" ? ` (${s.precision})` : ""}. {s.why} <em>Not an assignment.</em></li>)}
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
            <p>Access stops immediately: its token and all permissions are revoked. Your own records are not touched.</p>
            <fieldset className="bx-scopes">
              <legend>Copies received from {APP_NAME[disc.app]} ({disc.importedCopies})</legend>
              <label className="bx-check"><input type="radio" name="keep" checked={keep} onChange={() => setKeep(true)} /> Keep them, marked as from a disconnected app</label>
              <label className="bx-check"><input type="radio" name="keep" checked={!keep} onChange={() => setKeep(false)} /> Remove them</label>
            </fieldset>
            <div className="bx-row"><button type="button" className="btn danger" disabled={busy} onClick={async () => { await run(() => eco("bridge.disconnect", { id: disc.id, keepImported: keep }), "Disconnected."); setDisc(null); }}>Disconnect</button><button type="button" className="btn ghost" onClick={() => setDisc(null)}>Cancel</button></div>
          </div>
        )}
      </Sheet>
    </div>
  );
}
