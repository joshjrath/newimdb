import { notFound } from "next/navigation";
import { intParamOrNull, loadOwnerMedia, requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { EditEntry } from "@/components/studio/EditEntry";
import { TYPE_TO_CATEGORY } from "@/lib/domain/types";
import { listPeople } from "@/lib/repo/people";
import { listGenres } from "@/lib/repo/genres";
import { redactSegments } from "@/lib/spoiler/titlePanels";

type Params = Promise<{ id: string }>;

export async function generateMetadata({ params }: { params: Params }) {
  const m = await loadOwnerMedia(intParamOrNull((await params).id));
  return { title: m ? `Edit ${m.title}` : "Watch" };
}

export default async function EditPage({ params }: { params: Params }) {
  const { id } = await params;
  await requireOwnerPage(`/studio/${id}`);
  const m = await loadOwnerMedia(intParamOrNull(id));
  if (!m) notFound();
  // The editor edits structure, not episode titles: those beyond your progress are not sent.
  return (
    <Shell active="studio" category={TYPE_TO_CATEGORY[m.type]}>
      <EditEntry initial={{ ...m, segments: redactSegments(m.id, m.segments) }} people={listPeople().map(({ id, name }) => ({ id, name }))} genres={listGenres().map(({ id, name }) => ({ id, name }))} />
    </Shell>
  );
}
