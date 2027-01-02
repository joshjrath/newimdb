import type { DB } from "../db";
import { findTitles, findTitlesFuzzy } from "../intel/assistant/parse";
import { getMediaDetail } from "../repo/media";
import { activePointer } from "../domain/progress";
import { listCriteria } from "../repo/eco/ratings";
import type { MediaType } from "../domain/types";

/**
 * Voice analysis. Deterministic and local: no outside service sees your words.
 *
 * It never rewrites what you said. Summaries and review sections are your own sentences, quoted
 * and grouped. Every suggestion carries the words it came from (`quote`), and says whether you
 * stated it (`stated`: "I finished season two", "8.5 overall") or it was inferred from your
 * wording (`suggested`: a score from "the animation was incredible"). Anything ambiguous (two
 * titles with the same name, a season that isn't in your records, a number without a scale) is
 * left unresolved with the choices, never guessed. Dates and durations are only ever the ones
 * you said.
 */

export type Certainty = "stated" | "suggested";
export type SuggestionKind =
  | "progress.episodes" | "progress.units" | "session.log" | "status.set" | "watchlist.add" | "queue.add"
  | "rating.overall" | "criteria.scores" | "review.text" | "character.note" | "lore.note" | "memory.add" | "journal.recap" | "recommend.ask";

export interface Suggestion {
  id: string;
  kind: SuggestionKind;
  mediaId: number | null;
  title: string;
  /** One line: what approving does. */
  label: string;
  certainty: Certainty;
  /** Your exact words this came from. */
  quote: string;
  /** Eligible for "Approve all": stated, unambiguous and not a rating. */
  eligible: boolean;
  data: Record<string, unknown>;
}
export interface MediaMention { mediaId: number; title: string; type: MediaType; heard: string; posterUrl: string | null; fuzzy: boolean; context: boolean }
export interface Unresolved { heard: string; why: string; choices?: { label: string; mediaId?: number; value?: unknown }[] }
export interface ReviewSections {
  summary: string[];
  strengths: string[];
  weaknesses: string[];
  /** Aspect key → your sentences about it. */
  aspects: Record<string, string[]>;
}
export interface Analysis {
  version: 1;
  summary: string[];
  media: MediaMention[];
  suggestions: Suggestion[];
  unresolved: Unresolved[];
  review: ReviewSections | null;
}

export interface AnalyzeContext {
  mode: "note" | "review" | "recap";
  /** The title the recording was made on (its page), if any. */
  mediaId?: number | null;
  /** YYYY-MM-DD the recording was made (used only for a daily recap's journal date). */
  day: string;
}

// ---- text helpers -----------------------------------------------------------------------------

const NUM: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, a: 1, an: 1, first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10, half: 0.5 };
const N = String.raw`(\d+(?:\.\d+)?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|an?)`;
export const num = (s: string | undefined): number | null => {
  if (!s) return null;
  const t = s.toLowerCase();
  if (/^\d+(\.\d+)?$/.test(t)) return Number(t);
  return NUM[t] ?? null;
};
const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const clean = (s: string) => s.replace(/\s+/g, " ").trim();

/** Sentences, then clauses: punctuation first; long unpunctuated speech is split at "but", "also"… */
export function clauses(text: string): string[] {
  const sentences = text.replace(/\r/g, "").split(/(?<=[.!?])\s+|\n+/).map(clean).filter(Boolean);
  const out: string[] = [];
  for (const s of sentences) {
    const parts = s.split(/\s*(?:[;,]\s*)?\b(?=(?:but|however|although|though|also|and then|anyway|on the other hand)\b)|\s*,?\s+and\s+(?=(?:then\s+)?(?:i\s+)?(?:watched|finished|started|played|read|dropped|completed|beat|rated|gave)\b)/i).map(clean).filter((p) => p.replace(/[^a-z]/gi, "").length > 2);
    out.push(...(parts.length ? parts : [s]));
  }
  return out;
}

// ---- sentiment (only for labelling and score *suggestions*) -----------------------------------

