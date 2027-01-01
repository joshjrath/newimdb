import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { listSpaces } from "@/lib/repo/eco/spaces";
import { listPeople } from "@/lib/repo/people";
import { TogetherIndex } from "@/components/eco/social/TogetherIndex";

export const metadata = { title: "Together" };

export default async function TogetherPage() {
  await requireOwnerPage("/together");
  return (
    <Shell active="together">
      <header className="page-head">
        <div>
          <h1>Together</h1>
          <p className="sub">Shared spaces for the things you watch, play and read with other people. Shared progress is kept separate from your own.</p>
        </div>
      </header>
      <TogetherIndex initial={listSpaces()} people={listPeople().map((p) => p.name)} />
    </Shell>
  );
}
