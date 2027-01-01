import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { listQueue, backlogInsights } from "@/lib/repo/eco/queue";
import { listSpaces } from "@/lib/repo/eco/spaces";
import { QueueBoard } from "@/components/eco/queue/QueueBoard";
import { TonightPanel, TravelPanel } from "@/components/eco/queue/Planners";
import { BacklogPanel } from "@/components/eco/queue/BacklogPanel";

export const metadata = { title: "Queue" };

export default async function QueuePage() {
  await requireOwnerPage("/queue");
  const spaces = listSpaces().filter((s) => !s.archived).map((s) => ({ id: s.id, name: s.name }));
  return (
    <Shell active="queue">
      <header className="page-head">
        <div>
          <h1>Queue</h1>
          <p className="sub">What&apos;s next, across films, shows, anime, games, books, manga and comics. Drag to reorder, or use the move buttons.</p>
        </div>
      </header>
      <div className="q-layout">
        <QueueBoard initial={listQueue()} />
        <aside className="q-side stack">
          <TonightPanel spaces={spaces} />
          <TravelPanel />
          <BacklogPanel data={backlogInsights()} />
        </aside>
      </div>
    </Shell>
  );
}
