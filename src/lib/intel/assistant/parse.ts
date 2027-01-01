import type { DB } from "../../db";
import { timeZoneOf } from "../../analytics/ledger";
import { todayIn, addDays } from "../../analytics/time";
import type { AskContext, Intent, IntentKind, Kind } from "./types";

/**
 * Deterministic question understanding. No model, no network: patterns over the words you typed,
 * plus matching against YOUR library's titles and people. The result says what was matched so the
 * answer can show how the question was read.
 */

const TYPE_WORDS: [RegExp, Kind][] = [
  [/\b(movies?|films?|cinema)\b/, "movie"],
  [/\b(tv|shows?|series|sitcoms?)\b/, "tv"],
  [/\banime\b/, "anime"],
  [/\b(games?|gaming|play(ing)?)\b/, "game"],
  [/\b(books?|novels?)\b/, "book"],
  [/\bmanga\b/, "manga"],
  [/\b(comics?|issues?)\b/, "comic"],
];

const WORD_NUM: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12 };

export function parseBudget(q: string): number | undefined {
  if (/\bhalf an? hour\b/.test(q)) return 30;
  // Digits may touch the unit ("90min", "2h"); number words need a space and a full unit word,
  // so "anime am" or "a m" never read as a time.
  const words = "(a|an|one|two|three|four|five|six|seven|eight|nine|ten|twelve)";
  const n = (s: string) => WORD_NUM[s] ?? Number(s.replace(",", "."));
  const half = (m: string) => (/\band (a )?half\b/.test(m) ? 30 : 0);
  const hm = /\b(\d+)\s*h(?:ours?|rs?)?\s*(?:and\s*)?(\d+)\s*m(?:in(?:ute)?s?)?\b/.exec(q);
  if (hm) return Number(hm[1]) * 60 + Number(hm[2]);
  const h = new RegExp(`\\b(?:(\\d+(?:[.,]\\d+)?)\\s*(?:h|hrs?|hours?)|${words}\\s+(?:hrs?|hours?))\\b(?:\\s*and (?:a )?half)?`).exec(q);
  if (h) return Math.round(n(h[1] ?? h[2]) * 60 + half(h[0]));
  const m = new RegExp(`\\b(?:(\\d+)\\s*(?:m|mins?|minutes?)|${words}\\s+(?:mins?|minutes?))\\b`).exec(q);
  if (m) return Math.round(n(m[1] ?? m[2]));
  const d = new RegExp(`\\b(?:(\\d+)\\s*days?|${words}\\s+days?)\\b`).exec(q);
  if (d) return Math.round(n(d[1] ?? d[2]) * 24 * 60);
  return undefined;
}

