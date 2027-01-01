import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { WikiEditor } from "@/components/s4/memory/WikiEditor";
import { resolveSubjects, type LinkSubject } from "@/lib/s4/memory/subjects";

export const metadata = { title: "New note" };
export const dynamic = "force-dynamic";

const OK = ["media", "character", "franchise", "lore"];
export default async function NewWikiNote({ searchParams }: { searchParams: Promise<{ about?: string }> }) {
  await requireOwnerPage("/wiki/new");
  const [s, id] = ((await searchParams).about ?? "").split(":");
  const card = OK.includes(s) && Number(id) ? resolveSubjects([{ subject: s as LinkSubject, id: Number(id) }]).get(`${s}:${id}`) : undefined;
  return (
    <Shell active="diary">
      <header className="page-head"><div><h1>New note</h1>{card && <p className="sub">About {card.title}</p>}</div></header>
      <WikiEditor subject={card ? { subject: s, id: card.id, title: card.title } : undefined} />
    </Shell>
  );
}
