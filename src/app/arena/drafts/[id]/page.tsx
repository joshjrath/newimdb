import { notFound } from "next/navigation";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { DraftRoom } from "@/components/s5/play/DraftRoom";
import { PlayNav, SpoilerBanner } from "@/components/s5/play/shared";
import { getDraft } from "@/lib/s5/play/drafts";
import { RepoError } from "@/lib/errors";

export const metadata = { title: "Draft" };
export const dynamic = "force-dynamic";

export default async function DraftPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id: raw } = await params;
  await requireOwnerPage(`/arena/drafts/${raw}`);
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) notFound();
  const reveal = (await searchParams).spoilers === "1";
  let d;
  try {
    d = getDraft(id, { reveal });
  } catch (e) {
    if (e instanceof RepoError && e.code === "not_found") notFound();
    throw e;
  }
  return (
    <Shell active="arena">
      <PlayNav at="drafts" />
      <SpoilerBanner reveal={reveal} href={`/arena/drafts/${id}`} />
      <DraftRoom key={d.id} initial={d} reveal={reveal} />
    </Shell>
  );
}
