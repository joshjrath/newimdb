import Link from "next/link";
import { getDb } from "@/lib/db";

/**
 * Switch between the three independent apps. Shows honestly whether each counterpart is connected;
 * links out only to an address you configured on an active connection. No shared sign-in: each app
 * asks for its own. (Mounting it in the shell is an integration step.)
 */
type Row = { app: string; base_url: string | null; status: string };
export function AppSwitcher() {
  let rows: Row[] = [];
  try {
    rows = getDb().prepare(`SELECT app, base_url, status FROM bridge_connection WHERE status <> 'revoked' ORDER BY id DESC`).all() as Row[];
  } catch {
    rows = [];
  }
  const apps = [
    { key: "entertainment_os", name: "Entertainment OS", blurb: "This app", initials: "EO" },
    { key: "ash_hq", name: "Ash HQ", blurb: "Life OS", initials: "AH" },
    { key: "specular_hq", name: "Specular HQ", blurb: "Business", initials: "SH" },
  ];
  return (
    <details className="app-switcher">
      <summary aria-label="Switch app"><span className="bx-app-badge app-entertainment_os" aria-hidden="true">EO</span><span className="sr-only">Switch app</span></summary>
      <ul role="list">
        {apps.map((a) => {
          if (a.key === "entertainment_os") return <li key={a.key}><span className={`bx-app-badge app-${a.key}`} aria-hidden="true">{a.initials}</span><span><strong>{a.name}</strong><span className="hint"> · {a.blurb}</span></span><span className="badge ok">Here</span></li>;
          const c = rows.find((r) => r.app === a.key);
          const href = c && c.status === "active" && c.base_url ? c.base_url : null;
          return (
            <li key={a.key}>
              <span className={`bx-app-badge app-${a.key}`} aria-hidden="true">{a.initials}</span>
              <span><strong>{a.name}</strong><span className="hint"> · {a.blurb}</span></span>
              {href ? <a className="btn small" href={href} rel="noopener noreferrer" aria-label={`Open ${a.name} (separate sign-in)`}>Open ↗</a> : <Link className="btn small ghost" href="/studio/connections">{c ? (c.status === "paused" ? "Paused" : "No address") : "Not connected"}</Link>}
            </li>
          );
        })}
        <li className="app-switcher-foot"><span className="hint">Separate apps, separate sign-ins. Nothing is shared unless you allow it in Connected apps.</span></li>
      </ul>
    </details>
  );
}
