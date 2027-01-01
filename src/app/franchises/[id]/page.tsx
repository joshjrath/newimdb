import { notFound } from "next/navigation";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { getFranchise, relationsFor, type RelationView } from "@/lib/repo/eco/franchises";
import { RepoError } from "@/lib/errors";
import { FranchiseDetail } from "@/components/eco/social/FranchiseDetail";
import { UniverseExplorer } from "@/components/s4/anime/UniverseExplorer";
import { universeView } from "@/lib/s4/anime/universe";
import { SubjectNotes } from "@/components/s4/memory/SubjectNotes";
import { UniversePersonal } from "@/components/s5/ux/UniversePersonal";
import { franchisePersonal, franchiseInsightsSlot } from "@/lib/s5/ux/universe";
import { JournalFor } from "@/components/s5/journal/JournalFor";

export const metadata = { title: "Franchise" };
export const dynamic = "force-dynamic";

export default async function FranchisePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requireOwnerPage(`/franchises/${id}`);
  let f;
  try {
    f = getFranchise(Number(id));
  } catch (e) {
    if (e instanceof RepoError) notFound();
    throw e;
  }
  const memberIds = new Set(f.members.map((m) => m.mediaId));
  const connections = new Map<number, RelationView & { fromTitle: string }>();
  const related = new Map<number, RelationView["other"] & { via: string; relation: string }>();
  for (const m of f.members) {
    for (const r of relationsFor(m.mediaId, { includeHidden: true })) {
      if (memberIds.has(r.other.id)) {
        if (!connections.has(r.id)) connections.set(r.id, { ...r, fromTitle: m.title });
      } else if (!r.hidden && !related.has(r.other.id)) related.set(r.other.id, { ...r.other, via: m.title, relation: r.relation });
    }
  }
  const v = universeView(f.id);
  return (
    <Shell active="franchises">
      <FranchiseDetail initial={f} connections={[...connections.values()]} related={[...related.values()].slice(0, 24)} />
      <UniversePersonal p={franchisePersonal(f.id)} completion={v.completion} insights={franchiseInsightsSlot(f.id)} franchiseId={f.id} />
      <UniverseExplorer v={v} />
      <SubjectNotes subject="franchise" id={f.id} name={f.name} />
      <JournalFor subject="franchise" id={f.id} name={f.name} />
    </Shell>
  );
}
