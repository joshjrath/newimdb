"use client";
import { useState } from "react";
import type { Character, CharacterRole } from "@/lib/repo/eco/ratings";
import { StarInput } from "../../StarInput";
import { useEco } from "./useEco";

export type HubCharacter = Character & { spoiler: boolean; role: CharacterRole | null; firstAppearance: string | null };

/** Characters. Ones who first appear past your progress are hidden while the spoiler shield is on. */
export function CharactersPanel({ mediaId, characters, shield }: { mediaId: number; characters: HubCharacter[]; shield: boolean }) {
  const { busy, run } = useEco();
  const [reveal, setReveal] = useState(false);
  const [draft, setDraft] = useState({ name: "", role: "supporting" as CharacterRole, firstAppearance: "" });
  const hidden = shield ? characters.filter((c) => c.spoiler).length : 0;

  return (
    <section className="panel eco-panel" aria-labelledby={`char-h-${mediaId}`}>
      <header className="eco-head">
        <h2 id={`char-h-${mediaId}`}>Characters</h2>
        {hidden > 0 && (
          <button className="btn small ghost push-left" aria-pressed={reveal} onClick={() => setReveal(!reveal)}>
            {reveal ? "Hide spoilers" : `Show ${hidden} hidden (spoilers)`}
          </button>
        )}
      </header>
      {characters.length === 0 && <p className="hint">No characters yet.</p>}
      <ul className="char-grid">
        {characters.map((c) => {
          const masked = shield && c.spoiler && !reveal;
          return (
            <li key={c.id} className={masked ? "masked" : ""}>
              <div className="char-img" aria-hidden="true">{c.imageUrl && !masked ? <img src={c.imageUrl} alt="" /> : <span>{masked ? "?" : c.name.slice(0, 1)}</span>}</div>
              <div className="char-body">
                <b>{masked ? "Hidden character" : c.name}</b>
                <span className="hint">{masked ? `Appears later${c.firstAppearance ? ` (${c.firstAppearance})` : ""}` : [c.role, c.firstAppearance && `from ${c.firstAppearance}`].filter(Boolean).join(" · ")}</span>
                {!masked && (
                  <div className="char-actions">
                    <StarInput label={`Rate ${c.name}`} value={c.rating} onChange={(v) => run<{ before: Character }>("character.update", { id: c.id, patch: { rating: v } }, { ok: v == null ? "Rating cleared." : `${c.name}: ${v}.`, undo: (x) => ({ action: "character.update", args: { id: c.id, patch: { rating: x.before.rating } } }) })} />
                    <button className="btn small ghost" aria-pressed={c.favorite} aria-label={`${c.favorite ? "Unfavourite" : "Favourite"} ${c.name}`} onClick={() => run("character.update", { id: c.id, patch: { favorite: !c.favorite } }, { ok: c.favorite ? "Unfavourited." : "Favourited." })}>{c.favorite ? "♥" : "♡"}</button>
                    <button className="btn small ghost" aria-label={`Remove ${c.name} from this title`} disabled={busy} onClick={() => run("character.role", { id: c.id, mediaId, role: null }, { ok: `${c.name} removed from this title.`, undo: () => ({ action: "character.role", args: { id: c.id, mediaId, role: { role: c.role ?? "other", firstAppearance: c.firstAppearance } } }) })}>✕</button>
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <form
        className="toolbar"
        aria-label="Add a character"
        onSubmit={(e) => {
          e.preventDefault();
          if (!draft.name.trim()) return;
          run("character.add", { name: draft.name.trim(), mediaId, role: draft.role, firstAppearance: draft.firstAppearance.trim() || null, firstSort: Number.isFinite(parseFloat(draft.firstAppearance.replace(/[^\d.]/g, ""))) ? parseFloat(draft.firstAppearance.replace(/[^\d.]/g, "")) : null }, { ok: "Character added." }).then(() => setDraft({ ...draft, name: "", firstAppearance: "" }));
        }}
      >
        <input className="input grow" aria-label="Name" placeholder="Name" value={draft.name} maxLength={200} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
        <select className="select" aria-label="Role" value={draft.role} onChange={(e) => setDraft({ ...draft, role: e.target.value as CharacterRole })}>
          {(["protagonist", "antagonist", "supporting", "minor", "other"] as const).map((r) => <option key={r} value={r}>{r}</option>)}
        </select>
        <input className="input" aria-label="First appears (e.g. chapter 12)" placeholder="First appears, e.g. 12" value={draft.firstAppearance} maxLength={100} onChange={(e) => setDraft({ ...draft, firstAppearance: e.target.value })} />
        <button className="btn" disabled={busy || !draft.name.trim()}>Add</button>
      </form>
    </section>
  );
}
