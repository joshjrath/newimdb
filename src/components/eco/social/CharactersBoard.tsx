"use client";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { eco } from "@/lib/client/eco";
import { posterSrc } from "@/lib/client/api";
import { useAction } from "@/components/useAction";
import { useToast } from "@/components/Toasts";
import { StarInput } from "@/components/StarInput";
import { TYPE_LABEL, type MediaType } from "@/lib/domain/types";
import { mediaHref } from "@/lib/domain/links";
import type { Character, CharacterRole } from "@/lib/repo/eco/ratings";

export type CharacterCard = Omit<Character, "appearances"> & { spoiler: boolean; appearances: (Character["appearances"][number] & { spoiler: boolean })[] };
const ROLES: [CharacterRole, string][] = [
  ["protagonist", "Protagonist"],
  ["antagonist", "Antagonist"],
  ["supporting", "Supporting"],
  ["minor", "Minor"],
  ["other", "Other"],
];

/** Characters across every format: favourite, rate, and set roles, with spoilers kept out. */
export function CharactersBoard({ initial, revealed, hiddenCount }: { initial: CharacterCard[]; revealed: boolean; hiddenCount: number }) {
  const [chars, setChars] = useState(initial);
  const [q, setQ] = useState("");
  const [fav, setFav] = useState(false);
  const [kind, setKind] = useState("all");
  const { busy, run } = useAction();
  const toast = useToast();
  useEffect(() => setChars(initial), [initial]);

  const patchLocal = (c: Character) => setChars((cs) => cs.map((x) => (x.id === c.id ? { ...x, name: c.name, rating: c.rating, favorite: c.favorite, note: c.note } : x)));
  const update = async (c: CharacterCard, patch: Partial<Pick<Character, "rating" | "favorite" | "note">>, msg: string) => {
    const r = await run(() => eco<{ before: Character; after: Character }>("character.update", { id: c.id, patch }));
    if (!r) return;
    patchLocal(r.after);
    const undo = Object.fromEntries(Object.keys(patch).map((k) => [k, r.before[k as keyof Character]]));
    toast.push("ok", msg, { label: "Undo", run: async () => patchLocal((await eco<{ after: Character }>("character.update", { id: c.id, patch: undo })).after) });
  };
  const setRole = async (c: CharacterCard, a: CharacterCard["appearances"][number], role: CharacterRole) => {
    const prev = a.role;
    const r = await run(() => eco<Character>("character.role", { id: c.id, mediaId: a.mediaId, role: { role, firstAppearance: a.firstAppearance, firstSort: a.firstSort } }));
    if (!r) return;
    setChars((cs) => cs.map((x) => (x.id === c.id ? { ...x, appearances: x.appearances.map((y) => (y.mediaId === a.mediaId ? { ...y, role } : y)) } : x)));
    toast.push("ok", `${c.name}: ${role} in ${a.title}.`, {
      label: "Undo",
      run: async () => {
        await eco("character.role", { id: c.id, mediaId: a.mediaId, role: { role: prev, firstAppearance: a.firstAppearance, firstSort: a.firstSort } });
        setChars((cs) => cs.map((x) => (x.id === c.id ? { ...x, appearances: x.appearances.map((y) => (y.mediaId === a.mediaId ? { ...y, role: prev } : y)) } : x)));
      },
    });
  };

  const kinds = useMemo(() => [...new Set(chars.flatMap((c) => c.appearances.map((a) => a.type)))], [chars]);
  const term = q.trim().toLowerCase();
  const shown = chars.filter(
    (c) => (!fav || c.favorite) && (kind === "all" || c.appearances.some((a) => a.type === kind)) && (!term || (!c.spoiler && (c.name.toLowerCase().includes(term) || c.appearances.some((a) => a.title.toLowerCase().includes(term))))),
  );
  return (
    <div className="stack loose">
      <div className="toolbar panel">
        <label className="grow">
          <span className="visually-hidden">Search characters</span>
          <input className="input" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name or title" />
        </label>
        <button className="chip" aria-pressed={fav} onClick={() => setFav((f) => !f)}>♥ Favourites</button>
        {kinds.length > 1 && (
          <select className="select" aria-label="Format" value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="all">All formats</option>
            {kinds.map((k) => <option key={k} value={k}>{TYPE_LABEL[k as MediaType] ?? k}</option>)}
          </select>
        )}
        <Link className="btn small ghost" href="/rankings?view=boards">Rank characters →</Link>
      </div>
      {hiddenCount > 0 && (
        <p className="notice">
          {revealed ? (
            <>Showing {hiddenCount} character{hiddenCount === 1 ? "" : "s"} from beyond where you&apos;ve got to. <Link href="/characters">Hide spoilers again</Link></>
          ) : (
            <>{hiddenCount} character{hiddenCount === 1 ? " is" : "s are"} hidden because they first appear after where you&apos;ve got to. <Link href="/characters?spoilers=1">Show them (spoilers)</Link></>
          )}
        </p>
      )}
      {chars.length === 0 ? (
        <p className="hint">No characters yet. Add them from a title page (the Characters section), then favourite, rate and rank them here.</p>
      ) : shown.length === 0 ? (
        <p className="hint">No characters match.</p>
      ) : (
        <ul className="char-grid">
          {shown.map((c) =>
            c.spoiler && !revealed ? (
              <li key={c.id} className="char-card is-spoiler">
                <span className="char-img" aria-hidden="true">?</span>
                <span className="char-body">
                  <b>Hidden character</b>
                  <small>Appears later in {c.appearances.map((a) => a.title).join(", ")}</small>
                </span>
              </li>
            ) : (
              <li key={c.id} className="char-card">
                <span className="char-img" style={posterSrc(c.imageUrl) ? { backgroundImage: `url(${posterSrc(c.imageUrl)})` } : undefined} aria-hidden="true">
                  {posterSrc(c.imageUrl) ? "" : c.name.slice(0, 1)}
                </span>
                <span className="char-body">
                  <span className="char-name">
                    <b>{c.name}</b>
                    <button className={`char-fav${c.favorite ? " on" : ""}`} aria-pressed={c.favorite} aria-label={c.favorite ? `Unfavourite ${c.name}` : `Favourite ${c.name}`} disabled={busy} onClick={() => update(c, { favorite: !c.favorite }, c.favorite ? `${c.name} unfavourited.` : `${c.name} is a favourite.`)}>
                      {c.favorite ? "♥" : "♡"}
                    </button>
                  </span>
                  <StarInput value={c.rating} onChange={(v) => update(c, { rating: v }, v == null ? `Rating for ${c.name} cleared.` : `${c.name}: ${v}★.`)} label={`Rating for ${c.name}`} />
                  <ul className="char-apps">
                    {c.appearances.map((a) => (
                      <li key={a.mediaId}>
                        <Link href={mediaHref({ id: a.mediaId, type: a.type as MediaType, title: a.title })}>{a.title}</Link>
                        <small>{TYPE_LABEL[a.type as MediaType] ?? a.type}{a.firstAppearance ? ` · from ${a.firstAppearance}` : ""}</small>
                        {a.spoiler && !revealed ? (
                          <small className="hint">later on</small>
                        ) : (
                          <select className="select small" aria-label={`${c.name}'s role in ${a.title}`} value={a.role} disabled={busy} onChange={(e) => setRole(c, a, e.target.value as CharacterRole)}>
                            {ROLES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                          </select>
                        )}
                      </li>
                    ))}
                  </ul>
                </span>
              </li>
            ),
          )}
        </ul>
      )}
    </div>
  );
}
