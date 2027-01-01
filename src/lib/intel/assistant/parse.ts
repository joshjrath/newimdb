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
/** Words that are also titles but far more likely to be ordinary words in a question. */
const COMMON = new Set(["it", "this", "that", "tonight", "up", "us", "her", "him", "them", "you", "me", "now", "home", "next", "love", "together", "trip", "friends", "family", "games", "movies", "anime", "books", "manga", "comics", "shows", "the", "a", "an"]);

function findPeople(db: DB, q: string): { id: number; name: string }[] {
  const hay = ` ${norm(q)} `;
  return (db.prepare(`SELECT id, name FROM person`).all() as { id: number; name: string }[]).filter((p) => norm(p.name).length >= 2 && hay.includes(` ${norm(p.name)} `));
}

const RULES: [IntentKind, RegExp][] = [
  ["help", /^(help|\?|what can (you|i) (do|ask)|how does this work)\b/],
  ["never-rated", /\b(never rated|not rated|unrated|haven'?t rated|didn'?t rate|forgot to rate|without (a )?rating|no rating)\b/],
  ["decide", /\b(decide|choose|pick|deciding|choosing)\b.*\bbetween\b|\bwhich (one )?should i\b.*\bor\b|\bshould i (watch|play|read|start)\b.*\bor\b|\b(vs\.?|versus)\b/],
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
  ["tonight", /\b(tonight|this evening|right now|today|what (should|can|could) i (watch|play|read|do)|something to (watch|play|read)|what'?s next|up next)\b/],
  ["stats", /\b(how (many|much|long)|total|count|number of|hours? (did|have) i|time (did|have) i spent|stats?|statistics)\b/],
  ["title-lookup", /\b(my rating|did i (rate|like|watch|finish|play|read)|when did i|where am i|how far|progress|status of|tell me about|what did i think)\b/],
];

export function parse(db: DB, question: string, ctx: AskContext = {}): Intent {
  const q = question.toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, " ").trim();
  const today = todayIn(timeZoneOf(db));
  const types = [...new Set(TYPE_WORDS.filter(([re]) => re.test(q)).map(([, k]) => k))];
  let mediaIds = findTitles(db, question);
  const people = findPeople(db, q);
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
  // "with Sam": a named person means Together.
  if (people.length && (kind === "tonight" || kind === "unknown") && /\bwith\b/.test(q)) kind = "together";
  // Two or more titles joined by "or" is a decision, whatever else was said.
  if (mediaIds.length >= 2 && /\bor\b|,/.test(q) && ["unknown", "tonight", "title-lookup"].includes(kind)) kind = "decide";
  // A lone title with no other intent: look it up.
  if (kind === "unknown" && mediaIds.length === 1) kind = "title-lookup";
  if (kind === "unknown" && ctx.mediaId && /\b(this|it)\b/.test(q)) {
    mediaIds = [ctx.mediaId];
    kind = "title-lookup";
  }
  // "play" as a verb in "what should I play" also names games.
  const measure = kind === "stats" ? (/\b(hours?|time|long|minutes?)\b/.test(q) ? "time" : /\bepisodes?\b/.test(q) ? "episodes" : /\bchapters?\b/.test(q) ? "chapters" : /\bissues?\b/.test(q) ? "issues" : /\brewatch/.test(q) ? "rewatches" : /\bcinema|theat(er|re)\b/.test(q) ? "cinema" : "titles") : undefined;
  return { kind, types, budgetMin: parseBudget(q), range: parseRange(q, today), mediaIds, people, measure, matched };
}
