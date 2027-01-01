import Link from "next/link";
import { notFound } from "next/navigation";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { DepthNav } from "@/components/s4/depth/DepthNav";
import { Ceremony } from "@/components/s4/depth/Awards";
import { ceremonyView } from "@/lib/s4/depth/awards";
import { RepoError } from "@/lib/errors";

export const metadata = { title: "Specular Awards" };
export const dynamic = "force-dynamic";

export default async function CeremonyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: raw } = await params;
  await requireOwnerPage(`/awards/${raw}`);
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) notFound();
  let v;
  try {
    v = ceremonyView(id);
  } catch (e) {
    if (e instanceof RepoError && e.code === "not_found") notFound();
    throw e;
  }
  const winners = v.categories.filter((c) => c.winner);
  return (
    <Shell active="rankings">
      <header className="page-head dp-aw-hero">
        <div>
          <p className="dp-small"><Link href="/awards">Specular Awards</Link></p>
          <h1>{v.name}</h1>
        </div>
      </header>
      <DepthNav at="awards" />
      {v.status === "final" && winners.length > 0 && (
        <section className="dp-aw-winners" aria-labelledby="w-h">
          <h2 id="w-h" className="visually-hidden">Winners</h2>
          <ul>
            {winners.map((c) => (
              <li key={c.id} className="dp-aw-winner">
                <span className="dp-small muted">{c.name}</span>
                <strong>{c.winner!.card.href ? <Link href={c.winner!.card.href}>{c.winner!.card.title}</Link> : c.winner!.card.title}</strong>
                {c.nominees.filter((n) => n.status === "honorable").length > 0 && <span className="dp-small muted">Honourable mention: {c.nominees.filter((n) => n.status === "honorable").map((n) => n.card.title).join(", ")}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
      <Ceremony v={v} />
    </Shell>
  );
}
