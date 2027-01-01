import Link from "next/link";
import { notFound } from "next/navigation";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { DepthNav } from "@/components/s4/depth/DepthNav";
import { LoreDetailEditor } from "@/components/s4/depth/LoreEditor";
import { getLore, LORE_LABEL } from "@/lib/s4/depth/lore";
import { RepoError } from "@/lib/errors";
import { posterSrc } from "@/lib/posterSrc";
import { all } from "@/lib/repo/eco/util";
import { getDb } from "@/lib/db";

export const dynamic = "force-dynamic";
export const metadata = { title: "Factions & places" };

export default async function LoreDetail({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id: raw } = await params;
  const id = Number(raw);
  await requireOwnerPage(`/lore/${raw}`);
  if (!Number.isInteger(id) || id <= 0) notFound();
  const reveal = (await searchParams).spoilers === "1";
  let e;
  try {
    e = getLore(id, { reveal });
  } catch (err) {
    if (err instanceof RepoError && err.code === "not_found") notFound();
    throw err;
  }
  if (e.hidden)
    return (
      <Shell active="rankings">
        <DepthNav at="lore" />
        <div className="panel empty-panel">
          <h1>Hidden entry</h1>
          <p className="muted">This is revealed after where you&apos;ve got to.</p>
          <p><Link className="btn small" href={`/lore/${id}?spoilers=1`}>Show anyway (spoilers)</Link> <Link className="btn ghost small" href="/lore">Back</Link></p>
        </div>
      </Shell>
    );
  const franchises = all<{ id: number; name: string }>(getDb(), `SELECT id, name FROM franchise ORDER BY name COLLATE NOCASE LIMIT 300`);
  const img = posterSrc(e.imageUrl);
  return (
    <Shell active="rankings">
      <DepthNav at="lore" />
      <article className="dp-profile">
        <header className="dp-hero panel">
          <span className="dp-hero-img" aria-hidden="true">{img ? <img src={img} alt="" /> : <span className="dp-thumb-ph">{e.name.slice(0, 1)}</span>}</span>
          <div className="stack tight">
            <h1>{e.name} <span className="pill">{LORE_LABEL[e.kind]}</span></h1>
            {e.aliases.length > 0 && <p className="muted">Also known as {e.aliases.join(", ")}</p>}
            {e.franchise && <p><Link href={`/franchises/${e.franchise.id}`}>{e.franchise.name}</Link></p>}
            {e.description && <p className="dp-desc">{e.description}</p>}
            {e.note && <p className="dp-small"><strong>Your notes:</strong> {e.note}</p>}
            {reveal && <span className="pill">Spoilers shown</span>}
          </div>
        </header>
        <LoreDetailEditor e={e} franchises={franchises} />
      </article>
    </Shell>
  );
}
