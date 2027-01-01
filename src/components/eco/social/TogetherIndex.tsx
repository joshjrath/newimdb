"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { eco } from "@/lib/client/eco";
import { posterSrc } from "@/lib/client/api";
import { useAction } from "@/components/useAction";
import { MembersInput } from "./MembersInput";
import type { Space } from "@/lib/repo/eco/spaces";

export const SPACE_COLORS = ["#f08a6c", "#7cc4a4", "#8fa8f0", "#e5c15d", "#c48fe0", "#6cc7d8"];

/** Together: your shared spaces, each with its own progress, separate from your personal library. */
export function TogetherIndex({ initial, people }: { initial: Space[]; people: string[] }) {
  const [name, setName] = useState("");
  const [members, setMembers] = useState<string[]>([]);
  const [color, setColor] = useState(SPACE_COLORS[0]);
  const { busy, run } = useAction();
  const router = useRouter();
  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    const s = await run(() => eco<Space>("space.create", { name, members, color }), { ok: (r) => `Created ${r.name}.` });
    if (s) router.push(`/together/${s.id}`);
  };
  const active = initial.filter((s) => !s.archived);
  const archived = initial.filter((s) => s.archived);
  return (
    <div className="stack loose">
      {active.length === 0 ? (
        <div className="empty-panel panel">
          <h2>No shared spaces yet</h2>
          <p className="hint">Make one for a partner, a book club or a co-op group. Members are names from your “watched with” people, not accounts: nothing is shared outside this app.</p>
        </div>
      ) : (
        <div className="space-grid">
          {active.map((s) => (
            <SpaceCard key={s.id} s={s} />
          ))}
        </div>
      )}
      <form className="panel stack" onSubmit={create} aria-labelledby="new-space">
        <h2 id="new-space" className="panel-title">New space</h2>
        <label className="field">
          <span>Name</span>
          <input className="input" value={name} maxLength={100} placeholder="e.g. Movie nights with Sam" onChange={(e) => setName(e.target.value)} required />
        </label>
        <MembersInput value={members} onChange={setMembers} people={people} />
        <fieldset className="color-pick">
          <legend className="label">Colour</legend>
          {SPACE_COLORS.map((c) => (
            <button key={c} type="button" className="swatch" style={{ background: c }} aria-pressed={color === c} aria-label={`Colour ${c}`} onClick={() => setColor(c)} />
          ))}
        </fieldset>
        <div>
          <button className="btn primary" disabled={busy || !name.trim()}>
            Create space
          </button>
        </div>
      </form>
      {archived.length > 0 && (
        <section className="stack tight">
          <h2 className="panel-title">Archived</h2>
          <div className="space-grid">
            {archived.map((s) => (
              <SpaceCard key={s.id} s={s} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function SpaceCard({ s }: { s: Space }) {
  const count = (l: string) => s.items.filter((i) => i.list === l).length;
  return (
    <Link href={`/together/${s.id}`} className="space-card" style={{ "--space": s.color ?? "var(--accent)" } as React.CSSProperties}>
      <div className="space-posters" aria-hidden="true">
        {s.items.slice(0, 4).map((i) => (
          <span key={i.mediaId} style={posterSrc(i.posterUrl) ? { backgroundImage: `url(${posterSrc(i.posterUrl)})` } : undefined} />
        ))}
      </div>
      <div className="space-card-body">
        <h2>{s.name}</h2>
        <p className="hint">{s.members.length ? `With ${s.members.map((m) => m.name).join(", ")}` : "No members yet"}</p>
        <p className="space-counts">
          <span>{count("active")} in progress</span>
          <span>{count("watchlist")} planned</span>
          <span>{count("done")} finished</span>
        </p>
      </div>
    </Link>
  );
}