const STRONG_POS = /\b(masterpiece|perfect(ly)?|incredible|phenomenal|outstanding|stunning|breathtaking|brilliant|loved|love|amazing|fantastic|excellent|superb|flawless|beautiful|gorgeous)\b/i;
const POS = /\b(good|great|enjoyed|enjoy|liked|fun|strong|solid|well[- ]done|impressive|nice|compelling|engaging|satisfying|memorable|charming|clever|gripping|emotional|moving)\b/i;
const NEG = /\b(bad|boring|weak|dull|slow|dragged|drags|rushed|messy|disappointing|disappointed|mediocre|forgettable|confusing|annoying|flat|poor|bland|predictable|cringe|frustrating|tedious|underwhelming|meh)\b/i;
const STRONG_NEG = /\b(terrible|awful|horrible|hated|hate|worst|garbage|trash|unwatchable|unbearable|atrocious)\b/i;
const NEGATION = /\b(not|never|wasn'?t|isn'?t|didn'?t|don'?t|doesn'?t|no|hardly|barely)\s+(?:\w+\s+){0,2}?$/i;

export type Sentiment = "positive" | "negative" | "mixed" | "neutral";
function hit(re: RegExp, s: string): boolean {
  const m = re.exec(s);
  if (!m) return false;
  return !NEGATION.test(s.slice(0, m.index)); // "not great" isn't praise
}
function negated(re: RegExp, s: string): boolean {
  const m = re.exec(s);
  return Boolean(m && NEGATION.test(s.slice(0, m.index)));
}
export function sentimentOf(s: string): { sentiment: Sentiment; strength: 0 | 1 | 2 } {
  const sp = hit(STRONG_POS, s), p = hit(POS, s) || negated(NEG, s) || negated(STRONG_NEG, s);
  const sn = hit(STRONG_NEG, s), n = hit(NEG, s) || negated(POS, s) || negated(STRONG_POS, s);
  const pos = sp || p, neg = sn || n;
  if (pos && neg) return { sentiment: "mixed", strength: 1 };
  if (pos) return { sentiment: "positive", strength: sp ? 2 : 1 };
  if (neg) return { sentiment: "negative", strength: sn ? 2 : 1 };
  return { sentiment: "neutral", strength: 0 };
}
/** A score suggestion (0.5–5) only for clear wording; vague or neutral statements get none. */
export function suggestedScore(s: { sentiment: Sentiment; strength: number }): number | null {
  if (s.sentiment === "positive") return s.strength === 2 ? 4.5 : 3.5;
  if (s.sentiment === "negative") return s.strength === 2 ? 1 : 2;
  if (s.sentiment === "mixed") return 3;
  return null;
}

// ---- review aspects ---------------------------------------------------------------------------

/** Aspects you can talk about, and the rating criterion each feeds (when that medium has it). */
export const ASPECTS: { key: string; label: string; re: RegExp; criterion: string | null }[] = [
  { key: "story", label: "Story", re: /\b(story|plot|storyline|narrative|writing|script)\b/i, criterion: "story" },
  { key: "characters", label: "Characters", re: /\b(characters?|cast|protagonist|villain|antagonist|lead)\b/i, criterion: "characters" },
  { key: "development", label: "Character development", re: /\b(character development|develop(ed|ment)|growth|arc for|character arc)\b/i, criterion: "characters" },
  { key: "world", label: "World-building", re: /\b(world[- ]?building|the world|setting|lore|universe)\b/i, criterion: null },
  { key: "pacing", label: "Pacing", re: /\b(pac(e|ing)|dragged|drags|rushed|too long|too short|slow burn|slow)\b/i, criterion: "pacing" },
  { key: "dialogue", label: "Dialogue", re: /\b(dialogue|dialog|lines|conversations?)\b/i, criterion: "writing" },
  { key: "themes", label: "Themes", re: /\b(themes?|message|meaning|about grief|about loss|symbolism)\b/i, criterion: null },
  { key: "animation", label: "Animation", re: /\b(animation|animated|art ?style|sakuga)\b/i, criterion: "visuals" },
  { key: "cinematography", label: "Cinematography", re: /\b(cinematography|visuals?|shots?|camera|directing|direction|looked|looks)\b/i, criterion: "visuals" },
  { key: "art", label: "Art", re: /\b(art|artwork|illustrations?|panels?|drawing)\b/i, criterion: "art" },
  { key: "gameplay", label: "Gameplay", re: /\b(gameplay|combat|mechanics|controls|puzzles?|boss(es| fights?)?|exploration)\b/i, criterion: "gameplay" },
  { key: "sound", label: "Sound design", re: /\b(sound|soundtrack|music|score|ost|voice acting|audio)\b/i, criterion: "sound" },
  { key: "emotion", label: "Emotional impact", re: /\b(cried|tears|emotional|moved me|moving|heartbreaking|hit me|hit hard|feels)\b/i, criterion: "enjoyment" },
  { key: "originality", label: "Originality", re: /\b(original|unique|fresh|derivative|generic|clich(e|é)d?)\b/i, criterion: null },
  { key: "ending", label: "Ending", re: /\b(ending|finale|the end|last episode|final chapter|conclusion)\b/i, criterion: null },
  { key: "replay", label: "Replayability or rewatchability", re: /\b(rewatch\w*|replay\w*|reread\w*|again|revisit)\b/i, criterion: "rewatch" },
  { key: "overall", label: "Overall experience", re: /\b(overall|all in all|in general|as a whole|the whole thing)\b/i, criterion: "enjoyment" },
];

// ---- ratings -----------------------------------------------------------------------------------

const halfStar = (v: number) => Math.round(v * 2) / 2;
/** A spoken rating, exactly as said, and what it is in half stars (or the choices when it isn't exact). */
export function parseRating(s: string): { spoken: string; value: number; scale: 5 | 10 | 100 | null; stars: number | null; choices: number[] } | null {
  const t = s.toLowerCase();
  const m =
    /\b(\d{1,3}(?:\.\d{1,2})?)\s*(?:\/|out of|outta)\s*(10|ten|5|five|100)\b/.exec(t) ??
    /\b(\d(?:\.5)?|one|two|three|four|five|half)\s*(?:and a half\s*)?stars?\b/.exec(t) ??
    /\b(?:give (?:it|this|that)|rate (?:it|this|that)|rating (?:of|is)|it'?s|it was|deserves?|that'?s)\s+(?:an?\s+)?(\d{1,2}(?:\.\d)?)\b(?:\s*(overall))?/.exec(t) ??
    /\b(?:an?\s+)?(\d{1,2}(?:\.\d)?)\s+overall\b/.exec(t);
  if (!m) return null;
  let value = num(m[1]);
  if (value == null) return null;
  if (/and a half\s*stars?/.test(m[0])) value += 0.5;
  let scale: 5 | 10 | 100 | null = null;
  if (m[2] && /^(10|ten)$/.test(m[2])) scale = 10;
  else if (m[2] && /^(5|five)$/.test(m[2])) scale = 5;
  else if (m[2] === "100") scale = 100;
  else if (/stars?/.test(m[0])) scale = 5;
  else if (value > 5 && value <= 10) scale = 10; // "an 8.5 overall" can only be out of 10
  if (scale === 5 && value > 5) return null;
  if (scale === 10 && value > 10) return null;
  if (scale === 100 && value > 100) return null;
  if (value <= 0) return null;
  const spoken = clean(m[0]);
  if (scale == null) return { spoken, value, scale, stars: null, choices: [halfStar(value), halfStar(value / 2)].filter((v, i, a) => v >= 0.5 && v <= 5 && a.indexOf(v) === i) };
  const stars = scale === 5 ? value : scale === 10 ? value / 2 : value / 20;
  const exact = stars >= 0.5 && stars <= 5 && stars * 2 === Math.round(stars * 2);
  const lo = Math.max(0.5, Math.floor(stars * 2) / 2), hi = Math.min(5, Math.ceil(stars * 2) / 2);
  return { spoken, value, scale, stars: exact ? stars : null, choices: exact ? [stars] : [...new Set([lo, hi])] };
}

// ---- the analysis ------------------------------------------------------------------------------

interface Row { id: number; title: string; type: MediaType; poster_url: string | null }

export function analyze(db: DB, transcript: string, ctx: AnalyzeContext): Analysis {
  const text = transcript.trim();
  const out: Analysis = { version: 1, summary: [], media: [], suggestions: [], unresolved: [], review: null };
  if (!text) return out;
  const mediaRow = (id: number) => db.prepare(`SELECT id, title, type, poster_url FROM media WHERE id = ?`).get(id) as Row | undefined;
  const mention = (id: number, heard: string, fuzzy: boolean, context = false) => {
    if (out.media.some((m) => m.mediaId === id)) return;
    const r = mediaRow(id);
    if (r) out.media.push({ mediaId: r.id, title: r.title, type: r.type, heard, posterUrl: r.poster_url, fuzzy, context });
  };
  const ambiguous = new Set<number>();
  const sameName = (id: number) => {
    const r = mediaRow(id)!;
    const others = (db.prepare(`SELECT id, title, type, year FROM media WHERE id <> ?`).all(id) as { id: number; title: string; type: string; year: number | null }[]).filter((o) => norm(o.title) === norm(r.title));
    return others;
  };

  if (ctx.mediaId && mediaRow(ctx.mediaId)) mention(ctx.mediaId, "this page", false, true);

  const cls = clauses(text);
  let current: number | null = ctx.mediaId ?? null;
  const perClauseTitle: (number | null)[] = [];
  const reviewBy = new Map<number, ReviewSections>();
  const quotesFor = (id: number) => {
    let r = reviewBy.get(id);
    if (!r) reviewBy.set(id, (r = { summary: [], strengths: [], weaknesses: [], aspects: {} }));
    return r;
  };
  const aspectNotes = new Map<number, Map<string, { quotes: string[]; sentiments: { sentiment: Sentiment; strength: 0 | 1 | 2 }[]; explicit: number | null; explicitSpoken: string | null }>>();
  let seq = 0;
  const add = (s: Omit<Suggestion, "id" | "title"> & { title?: string }) => {
    const title = s.title ?? (s.mediaId ? mediaRow(s.mediaId)?.title ?? "" : "");
    const dupe = out.suggestions.find((x) => x.kind === s.kind && x.mediaId === s.mediaId && JSON.stringify(x.data) === JSON.stringify(s.data));
    if (dupe) return dupe;
    const full: Suggestion = { ...s, title, id: `s${++seq}`, eligible: s.eligible && !(s.mediaId != null && ambiguous.has(s.mediaId)) };
    out.suggestions.push(full);
    return full;
  };

  // People you've recorded (for "with Kayla")
  const people = (db.prepare(`SELECT id, name FROM person`).all() as { id: number; name: string }[]).filter((p) => norm(p.name).length >= 2);

  for (const c of cls) {
    const lc = c.toLowerCase();
    // Which title is this clause about? An exact match in it, else a close match, else the last one.
    const exact = findTitles(db, c);
    const fuzzy = exact.length ? [] : findTitlesFuzzy(db, c);
    for (const id of exact) mention(id, c, false);
    for (const f of fuzzy) mention(f.id, f.heard, true);
    for (const id of [...exact, ...fuzzy.map((f) => f.id)]) {
      const others = sameName(id);
      if (others.length && !ambiguous.has(id)) {
        ambiguous.add(id);
        const r = mediaRow(id)!;
        out.unresolved.push({ heard: r.title, why: "More than one title in your library has this name. Pick the one you meant before approving its updates.", choices: [{ label: `${r.title} (${r.type})`, mediaId: r.id }, ...others.map((o) => ({ label: `${o.title} (${o.type}${o.year ? `, ${o.year}` : ""})`, mediaId: o.id }))] });
      }
    }
    const here = exact[exact.length - 1] ?? fuzzy[fuzzy.length - 1]?.id ?? null;
    if (here) current = here;
    const refersBack = /\b(this|that|it|the (show|series|movie|film|anime|game|book|manga|comic))\b/i.test(c);
    const target = here ?? (refersBack || current ? current : null);
    perClauseTitle.push(target);
    const t = target ? mediaRow(target) : undefined;

    // --- progress ---------------------------------------------------------------------------
    const seasonM = new RegExp(String.raw`\b(?:finished|completed|wrapped up|done with|watched|caught up (?:on|with))\s+(?:the\s+)?(?:whole\s+)?season\s+${N}\b|\b(?:finished|completed)\s+(?:the\s+)?${N}\s+season\b`, "i").exec(c);
    const rangeM = new RegExp(String.raw`\bepisodes?\s+${N}\s*(?:through|thru|to|until|-|–|and)\s*${N}\b(?:\s+of\s+season\s+${N})?`, "i").exec(c);
    const singleEp = !rangeM && new RegExp(String.raw`\b(?:watched|finished|saw)\s+episode\s+${N}\b(?:\s+of\s+season\s+${N})?`, "i").exec(c);
    if ((seasonM || rangeM || singleEp) && t) {
      if (t.type !== "tv" && t.type !== "anime") {
        out.unresolved.push({ heard: c, why: `${t.title} isn't a show, so episodes can't be marked on it.` });
      } else {
        const detail = getMediaDetail(t.id, db)!;
        const seasonNo = num(seasonM ? seasonM[1] ?? seasonM[2] : rangeM ? rangeM[3] : singleEp ? singleEp[2] : undefined);
        const seasons = detail.segments.filter((s) => s.kind === "season" || s.kind === "cour");
        let seg = seasonNo != null ? seasons.find((s) => s.seasonNumber === seasonNo) ?? null : null;
        if (seasonNo == null) {
          const p = activePointer(detail.segments);
          seg = p.segment ?? (seasons.length === 1 ? seasons[0] : null);
        }
        if (!seg) {
          out.unresolved.push({ heard: c, why: seasonNo != null ? `There's no season ${seasonNo} in your records for ${t.title}. Nothing will be marked.` : `Which season? ${t.title} has ${seasons.length} in your records.`, choices: seasonNo == null ? seasons.map((s) => ({ label: s.label, value: s.id })) : undefined });
        } else {
          let eps = seg.episodes;
          if (rangeM) {
            const a = num(rangeM[1]), b = num(rangeM[2]);
            eps = a != null && b != null ? seg.episodes.filter((e) => e.number >= Math.min(a, b) && e.number <= Math.max(a, b)) : [];
          } else if (singleEp) {
            const a = num(singleEp[1]);
            eps = seg.episodes.filter((e) => e.number === a);
          }
          if (!eps.length) out.unresolved.push({ heard: c, why: `Those episodes aren't in your records for ${t.title} (${seg.label}). Nothing will be marked.` });
          else {
            const todo = eps.filter((e) => e.state !== "watched");
            const span = eps.length === 1 ? `episode ${eps[0].number}` : `episodes ${eps[0].number}–${eps[eps.length - 1].number}`;
            add({ kind: "progress.episodes", mediaId: t.id, certainty: "stated", quote: c, eligible: todo.length > 0, label: todo.length ? `Mark ${seg.label}, ${span} watched (${todo.length} not yet marked)` : `${seg.label}, ${span}: already marked watched`, data: { episodeIds: todo.map((e) => e.id), segmentId: seg.id, span } });
          }
        }
      }
    } else if ((seasonM || rangeM || singleEp) && !t) {
      out.unresolved.push({ heard: c, why: "Which title? None was named or open, so nothing will be marked." });
    }

    const chaptersM = new RegExp(String.raw`\bread\s+${N}\s+(chapters?|issues?|volumes?)\b`, "i").exec(c);
    if (chaptersM) {
      const n = num(chaptersM[1]);
      if (!t) out.unresolved.push({ heard: c, why: "Which title? None was named or open." });
      else if (n && Number.isInteger(n)) {
        const kind = chaptersM[2].toLowerCase().replace(/s$/, "");
        const next = db.prepare(`SELECT u.id, u.number FROM reading_unit u LEFT JOIN reading_mark s ON s.unit_id = u.id WHERE u.media_id = ? AND u.kind = ? AND COALESCE(s.state, 'unread') = 'unread' ORDER BY u.sort_key, u.id LIMIT ?`).all(t.id, kind, n) as { id: number; number: string }[];
        if (next.length === n) add({ kind: "progress.units", mediaId: t.id, certainty: "stated", quote: c, eligible: true, label: `Mark the next ${n} ${kind}${n > 1 ? "s" : ""} read (${next.map((u) => u.number).join(", ")})`, data: { unitIds: next.map((u) => u.id) } });
        else out.unresolved.push({ heard: c, why: next.length ? `Only ${next.length} unread ${kind}s are in your records for ${t.title}; choose which ones on its page.` : `${t.title} has no ${kind}s in your records, so none can be marked.` });
      }
    }

    const hoursM = /\b(played|playing|listened|read|reading)\b/i.test(c)
      ? new RegExp(String.raw`\b(?:for\s+|played\s+|read\s+|listened\s+)(?:about\s+|around\s+|roughly\s+)?${N}\s+(hours?|hrs?|minutes?|mins?)\b|\b${N}\s+(hours?|minutes?)\s+(?:of|playing|into)\b`, "i").exec(c)
      : null;
    if (hoursM) {
      const n = num(hoursM[1] ?? hoursM[3]);
      const unit = (hoursM[2] ?? hoursM[4] ?? "").toLowerCase();
      if (!t) out.unresolved.push({ heard: c, why: "Which title? None was named or open." });
      else if (n) {
        const minutes = Math.round(/^h/.test(unit) ? n * 60 : n);
        const approx = /\b(about|around|roughly|like)\b/i.test(c);
        add({ kind: "session.log", mediaId: t.id, certainty: "stated", quote: c, eligible: !approx, label: `Log a ${minutes >= 60 ? `${+(minutes / 60).toFixed(2)} h` : `${minutes} min`} session${approx ? " (you said about: check it)" : ""}`, data: { durationMin: minutes, note: "" } });
      }
    }
    if (/\b(finished|completed|beat|done with)\s+(the\s+)?dlc\b/i.test(c) && t) add({ kind: "session.log", mediaId: t.id, certainty: "stated", quote: c, eligible: true, label: "Log a session noting you finished the DLC (no duration)", data: { durationMin: null, note: "Finished the DLC" } });

    const statusOf = (): { status: string; label: string } | null => {
      if (/\b(dropped|gave up on|giving up on|abandoned|quit|stopped (watching|reading|playing))\b/i.test(c)) return { status: "dropped", label: "Dropped" };
      if (/\b(finished|completed|beat)\s+(the\s+)?(main story|campaign|game|movie|film|book|series|show|anime|manga|comic|it|this|that)\b/i.test(c) || (here && /\b(finished|completed|beat)\b/i.test(c) && !seasonM && !rangeM && !singleEp && !/\bdlc\b/i.test(c))) return { status: "completed", label: "Completed" };
      if (/\b(started|began|starting|picked up)\b/i.test(c)) return { status: "watching", label: "In progress" };
      if (/\b(on hold|taking a break from|pausing)\b/i.test(c)) return { status: "on_hold", label: "On hold" };
      return null;
    };
    const st = statusOf();
    if (st) {
      if (!t) out.unresolved.push({ heard: c, why: /\bnew\b/i.test(c) ? "Which title? It wasn't named, or isn't in your library yet. Add it first, then record again or pick it here." : "Which title? None was named or open." });
      else {
        const cur = (db.prepare(`SELECT status FROM review WHERE media_id = ?`).get(t.id) as { status: string | null } | undefined)?.status ?? null;
        if (cur !== st.status) add({ kind: "status.set", mediaId: t.id, certainty: "stated", quote: c, eligible: true, label: `Set status to ${st.label}${cur ? ` (now ${cur.replace("_", " ")})` : ""}${/main story|campaign/i.test(c) ? ": main story" : ""}`, data: { status: st.status } });
      }
    }

    if (/\b(want to|wanna|need to|should|gonna|going to)\s+(watch|read|play|check out|try)\b.*\b(later|sometime|eventually|someday|at some point|soon)\b|\b(add|put)\b.*\b(watch ?list|reading list|backlog|my list)\b/i.test(c)) {
      if (t) add({ kind: "watchlist.add", mediaId: t.id, certainty: "stated", quote: c, eligible: true, label: "Add to your list (Plan to watch/read/play)", data: {} });
      else out.unresolved.push({ heard: c, why: "That title isn't in your library yet. Add it first (nothing is added to your list automatically)." });
    }
    if (/\b(planning|plan|want|going|gonna)\s+to\s+(replay|rewatch|reread|revisit|play .* again|watch .* again)\b/i.test(c) && t) add({ kind: "queue.add", mediaId: t.id, certainty: "stated", quote: c, eligible: true, label: "Add to your queue (Someday) to revisit", data: { lane: "someday" } });

    // --- ratings ------------------------------------------------------------------------------
    const aspectHere = ASPECTS.filter((a) => a.re.test(c) && a.key !== "overall");
    const r = parseRating(c);
    if (r && t) {
      const criterionRating = aspectHere.length === 1 && !/\boverall\b|\bgive it\b|\brate it\b/i.test(c);
      if (criterionRating) {
        const a = aspectHere[0];
        const notes = aspectNotes.get(t.id) ?? new Map();
        aspectNotes.set(t.id, notes);
        const n = notes.get(a.key) ?? { quotes: [], sentiments: [], explicit: null, explicitSpoken: null };
        n.explicit = r.stars;
        n.explicitSpoken = r.spoken;
        notes.set(a.key, n);
      } else {
        add({ kind: "rating.overall", mediaId: t.id, certainty: "stated", quote: c, eligible: false, label: r.stars != null ? `Rate ${t.title} ${r.stars}★ (you said “${r.spoken}”)` : r.scale == null ? `You said “${r.spoken}”. Out of 5 or out of 10? Choose before saving.` : `You said “${r.spoken}” = ${(+(r.value / (r.scale === 10 ? 2 : r.scale === 100 ? 20 : 1)).toFixed(2))}★. Ratings are kept in half stars: choose ${r.choices.join("★ or ")}★.`, data: { spoken: r.spoken, value: r.value, scale: r.scale, stars: r.stars, choices: r.choices } });
      }
    }

    // --- review sections (your sentences, grouped) ---------------------------------------------
    if (t) {
      const rv = quotesFor(t.id);
      const sen = sentimentOf(c);
      const asking = RECOMMEND.test(c);
      const isOpinion = !asking && (sen.sentiment !== "neutral" || aspectHere.length > 0 || r != null);
      if (isOpinion) {
        if (ASPECTS.find((a) => a.key === "overall")!.re.test(c) || (!aspectHere.length && rv.summary.length < 3)) rv.summary.push(c);
        if (sen.sentiment === "positive") rv.strengths.push(c);
        if (sen.sentiment === "negative") rv.weaknesses.push(c);
        for (const a of aspectHere) (rv.aspects[a.key] ??= []).push(c);
        if (/\boverall\b/i.test(c)) (rv.aspects.overall ??= []).push(c);
        const notes = aspectNotes.get(t.id) ?? new Map();
        aspectNotes.set(t.id, notes);
        for (const a of aspectHere) {
          const n = notes.get(a.key) ?? { quotes: [], sentiments: [], explicit: null, explicitSpoken: null };
          n.quotes.push(c);
          n.sentiments.push(sen);
          notes.set(a.key, n);
        }
      }
    }

    // --- characters ----------------------------------------------------------------------------
    const chars = charactersIn(db, c, target);
    for (const ch of chars) {
      const fav = /\b(favou?rite|best character|my fave|love(d)? (him|her|them)|goat)\b/i.test(c);
      add({ kind: "character.note", mediaId: target, title: ch.name, certainty: "stated", quote: c, eligible: true, label: `Add this to your notes on ${ch.name}${fav ? " and mark as a favourite" : ""}`, data: { characterId: ch.id, favorite: fav } });
    }

    // --- lore, theories, interpretations --------------------------------------------------------
    const theory = /\b(my theory|i think|i bet|i suspect|i predict|prediction|probably|maybe|what if|i wonder|fan theory|i reckon|could be that)\b/i.test(c);
    const interp = /\b(to me|i interpret|i read it as|i feel like it'?s about|it'?s really about|symboli[sz]e)\b/i.test(c);
    const loreish = /\b(lore|canon|canonically|timeline|backstory|world|powers?|abilit(y|ies)|magic system|connected to|same universe|prequel|sequel)\b/i.test(c);
    const explicitTheory = /\b(my theory|fan theory|i predict|my prediction|i bet)\b/i.test(c);
    if (explicitTheory || ((theory || interp) && (loreish || chars.length || /\b(will|going to|is actually|is secretly|turns out|ending)\b/i.test(c)))) {
      const kind = theory || explicitTheory ? "theory" : "interpretation";
      add({ kind: "lore.note", mediaId: target, certainty: "stated", quote: c, eligible: true, label: theory || explicitTheory ? "Save as a theory (kept as your theory, never as canon)" : "Save as your interpretation", data: { kind, verification: kind === "theory" ? "theory" : "personal" } });
    } else if (loreish && /\b(is|are|was|were|has|have)\b/i.test(c) && target && !isOpinionOnly(c)) {
      add({ kind: "lore.note", mediaId: target, certainty: "stated", quote: c, eligible: false, label: "Save as a lore note (marked as your note, not a verified fact)", data: { kind: "lore", verification: "personal" } });
    }

    // --- memories -------------------------------------------------------------------------------
    const with_ = people.filter((p) => new RegExp(String.raw`\b${norm(p.name).replace(/ /g, "\\s+")}\b`, "i").test(norm(c)));
    if (/\b(remember|reminds me|memory|first time|when i was|back when|growing up|nostalgi\w*|at the cinema|in theaters?|with my|together)\b/i.test(c) || (with_.length && /\bwith\b/i.test(c) && !/\b(want|recommend|something)\b/i.test(c))) {
      add({ kind: "memory.add", mediaId: target, certainty: "stated", quote: c, eligible: false, label: `Save as a memory${with_.length ? ` (with ${with_.map((p) => p.name).join(", ")})` : ""}`, data: { people: with_.map((p) => p.id) } });
    }

    // --- recommendation requests ----------------------------------------------------------------
    if (RECOMMEND.test(c)) {
      add({ kind: "recommend.ask", mediaId: null, title: "Recommendations", certainty: "stated", quote: c, eligible: false, label: "Ask the Assistant for picks (nothing is added to your list)", data: { q: c.slice(0, 300) } });
    }
  }

  // Per title: suggested criterion scores and a review made of your own sentences.
  for (const [mediaId, notes] of aspectNotes) {
    const m = mediaRow(mediaId);
    if (!m) continue;
    const crit = listCriteria(db, m.type).filter((x) => !x.hidden);
    const items: { criterion: string; label: string; quotes: string[]; sentiment: Sentiment; suggested: number | null; explicit: boolean; spoken: string | null }[] = [];
    for (const [aspect, n] of notes) {
      const a = ASPECTS.find((x) => x.key === aspect)!;
      const c = a.criterion ? crit.find((x) => x.key === a.criterion) : undefined;
      if (!c) continue;
      const existing = items.find((i) => i.criterion === c.key);
      const sents = n.sentiments.map((s) => s.sentiment);
      const sentiment: Sentiment = sents.includes("positive") && sents.includes("negative") ? "mixed" : sents.find((s) => s !== "neutral") ?? "neutral";
      const strongest = n.sentiments.reduce<0 | 1 | 2>((x, s) => (s.strength > x ? s.strength : x), 0);
      const suggested = n.explicit ?? suggestedScore({ sentiment, strength: strongest });
      if (existing) {
        existing.quotes.push(...n.quotes);
        if (n.explicit != null) (existing.suggested = n.explicit), (existing.explicit = true), (existing.spoken = n.explicitSpoken);
        continue;
      }
      items.push({ criterion: c.key, label: c.label, quotes: n.quotes, sentiment, suggested, explicit: n.explicit != null, spoken: n.explicitSpoken });
    }
    if (items.length) {
      const prev = db.prepare(`SELECT criterion, score FROM criterion_score WHERE media_id = ?`).all(mediaId) as { criterion: string; score: number }[];
      add({ kind: "criteria.scores", mediaId, certainty: items.every((i) => i.explicit) ? "stated" : "suggested", quote: items.flatMap((i) => i.quotes).slice(0, 3).join(" … "), eligible: false, label: `Review ${items.length} criterion score${items.length > 1 ? "s" : ""} for ${m.title}`, data: { items: items.map((i) => ({ ...i, previous: prev.find((p) => p.criterion === i.criterion)?.score ?? null })) } });
    }
  }
  for (const [mediaId, rv] of reviewBy) {
    const any = rv.summary.length + rv.strengths.length + rv.weaknesses.length + Object.keys(rv.aspects).length;
    if (!any) continue;
    if (ctx.mode === "review" || rv.strengths.length + rv.weaknesses.length >= 2 || Object.keys(rv.aspects).length >= 2) {
      add({ kind: "review.text", mediaId, certainty: "stated", quote: rv.summary[0] ?? rv.strengths[0] ?? rv.weaknesses[0] ?? "", eligible: false, label: "Add these thoughts to your review (added below what's there; nothing is replaced)", data: { sections: rv } });
    }
  }
  const primary = ctx.mediaId ?? perClauseTitle.find((x) => x != null) ?? null;
  if (primary && reviewBy.get(primary)) out.review = reviewBy.get(primary)!;

  if (ctx.mode === "recap") {
    add({ kind: "journal.recap", mediaId: null, title: "Daily recap", certainty: "stated", quote: cls[0] ?? "", eligible: true, label: `Save as your journal entry for ${ctx.day} (your words, linked to ${out.media.length} title${out.media.length === 1 ? "" : "s"})`, data: { day: ctx.day, mediaIds: out.media.map((m) => m.mediaId) } });
  }

  // Summary: your own sentences that carry the most (titles, progress, ratings), up to four.
  const scored = cls.map((c, i) => ({ c, i, w: (perClauseTitle[i] != null ? 1 : 0) + (parseRating(c) ? 2 : 0) + (out.suggestions.some((s) => s.quote === c && s.kind !== "review.text") ? 2 : 0) + (sentimentOf(c).strength ? 1 : 0) }));
  out.summary = scored.filter((x) => x.w > 0).sort((a, b) => b.w - a.w || a.i - b.i).slice(0, 4).sort((a, b) => a.i - b.i).map((x) => x.c);
  if (!out.summary.length) out.summary = cls.slice(0, 2);
  return out;
}

const RECOMMEND = /\b(recommend|suggest|i want more|i'?d like more|looking for|i prefer|i'?m in the mood for|something (short|to watch|to play|to read|with|like)|what should i (watch|play|read))\b/i;
const isOpinionOnly = (c: string) => sentimentOf(c).sentiment !== "neutral" && !/\b(lore|canon|timeline|backstory|powers?|abilit)/i.test(c);

/** Characters named in the text: full names anywhere; a first name alone only for characters of the title being discussed. */
function charactersIn(db: DB, text: string, mediaId: number | null): { id: number; name: string }[] {
  const hay = ` ${norm(text)} `;
  let rows: { id: number; name: string; media: number | null }[] = [];
  try {
    rows = db.prepare(`SELECT c.id, c.name, (SELECT media_id FROM character_role r WHERE r.character_id = c.id AND r.media_id = ?) AS media FROM character c`).all(mediaId ?? -1) as typeof rows;
  } catch {
    return [];
  }
  const found: { id: number; name: string }[] = [];
  for (const r of rows) {
    const full = norm(r.name);
    if (full.length < 3) continue;
    if (hay.includes(` ${full} `)) {
      found.push({ id: r.id, name: r.name });
      continue;
    }
    const first = full.split(" ")[0];
    if (r.media != null && first.length >= 4 && full.includes(" ") && hay.includes(` ${first} `)) found.push({ id: r.id, name: r.name });
  }
  return found;
}
