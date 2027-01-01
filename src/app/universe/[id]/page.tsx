import { redirect } from "next/navigation";

/** /universe/:id is an alias: universes are franchises with kind "universe". */
export default async function UniverseAlias({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  redirect(`/franchises/${encodeURIComponent(id)}`);
}
