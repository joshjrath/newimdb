import { notFound } from "next/navigation";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { MatchupEditor } from "@/components/s5/play/Matchups";
import { PlayNav, SpoilerBanner } from "@/components/s5/play/shared";
import { getMatchup } from "@/lib/s5/play/matchups";
import { RepoError } from "@/lib/errors";

export const metadata = { title: "Matchup" };
export const dynamic = "force-dynamic";

export default async function MatchupPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id: raw } = await params;
  await requireOwnerPage(`/arena/matchups/${raw}`);
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) notFound();
  const reveal = (await searchParams).spoilers === "1";
  let m;
  try {
    m = getMatchup(id, { reveal });
  } catch (e) {
    if (e instanceof RepoError && e.code === "not_found") notFound();
    throw e;
  }
  return (
    <Shell active="arena">
      <PlayNav at="matchups" />
      <SpoilerBanner reveal={reveal} href={`/arena/matchups/${id}`} />
      <MatchupEditor key={`${m.id}-${reveal}`} initial={m} reveal={reveal} />
    </Shell>
  );
}
