import { notFound } from "next/navigation";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { getSpace, nextShared } from "@/lib/repo/eco/spaces";
import { listPeople } from "@/lib/repo/people";
import { RepoError } from "@/lib/errors";
import { SpaceDetail } from "@/components/eco/social/SpaceDetail";
import { togetherInsight } from "@/lib/intel/together";
import { TogetherIntel } from "@/components/intel/together/TogetherIntel";
import { AskBox } from "@/components/intel/assistant/AskBox";

export const metadata = { title: "Together" };

export default async function SpacePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requireOwnerPage(`/together/${id}`);
  let space;
  try {
    space = getSpace(Number(id));
  } catch (e) {
    if (e instanceof RepoError) notFound();
    throw e;
  }
  const insight = togetherInsight(space.id);
  const next = Object.fromEntries(space.items.filter((i) => i.list !== "done").map((i) => [i.mediaId, nextShared(space.id, i.mediaId)]));
  return (
    <Shell active="together">
      <SpaceDetail initial={space} next={next} people={listPeople().map((p) => p.name)} />
      <div className="ti-ask">
        <AskBox context={{ kind: "together", spaceId: space.id }} />
      </div>
      {insight.state === "unavailable" ? null : <TogetherIntel insight={insight} />}
    </Shell>
  );
}
