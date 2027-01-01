import Link from "next/link";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { ConnectionsClient } from "@/components/s4/bridge/ConnectionsClient";
import { AppSwitcher } from "@/components/s4/bridge/AppSwitcher";
import { bridgeStatus } from "@/lib/s4/bridge/status";
import { allowedScopes } from "@/lib/s4/bridge/protocol";
import { leisureWindows, researchPriorities, researchSuggestions, vacations } from "@/lib/s4/bridge/suggestions";
import { approvedResearch, specularWorkItems } from "@/lib/s5/bridge/research";
import { activeLeisureWindows, leisureHint } from "@/lib/s5/bridge/leisure";
import { getDb } from "@/lib/db";

export const metadata = { title: "Connected apps" };
export const dynamic = "force-dynamic";

export default async function ConnectionsPage() {
  await requireOwnerPage("/studio/connections");
  const db = getDb();
  const lists = db.prepare(`SELECT id, name FROM list ORDER BY name LIMIT 200`).all() as { id: number; name: string }[];
  const now = new Date();
  return (
    <Shell active="studio">
      <div className="page-head bx-page-head">
        <div>
          <h1>Connected apps</h1>
          <p className="hint">Ecosystem Bridge (provisional): share selected, read-only information with Ash HQ and Specular HQ. Each app stays independent.</p>
        </div>
        <div className="bx-row"><AppSwitcher /><Link className="btn" href="/studio/imports">Imports</Link></div>
      </div>
      <ConnectionsClient
        initial={bridgeStatus(db) as never}
        scopeDefs={{ ash_hq: allowedScopes("ash_hq"), specular_hq: allowedScopes("specular_hq"), mock: allowedScopes("mock") }}
        lists={lists}
        initialSuggestions={{ leisureWindows: leisureWindows(db), vacations: vacations(db), researchPriorities: researchPriorities(db), researchSuggestions: researchSuggestions(db) } as never}
        initialResearch={{ suggestions: researchSuggestions(db), approved: approvedResearch(db) } as never}
        initialWork={specularWorkItems(db) as never}
        initialLeisure={{ windows: activeLeisureWindows(now, db), hint: leisureHint(now, db) } as never}
      />
    </Shell>
  );
}
