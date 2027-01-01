"use client";
import { useEffect, useId, useState } from "react";
import { eco } from "@/lib/client/eco";
import { useToast } from "@/components/Toasts";
import { StarInput } from "@/components/StarInput";
import type { MomentView } from "@/lib/s4/memory/moments";
import { SubjectPicker } from "./SubjectPicker";

const KINDS = [["moment", "Moment"], ["fight", "Fight"], ["emotional", "Emotional"], ["introduction", "Introduction"], ["twist", "Twist"], ["finale", "Finale"], ["quote", "Quote"], ["mission", "Mission"], ["boss", "Boss"], ["ending", "Ending"], ["other", "Other"]] as const;
type Targets = { episodes: { id: number; seg: string | null; number: number; title: string | null }[]; units: { id: number; kind: string; number: number; title: string | null }[]; characters: { id: number; name: string }[] };

/**
 * Log a moment in seconds: a name is all that's required. Where (episode/chapter), rating, quote,
 * characters and tags are optional and tucked under "More".
 */
export function MomentComposer({ mediaId: fixedMedia, mediaTitle, onSaved, compact }: { mediaId?: number; mediaTitle?: string; onSaved?: (m: MomentView) => void; compact?: boolean }) {
  const toast = useToast();
  const idp = useId();
  const [media, setMedia] = useState<{ id: number; title: string } | null>(fixedMedia ? { id: fixedMedia, title: mediaTitle ?? "" } : null);
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<string>("moment");
  const [more, setMore] = useState(!compact);
  const [targets, setTargets] = useState<Targets | null>(null);
  const [where, setWhere] = useState("");
  const [positionLabel, setPositionLabel] = useState("");
  const [rating, setRating] = useState<number | null>(null);
  const [quote, setQuote] = useState("");
  const [description, setDescription] = useState("");
  const [tags, setTags] = useState("");
  const [spoiler, setSpoiler] = useState("auto");
  const [chars, setChars] = useState<number[]>([]);
  const [linkUrl, setLinkUrl] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!media || !more) return;
    eco<Targets>("moment.targets", { mediaId: media.id }).then(setTargets, () => setTargets(null));
  }, [media, more]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!media || !title.trim() || busy) return;
    setBusy(true);
    const [wk, wid] = where.split(":");
    try {
      const m = await eco<MomentView>("moment.create", {
        mediaId: media.id, title: title.trim(), kind,
        ...(wk === "e" ? { episodeId: Number(wid) } : wk === "u" ? { unitId: Number(wid) } : {}),
        ...(positionLabel.trim() ? { positionLabel: positionLabel.trim() } : {}),
        ...(rating != null ? { rating } : {}),
        ...(quote.trim() ? { quote: quote.trim() } : {}),
        ...(description.trim() ? { description: description.trim() } : {}),
        ...(tags.trim() ? { tags: tags.split(",").map((t) => t.trim()).filter(Boolean) } : {}),
        ...(chars.length ? { characterIds: chars } : {}),
        ...(linkUrl.trim() ? { linkUrl: linkUrl.trim() } : {}),
        spoiler,
      });
      toast.push("ok", `Moment saved: ${m.title}`);
      setTitle(""); setQuote(""); setDescription(""); setTags(""); setRating(null); setPositionLabel(""); setChars([]); setLinkUrl("");
      onSaved?.(m);
    } catch (err) {
      toast.push("error", (err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className={`mo-composer${compact ? " compact" : ""}`} onSubmit={save} aria-label="Log a moment">
      {!fixedMedia && (media ? (
        <p className="mo-for">For <strong>{media.title}</strong> <button type="button" className="btn small ghost" onClick={() => (setMedia(null), setTargets(null))}>Change</button></p>
      ) : (
        <SubjectPicker kinds={["media"]} label="Title" placeholder="Which title?" onPick={(h) => setMedia({ id: h.id, title: h.title })} />
      ))}
      <div className="mo-row">
        <label className="mv-label" htmlFor={`${idp}-t`}>Moment</label>
        <input id={`${idp}-t`} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. The rooftop duel" maxLength={200} required />
        <button className="btn primary" disabled={!media || !title.trim() || busy}>{busy ? "Saving…" : "Save"}</button>
      </div>
      <div className="mo-kinds" role="group" aria-label="Kind">
        {KINDS.slice(0, compact && !more ? 6 : KINDS.length).map(([k, l]) => (
          <button type="button" key={k} className="chip" aria-pressed={kind === k} onClick={() => setKind(k)}>{l}</button>
        ))}
      </div>
      {compact && <button type="button" className="btn small ghost" aria-expanded={more} onClick={() => setMore((x) => !x)}>{more ? "Fewer details" : "More details (where, rating, quote…)"}</button>}
      {more && (
        <div className="mo-more">
          {targets && (targets.episodes.length > 0 || targets.units.length > 0) && (
            <label className="mv-field">
              <span className="mv-label">Where</span>
              <select value={where} onChange={(e) => setWhere(e.target.value)}>
                <option value="">Not specified</option>
                {targets.episodes.map((e) => <option key={`e${e.id}`} value={`e:${e.id}`}>{e.seg ? `${e.seg} · ` : ""}E{e.number}{e.title ? ` — ${e.title}` : ""}</option>)}
                {targets.units.map((u) => <option key={`u${u.id}`} value={`u:${u.id}`}>{u.kind} {u.number}{u.title ? ` — ${u.title}` : ""}</option>)}
              </select>
            </label>
          )}
          <label className="mv-field"><span className="mv-label">Timestamp or position</span><input value={positionLabel} onChange={(e) => setPositionLabel(e.target.value)} placeholder="e.g. 18:42, page 120, Chapter 3 boss" maxLength={80} /></label>
          <div className="mv-field"><span className="mv-label">Your rating</span><StarInput value={rating} onChange={setRating} /></div>
          <label className="mv-field"><span className="mv-label">Quote</span><input value={quote} onChange={(e) => setQuote(e.target.value)} maxLength={1000} /></label>
          <label className="mv-field wide"><span className="mv-label">Description</span><textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={4000} /></label>
          <label className="mv-field"><span className="mv-label">Tags (comma separated)</span><input value={tags} onChange={(e) => setTags(e.target.value)} /></label>
          <label className="mv-field"><span className="mv-label">Your link (optional)</span><input type="url" value={linkUrl} onChange={(e) => setLinkUrl(e.target.value)} placeholder="https://… your own note or image" /></label>
          <label className="mv-field">
            <span className="mv-label">Spoiler</span>
            <select value={spoiler} onChange={(e) => setSpoiler(e.target.value)}>
              <option value="auto">Automatic (hide until I reach it)</option>
              <option value="minor">Minor spoiler</option>
              <option value="major">Major spoiler</option>
              <option value="none">Not a spoiler</option>
            </select>
          </label>
          {targets && targets.characters.length > 0 && (
            <fieldset className="mv-field wide">
              <legend className="mv-label">Characters</legend>
              <div className="mo-kinds">
                {targets.characters.map((c) => (
                  <button type="button" key={c.id} className="chip" aria-pressed={chars.includes(c.id)} onClick={() => setChars((x) => (x.includes(c.id) ? x.filter((y) => y !== c.id) : [...x, c.id]))}>{c.name}</button>
                ))}
              </div>
            </fieldset>
          )}
          <p className="sub wide">Moments are your words and links only — no clips are stored.</p>
        </div>
      )}
    </form>
  );
}
