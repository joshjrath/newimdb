import Link from "next/link";
import { notFound } from "next/navigation";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { SubjectNotes } from "@/components/s4/memory/SubjectNotes";
import { JournalFor } from "@/components/s5/journal/JournalFor";
import { DepthNav } from "@/components/s4/depth/DepthNav";
import { CharacterEditor } from "@/components/s4/depth/CharacterEditor";
import { posterSrc } from "@/lib/posterSrc";
import { characterProfile } from "@/lib/s4/depth/characters";
import { LORE_LABEL } from "@/lib/s4/depth/lore";
import { RepoError } from "@/lib/errors";
import { all } from "@/lib/repo/eco/util";
import { getDb } from "@/lib/db";

export const dynamic = "force-dynamic";
export const metadata = { title: "Character" };

export default async function CharacterPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id: raw } = await params;
  const id = Number(raw);
  await requireOwnerPage(`/characters/${raw}`);
  if (!Number.isInteger(id) || id <= 0) notFound();
  const reveal = (await searchParams).spoilers === "1";
  let c;
  try {
    c = characterProfile(id, { reveal });
  } catch (e) {
    if (e instanceof RepoError && e.code === "not_found") notFound();
    throw e;
  }
  if (c.hidden) {
    // Nothing about the character is sent: not the name, image, description or first appearance.
    return (
      <Shell active="rankings">
        <DepthNav at="characters" />
        <div className="panel empty-panel">
          <h1>Hidden character</h1>
          <p className="muted">This character appears after where you&apos;ve got to{c.titles.length ? <> in {c.titles.map((t) => t.title).join(", ")}</> : null}, or where they first appear isn&apos;t known yet.</p>
          <p><Link className="btn small" href={`/characters/${id}?spoilers=1`}>Show anyway (spoilers)</Link> <Link className="btn ghost small" href="/characters">Back to characters</Link></p>
        </div>
      </Shell>
    );
  }
  const franchises = all<{ id: number; name: string }>(getDb(), `SELECT id, name FROM franchise ORDER BY name COLLATE NOCASE LIMIT 300`);
  const img = posterSrc(c.imageUrl);
  return (
    <Shell active="rankings">
      <DepthNav at="characters" />
      <article className="dp-profile">
        <header className="dp-hero panel">
          <span className="dp-hero-img" aria-hidden="true">{img ? <img src={img} alt="" /> : <span className="dp-thumb-ph">{c.name.slice(0, 1)}</span>}</span>
          <div className="stack tight">
            <h1>{c.name}{c.versionLabel && <span className="pill dp-ver">{c.versionLabel}</span>}</h1>
            {c.aliases.length > 0 && <p className="muted">Also known as {c.aliases.join(", ")}</p>}
            {c.franchise && <p><Link href={`/franchises/${c.franchise.id}`}>{c.franchise.name}</Link></p>}
            {c.description && <p className="dp-desc">{c.description}</p>}
            <div className="dp-row dp-small">
              <span>{c.rating != null ? `${c.rating}★ yours` : "Not rated"}</span>
              {c.arena && <span className="muted">Arena #{c.arena.rank} of {c.arena.of} · {c.arena.rating}</span>}
              {reveal && <span className="pill">Spoilers shown</span>}
            </div>
            <div className="toolbar">
              <Link className="btn small" href={`/compare?s=character:${c.id}`}>Compare</Link>
              <Link className="btn small" href={`/arena?subject=character`}>Arena</Link>
              <Link className="btn small ghost" href={`/hall?add=character:${c.id}`}>Add to Hall of Fame</Link>
            </div>
          </div>
        </header>
        {(c.versions.length > 0 || c.voices.length > 0 || c.affiliations.length > 0) && (
          <section className="panel dp-section dp-facts" aria-label="Versions, voices and affiliations">
            {c.versions.length > 0 && (
              <div><h2>Other versions</h2><ul className="dp-list">{c.versions.map((v) => <li key={v.id}><Link href={`/characters/${v.id}`}>{v.name}</Link>{v.versionLabel && <span className="muted"> · {v.versionLabel}</span>}</li>)}</ul></div>
            )}
            {c.voices.length > 0 && (
              <div><h2>Voices</h2><ul className="dp-list">{c.voices.map((v, i) => <li key={i}>{v.person}{v.language && <span className="muted"> · {v.language}</span>}<span className="muted"> · {v.mediaTitle}</span></li>)}</ul></div>
            )}
            {c.affiliations.length > 0 && (
              <div><h2>Affiliations</h2><ul className="dp-list">{c.affiliations.map((a) => <li key={a.loreId}><Link href={`/lore/${a.loreId}`}>{a.name}</Link><span className="muted"> · {LORE_LABEL[a.kind as keyof typeof LORE_LABEL] ?? a.kind} · {a.relation}</span></li>)}</ul></div>
            )}
          </section>
        )}
        <CharacterEditor c={c} franchises={franchises} />
        <SubjectNotes subject="character" id={id} name={c.name} />
        <JournalFor subject="character" id={id} name={c.name} />
      </article>
    </Shell>
  );
}
