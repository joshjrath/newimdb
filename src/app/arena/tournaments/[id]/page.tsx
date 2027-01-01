import { notFound } from "next/navigation";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { TournamentView } from "@/components/s5/play/TournamentView";
import { PlayNav, SpoilerBanner } from "@/components/s5/play/shared";
import { getTournament } from "@/lib/s5/play/tournaments";
import { RepoError } from "@/lib/errors";

export const metadata = { title: "Tournament" };
export const dynamic = "force-dynamic";

export default async function TournamentPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id: raw } = await params;
  await requireOwnerPage(`/arena/tournaments/${raw}`);
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) notFound();
  const reveal = (await searchParams).spoilers === "1";
  let t;
  try {
    t = getTournament(id, { reveal });
  } catch (e) {
    if (e instanceof RepoError && e.code === "not_found") notFound();
    throw e;
  }
  return (
    <Shell active="arena">
      <PlayNav at="tournaments" />
      <SpoilerBanner reveal={reveal} href={`/arena/tournaments/${id}`} />
      <TournamentView key={t.id} initial={t} reveal={reveal} />
    </Shell>
  );
}
