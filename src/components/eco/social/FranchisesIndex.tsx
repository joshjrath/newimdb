"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { eco } from "@/lib/client/eco";
import { posterSrc } from "@/lib/client/api";
import { useAction } from "@/components/useAction";
import { TYPE_LABEL, type MediaType } from "@/lib/domain/types";
import type { Franchise } from "@/lib/repo/eco/franchises";

export const KIND_LABEL: Record<Franchise["kind"], string> = { franchise: "Franchise", universe: "Universe", series: "Series" };

/** Progress per kind, never added across kinds ("3/5 movies · 1/2 games"). */
export function kindProgress(p: Franchise["progress"]) {
  return p.map((x) => `${x.done}/${x.total} ${(TYPE_LABEL[x.type as MediaType] ?? x.type).toLowerCase()}${x.total === 1 ? "" : "s"}`).join(" · ");
}

export function FranchisesIndex({ initial }: { initial: Franchise[] }) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<Franchise["kind"]>("franchise");
  const { busy, run } = useAction();
  const router = useRouter();
  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    const f = await run(() => eco<Franchise>("franchise.create", { name, kind }), { ok: (r) => `Created ${r.name}.` });
    if (f) router.push(`/franchises/${f.id}`);
  };
  return (
    <div className="stack loose">
      <nav className="seg" aria-label="Collections">
        <Link href="/lists">Lists</Link>
        <Link href="/franchises" aria-current="page">Franchises</Link>
      </nav>
      <form className="toolbar panel inline-form" onSubmit={create}>
        <label className="grow">
          <span className="visually-hidden">Name</span>
          <input className="input" value={name} maxLength={200} placeholder="New franchise, e.g. a film series and its games and novels" onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          <span className="visually-hidden">Kind</span>
          <select className="select" value={kind} onChange={(e) => setKind(e.target.value as Franchise["kind"])}>
            {Object.entries(KIND_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </label>
        <button className="btn primary" disabled={busy || !name.trim()}>Create</button>
      </form>
      {initial.length === 0 ? (
        <p className="hint">No franchises yet. Group a story across formats: the films, the series, the games and the books, each still its own title with its own progress.</p>
      ) : (
        <div className="list-grid lists-cards">
          {initial.map((f) => (
            <div key={f.id} className="list-card-wrap">
              <Link href={`/franchises/${f.id}`} className="list-card">
                <div className="list-collage" aria-hidden="true">
                  {[0, 1, 2, 3].map((i) => {
                    const src = posterSrc(f.members[i]?.posterUrl ?? null);
                    return <span key={i} style={src ? { backgroundImage: `url(${src})` } : undefined} />;
                  })}
                </div>
                <div className="list-card-body">
                  <h2>{f.name}</h2>
                  <p className="hint">
                    {KIND_LABEL[f.kind]} · {f.members.length} title{f.members.length === 1 ? "" : "s"}
                  </p>
                  {f.progress.length > 0 && <p className="hint">{kindProgress(f.progress)} finished</p>}
                </div>
              </Link>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
