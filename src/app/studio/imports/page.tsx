import Link from "next/link";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { ImportsClient } from "@/components/s4/bridge/ImportsClient";
import { sourceStatuses } from "@/lib/s4/imports/status";
import { listBatches } from "@/lib/s4/imports/engine";

export const metadata = { title: "Imports" };
export const dynamic = "force-dynamic";

export default async function ImportsPage() {
  await requireOwnerPage("/studio/imports");
  return (
    <Shell active="studio">
      <div className="page-head">
        <div>
          <h1>Imports</h1>
          <p className="hint">Bring in history from Steam, PlayStation, Xbox, AniList, MyAnimeList, Letterboxd, Goodreads and The StoryGraph — previewed first, never overwriting what you entered.</p>
        </div>
        <Link className="btn" href="/studio/connections">Connected apps</Link>
      </div>
      <ImportsClient sources={sourceStatuses()} initialBatches={listBatches() as never} />
    </Shell>
  );
}