export function parseRange(q: string, today: string): Intent["range"] {
  const y = Number(today.slice(0, 4));
  const mo = today.slice(0, 7);
  const lastDayOf = (ym: string) => `${ym}-${String(new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate()).padStart(2, "0")}`;
  if (/\blast year\b/.test(q)) return { from: `${y - 1}-01-01`, to: `${y - 1}-12-31`, label: String(y - 1) };
  if (/\bthis year\b|\bso far this year\b/.test(q)) return { from: `${y}-01-01`, to: today, label: `${y} so far` };
  if (/\bthis month\b/.test(q)) return { from: `${mo}-01`, to: lastDayOf(mo), label: "this month" };
  if (/\blast month\b/.test(q)) {
    const d = new Date(Date.UTC(y, Number(mo.slice(5, 7)) - 2, 1)).toISOString().slice(0, 7);
    return { from: `${d}-01`, to: lastDayOf(d), label: "last month" };
  }
  if (/\bthis week\b/.test(q)) return { from: addDays(today, -6), to: today, label: "the last 7 days" };
  const yr = /\b(?:in|of|during|for)\s+(19[5-9]\d|20\d\d)\b/.exec(q) ?? /\b(19[5-9]\d|20\d\d)\b/.exec(q);
  if (yr) {
    const n = Number(yr[1]);
    if (n <= y) return { from: `${n}-01-01`, to: `${n}-12-31`, label: String(n) };
  }
  if (/\bever\b|\ball[- ]time\b|\blifetime\b/.test(q)) return undefined;
  return undefined;
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** Library titles named in the text: whole-word matches, longest first, never overlapping. */
export function findTitles(db: DB, text: string): number[] {
  const hay = ` ${norm(text)} `;
  if (hay.trim().length < 2) return [];
  const rows = db.prepare(`SELECT id, title FROM media`).all() as { id: number; title: string }[];
  const cands = rows
    .map((r) => ({ id: r.id, n: norm(r.title) }))
    .filter((r) => r.n.length >= 2)
    .sort((a, b) => b.n.length - a.n.length);
  const taken: [number, number][] = [];
  const found: number[] = [];
  for (const c of cands) {
    if (COMMON.has(c.n)) continue;
    let from = 0;
    for (;;) {
      const i = hay.indexOf(` ${c.n} `, from);
      if (i < 0) break;
      const span: [number, number] = [i, i + c.n.length + 1];
      if (!taken.some(([a, b]) => span[0] < b && a < span[1])) {
        taken.push(span);
        if (!found.includes(c.id)) found.push(c.id);
        break;
      }
      from = i + 1;
    }
  }
  // Keep the order they appear in the question.
  return found.sort((a, b) => hay.indexOf(` ${cands.find((c) => c.id === a)!.n} `) - hay.indexOf(` ${cands.find((c) => c.id === b)!.n} `));
}
/** Levenshtein distance with an early exit above `max`. */
function dist(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (cur[j] < best) best = cur[j];
    }
    if (best > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

/**
 * Titles named approximately: other titles you recorded (aliases, original titles), a missing
 * "the", or a small typo in a title of 5+ letters. Only used when nothing matched exactly; each
 * match is reported back so you can see what was heard.
 */
export function findTitlesFuzzy(db: DB, text: string): { id: number; heard: string; title: string }[] {
  const words = norm(text).split(" ").filter(Boolean);
  if (!words.length) return [];
  const names: { id: number; n: string; title: string }[] = [];
  for (const r of db.prepare(`SELECT id, title, original_title FROM media`).all() as { id: number; title: string; original_title: string | null }[]) {
    names.push({ id: r.id, n: norm(r.title).replace(/^the /, ""), title: r.title });
    if (r.original_title) names.push({ id: r.id, n: norm(r.original_title).replace(/^the /, ""), title: r.title });
  }
  try {
    for (const a of db.prepare(`SELECT a.media_id AS id, a.title AS alias, m.title FROM media_alias a JOIN media m ON m.id = a.media_id WHERE a.title IS NOT NULL`).all() as { id: number; alias: string; title: string }[]) names.push({ id: a.id, n: norm(a.alias).replace(/^the /, ""), title: a.title });
  } catch {
    /* older schema */
  }
  const byLen = new Map<number, typeof names>();
  for (const x of names) if (x.n.length >= 5 && !COMMON.has(x.n)) byLen.set(x.n.split(" ").length, [...(byLen.get(x.n.split(" ").length) ?? []), x]);
  const out: { id: number; heard: string; title: string; d: number; at: number }[] = [];
  const used = new Set<number>();
  for (let len = Math.min(6, words.length); len >= 1; len--) {
    const cands = byLen.get(len);
    if (!cands) continue;
    for (let i = 0; i + len <= words.length; i++) {
      if ([...Array(len).keys()].some((k) => used.has(i + k))) continue;
      const gram = words.slice(i, i + len).join(" ");
      if (gram.length < 5) continue;
      const max = gram.length >= 12 ? 2 : 1;
      let best: (typeof cands)[number] | null = null;
      let bd = max + 1;
      for (const c of cands) {
        if (c.n[0] !== gram[0]) continue;
        const d = dist(gram, c.n, max);
        if (d < bd) (bd = d), (best = c);
      }
      if (best && !out.some((o) => o.id === best!.id)) {
        out.push({ id: best.id, heard: gram, title: best.title, d: bd, at: i });
        for (let k = 0; k < len; k++) used.add(i + k);
      }
    }
  }
  return out.sort((a, b) => a.at - b.at).map(({ id, heard, title }) => ({ id, heard, title }));
}

const FOLLOW_UP = /^(and|also|plus|then|ok(ay)?|so)\b|^(what|how) about\b|^same\b|^(now|but) (for|with|only)\b|^only\b|^just\b/;
const ORDINAL: Record<string, number> = { first: 0, "1st": 0, second: 1, "2nd": 1, third: 2, "3rd": 2, fourth: 3, last: -1 };

/** Words that are also titles but far more likely to be ordinary words in a question. */
const COMMON = new Set(["it", "this", "that", "tonight", "up", "us", "her", "him", "them", "you", "me", "now", "home", "next", "love", "together", "trip", "friends", "family", "games", "movies", "anime", "books", "manga", "comics", "shows", "the", "a", "an"]);

function findPeople(db: DB, q: string): { id: number; name: string }[] {
  const hay = ` ${norm(q)} `;
  return (db.prepare(`SELECT id, name FROM person`).all() as { id: number; name: string }[]).filter((p) => norm(p.name).length >= 2 && hay.includes(` ${norm(p.name)} `));
}

const RULES: [IntentKind, RegExp][] = [
  // Sprint 05 (specific phrasings first, so older questions keep their meaning). "Help me build a
  // tournament" is a tournament question, not a request for help, so that rule comes first.
  ["tournament-help", /\b(tournament|bracket)\b/],
  ["help", /^(help|\?|what can (you|i) (do|ask)|how does this work)\b/],
  ["research-opportunities", /\bspecular hq\b|\bresearch (opportunit\w*|ideas?)\b/],
  ["leisure-fit", /\b(free time|leisure|ash hq|approved (time|window)|free window)\b/],
  ["vs-audience", /\b(than (the )?(audience|critics|everyone|other people|most people|imdb|the crowd)|(the )?audience (score|rating)s?|underrated|overrated|acclaimed\b.*\b(land|like|enjoy)|didn'?t land)\b/],
  ["on-this-day", /\b(this time last year|this time (\w+ )?years? ago|a year ago today|on this day|time machine)\b/],
  ["period-memories", /\b(memor(y|ies)|moments?|journal)\b.*\b(this year|last year|this month|last month|in (19[5-9]\d|20\d\d))\b/],
  ["likely-enjoy", /\b(most likely|likely to) (enjoy|like|love)\b|\bwould i (most )?(enjoy|like|love)\b|\bpredict(ed)? (my )?(enjoyment|rating)\b|\bforecast\b/],
  ["franchise-next", /\bfranchises? (should i|to) (explore|start|try|get into)( next)?\b|\b(explore|start|try|get into) (a |which )?(new )?franchise\b|\bwhich franchise next\b|\bfranchises? (should i|to) (continue|pick up|carry on)\b|\bcontinue (a |which )?franchise\b/],
  ["upcoming-franchise", /\bfranchises?\b.*\b(upcoming|coming out|new releases?|release dates?)\b|\b(upcoming|coming out)\b.*\bfranchises?\b/],
  ["character-consistency", /\bcharacters?\b.*\b(consistent(ly)?|always|reliably)\b|\b(consistent(ly)?|always)\b.*\bcharacters?\b/],
  ["revisit", /\b(what|which) (should|could|might) i (revisit|replay|rewatch|reread|go back to)\b|\bworth (revisiting|rewatching|replaying|rereading)\b|\b(revisit|replay|rewatch|reread|go back to)\b.*\b(games?|movies?|films?|shows?|anime|books?|manga)\b|\b(games?|movies?|films?|shows?|anime|books?|manga)\b.*\b(revisit|replay|rewatch|reread)\b/],
  ["unfinished-aligned", /\bunfinished\b.*\b(interests?|taste|into lately|aligned?)\b|\b(align(ed)?|match(es)?) (with )?my (current )?interests\b/],
  ["saved-comparisons", /\b(saved|my) comparisons?\b/],
  ["hall-of-fame", /\bhall of fame\b|\ball[- ]time (greats|favou?rites list)\b|\binducted\b/],
  ["awards", /\b(awards?|nominees?|nominations?|winners?|(movie|film|anime|game|book|show|character|villain|soundtrack) of the year)\b/],
  ["moments", /\b(moments?|scenes?|fights?)\b/],
  ["memories", /\b(memor(y|ies)|remember|nostalg\w*|memory vault)\b/],
  ["wiki", /\b(wiki|my notes|lore notes|theor(y|ies))\b/],
  ["never-rated", /\b(never rated|not rated|unrated|haven'?t rated|didn'?t rate|forgot to rate|without (a )?rating|no rating)\b/],
  ["decide", /\bcompar(e|ing|ison)\b|\b(decide|choose|pick|deciding|choosing)\b.*\bbetween\b|\bwhich (one )?should i\b.*\bor\b|\bshould i (watch|play|read|start)\b.*\bor\b|\b(vs\.?|versus)\b/],
  ["before-release", /\b(before (the )?(new|upcoming|next|release)|watch before|catch up (on .* )?before|prepare for|ready for the (new|next)|ahead of the)\b/],
  ["subscription-value", /\b(subscriptions?|services?|worth (it|paying|keeping)|value for money|what am i paying|spend(ing)?|cost per)\b/],
  ["taste-change", /\b(taste(s)? (has |have )?chang|changed my taste|how has my taste|taste evolv|my taste (changed|shifted)|tastes? over time)\b/],
  ["genres-enjoyed", /\b(genres?\b.*\b(enjoy|like|love|prefer|best)|(enjoy|like|love|prefer)\b.*\bgenres?|favou?rite genres?|genres? i (really|genuinely|actually))/],
  ["top-characters", /\bcharacters?\b/],
  ["franchises-revisit", /\b(franchises?|revisit|universes?|go back to)\b/],
  ["abandoned", /\b(abandon(ed)?|neglect(ed)?|forgot(ten)? about|haven'?t touched|gave up|stalled|left unfinished|longest[- ](?:untouched|since)|collecting dust)\b/],
  ["closest-to-finish", /\b(closest to (finish\w*|done|complet\w*)|nearly (done|finished|complete)|almost (done|finished|complete)|close to finishing|nearest to finish\w*|least left)\b/],
  ["finish-within", /\b(can i finish|finish\b.*\b(in|within|under)\b|complete\b.*\b(in|within)\b|done (in|within))\b/],
  ["trip", /\b(trip|flight|plane|vacation|holiday|travel(l?ing)?|train ride|road trip|offline|commute)\b/],
  ["priorities", /\b(priorit(y|ies|ise|ize)|focus on|what should i (focus|tackle)|plan (for )?(this|next) (month|week)|to-?do)\b/],
  ["favorites", /\b(favou?rites?|best|top|highest[- ]rated|loved|most enjoyed)\b/],
  ["similar", /\b(similar|like this|more like|something like)\b/],
  ["together", /\b(together|with (my )?(partner|wife|husband|girlfriend|boyfriend|friends?|family|kids|roommate|sister|brother|mum|mom|dad))\b/],
  ["tonight", /\b(tonight|this evening|right now|today|what (should|can|could|shall) i (watch|play|read|do)|something to (watch|play|read)|what'?s next|up next|(any|give me an?) (ideas?|suggestions?|recommendations?)|(recommend|suggest) (me )?(something|a|an)|i'?m bored|what to (watch|play|read))\b/],
  ["stats", /\b(how (many|much|long)|total|count|number of|hours? (did|have) i|time (did|have) i spent|stats?|statistics|most watched|watched the most)\b/],
  ["title-lookup", /\b(my rating|did i (rate|like|watch|finish|play|read)|when did i|where am i|how far|progress|status of|tell me about|what did i think)\b/],
];

export function parse(db: DB, question: string, ctx: AskContext = {}): Intent {
  const q = question.toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, " ").trim();
  const today = todayIn(timeZoneOf(db));
  let types = [...new Set(TYPE_WORDS.filter(([re]) => re.test(q)).map(([, k]) => k))];
  let mediaIds = findTitles(db, question);
  let fuzzy: Intent["fuzzy"];
  const people = findPeople(db, q);
  const prev = ctx.previous;
  if (!mediaIds.length && ctx.mediaId && /\b(this|it|this one|here)\b/.test(q)) mediaIds = [ctx.mediaId];
  let kind: IntentKind = "unknown";
  let matched = "";
  for (const [k, re] of RULES) {
    const m = re.exec(q);
    if (m) {
      kind = k;
      matched = m[0];
      break;
    }
  }
  // Follow-ups: "what about anime?", "and last year?", "same but games", "the second one".
  let range = parseRange(q, today);
  let budgetMin = parseBudget(q);
  let followUp = false;
  if (prev) {
    const short = q.split(" ").length <= 5;
    const changesOnly = (types.length > 0 || !!range || budgetMin != null) && (kind === "unknown" || kind === "tonight" || kind === "favorites" || kind === "stats");
    const ord = /\b(?:the )?(first|1st|second|2nd|third|3rd|fourth|last)(?: one)?\b/.exec(q);
    const pronoun = /\b(it|that one|that|this one|them|those|these)\b/.test(q) && !mediaIds.length;
    if (FOLLOW_UP.test(q) && (kind === "unknown" || changesOnly)) followUp = true;
    else if (short && kind === "unknown" && (types.length || range || budgetMin != null || ord || pronoun)) followUp = true;
    if (followUp) {
      kind = prev.kind;
      matched = "follow-up";
      if (!types.length && !/\b(everything|all kinds|anything)\b/.test(q)) types = prev.types;
      if (!range && !/\b(ever|all[- ]time)\b/.test(q)) range = prev.range;
      if (budgetMin == null) budgetMin = prev.budgetMin;
      if (!mediaIds.length) mediaIds = prev.mediaIds;
    }
    if (ord && prev.mediaIds.length && !findTitles(db, question).length) {
      const i = ORDINAL[ord[1]];
      const pick = prev.mediaIds[i < 0 ? prev.mediaIds.length - 1 : i];
      if (pick) {
        mediaIds = [pick];
        if (kind === "unknown" || followUp) kind = kind === "decide" || kind === "unknown" ? "title-lookup" : kind;
        followUp = true;
      }
    } else if (pronoun && prev.mediaIds.length && kind !== "unknown" && !followUp) {
      mediaIds = prev.mediaIds;
      followUp = true;
    }
  }
  // Approximate title matches (aliases, original titles, a small typo) when nothing matched exactly.
  if (!mediaIds.length && (kind === "unknown" || kind === "title-lookup" || kind === "decide" || kind === "similar")) {
    const f = findTitlesFuzzy(db, question);
    if (f.length) {
      fuzzy = f;
      mediaIds = f.map((x) => x.id);
    }
  }
  // "with Sam": a named person means Together.
  if (people.length && (kind === "tonight" || kind === "unknown") && /\bwith\b/.test(q)) kind = "together";
  // Two or more titles joined by "or"/"and"/"vs" is a decision or comparison, whatever else was said.
  if (mediaIds.length >= 2 && /\bor\b|\band\b|,|\bvs\b/.test(q) && ["unknown", "tonight", "title-lookup"].includes(kind)) kind = "decide";
  // A lone title with no other intent: look it up.
  if (kind === "unknown" && mediaIds.length === 1) kind = "title-lookup";
  if (kind === "unknown" && ctx.mediaId && /\b(this|it)\b/.test(q)) {
    mediaIds = [ctx.mediaId];
    kind = "title-lookup";
  }
  const measure = kind === "stats" ? (/\b(hours?|time|long|minutes?)\b/.test(q) ? "time" : /\bepisodes?\b/.test(q) ? "episodes" : /\bchapters?\b/.test(q) ? "chapters" : /\bissues?\b/.test(q) ? "issues" : /\brewatch/.test(q) ? "rewatches" : /\bcinema|theat(er|re)\b/.test(q) ? "cinema" : "titles") : undefined;
  return { kind, types, budgetMin, range, mediaIds, people, measure, matched, followUp: followUp || undefined, fuzzy };
}
