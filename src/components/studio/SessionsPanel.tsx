"use client";
import { useEffect, useState } from "react";
import { api } from "@/lib/client/api";
import { useAction } from "../useAction";

type S = { createdAt: string; expiresAt: string; userAgent: string | null; current: boolean };

/** Devices signed in to your library, and a way to sign out all the others. */
export function SessionsPanel() {
  const [list, setList] = useState<S[] | null>(null);
  const { busy, run } = useAction();
  useEffect(() => {
    api<{ sessions: S[] }>("/api/auth/sessions").then((r) => setList(r.sessions), () => setList([]));
  }, []);
  const others = (list ?? []).filter((s) => !s.current).length;
  return (
    <section className="panel" aria-labelledby="sess-h">
      <header>
        <h2 id="sess-h">Signed-in devices</h2>
      </header>
      {list === null ? <p className="hint">Loading…</p> : (
        <ul className="plain-list">
          {list.map((s, i) => (
            <li key={i}>
              <b>{s.current ? "This device" : (s.userAgent ?? "Unknown device").replace(/\(.*?\)/g, "").slice(0, 60)}</b>{" "}
              <span className="hint">since {s.createdAt.slice(0, 10)}, until {s.expiresAt.slice(0, 10)}</span>
            </li>
          ))}
        </ul>
      )}
      <div>
        <button
          className="btn danger"
          disabled={busy || !others}
          onClick={async () => {
            if (!confirm(`Sign out ${others} other device${others === 1 ? "" : "s"}?`)) return;
            const r = await run(() => api<{ ended: number }>("/api/auth/sessions", { method: "DELETE" }), { ok: (r) => `Signed out ${r.ended} other device${r.ended === 1 ? "" : "s"}.` });
            if (r) setList((l) => (l ?? []).filter((s) => s.current));
          }}
        >
          Sign out everywhere else
        </button>
      </div>
    </section>
  );
}
