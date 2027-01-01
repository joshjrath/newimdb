import { getDb, type DB } from "../../db";
import { buildCtx, HANDLERS, HELP_EXAMPLES } from "./answers";
import { parse } from "./parse";
import { forbiddenRequest } from "./proposals";
import type { Answer, AskContext, IntentKind } from "./types";

export type { Answer, AskContext, Intent, IntentKind } from "./types";
export { HELP_EXAMPLES } from "./answers";

/** Every kind the local engine can answer (the only values an external router may pick). */
export const ROUTABLE: readonly IntentKind[] = Object.keys(HANDLERS).filter((k) => k !== "unknown") as IntentKind[];

const UNDERSTOOD: Record<IntentKind, string> = {
  tonight: "What to do tonight",
  together: "What to watch together",
  "closest-to-finish": "Closest to finishing",
  abandoned: "Longest untouched",
  "finish-within": "What fits in a time budget",
  trip: "A list for a trip",
  favorites: "Your highest rated",
  "top-characters": "Your top characters",
  "genres-enjoyed": "Genres you enjoy",
  "franchises-revisit": "Franchises to revisit",
  "before-release": "What to watch before a release",
  "subscription-value": "Services and value",
  "taste-change": "How your taste changed",
  priorities: "Priorities for the period",
  decide: "Deciding between titles",
  "never-rated": "Finished but unrated",
  stats: "Statistics",
  "title-lookup": "About a title",
  similar: "Similar titles in your library",
  moments: "Your moments",
  memories: "Your memories",
  awards: "Your Specular Awards",
  "hall-of-fame": "Your Hall of Fame",
  wiki: "Your wiki notes",
  "saved-comparisons": "Your saved comparisons",
  help: "What I can answer",
  "likely-enjoy": "What you'd most likely enjoy (forecast)",
  revisit: "What to revisit",
  "franchise-next": "Which franchise to explore next",
  "character-consistency": "Characters you consistently rate highly",
  "vs-audience": "You versus the audience",
  "leisure-fit": "What fits your approved free time",
  "upcoming-franchise": "Upcoming releases in your franchises",
  "research-opportunities": "Research opportunities for Specular HQ (proposal)",
  "period-memories": "Memories from a period",
  "on-this-day": "This time in past years",
  "tournament-help": "A spoiler-safe tournament (proposal)",
  "unfinished-aligned": "Unfinished titles matching your current interests",
  unknown: "Not something I can answer from your records",
};

/**
 * Answer a question from your records. Local and deterministic: the same question over the
 * same library gives the same answer. `route` lets a validated external router choose the kind
 * (see llm.ts); the answer itself is still computed here.
 */
export function ask(question: string, ctx: AskContext = {}, opts: { route?: IntentKind | null } = {}, db: DB = getDb()): Answer {
  const q = question.trim().slice(0, 500);
  const intent = parse(db, q, ctx);
  const routed = !!opts.route && intent.kind === "unknown";
  if (routed) intent.kind = opts.route!;
  const base = { question: q, intent: intent.kind, routing: routed ? ("llm-routed" as const) : ("local" as const) };
  const forbidden = forbiddenRequest(q);
  if (forbidden)
    return {
      ...base,
      intent: "unknown",
      state: "unknown",
      text: `I can't ${forbidden}. The Assistant only reads your records and can suggest adding to your queue, a plan or a list, always with a preview you confirm.`,
      cards: [], stats: [], evidence: [], links: [], offers: [],
      followUps: HELP_EXAMPLES.slice(0, 4),
      understood: "A request to change records (refused)",
    };
  if (!q) return { ...base, intent: "help", ...HANDLERS.help(buildCtx(db, intent, ctx, q)), cards: [], stats: [], evidence: [], links: [], offers: [], followUps: HELP_EXAMPLES.slice(0, 8), understood: UNDERSTOOD.help };
  const c = buildCtx(db, intent, ctx, q);
  const part = HANDLERS[intent.kind](c);
  const bits = [UNDERSTOOD[intent.kind]];
  if (intent.types.length) bits.push(intent.types.join(", "));
  if (intent.budgetMin) bits.push(`${intent.budgetMin} min`);
  if (intent.range) bits.push(intent.range.label);
  if (intent.people.length) bits.push(`with ${intent.people.map((p) => p.name).join(", ")}`);
  if (intent.mediaIds.length) bits.push(`${intent.mediaIds.length} title${intent.mediaIds.length === 1 ? "" : "s"} named`);
  if (intent.fuzzy?.length) bits.push(`read “${intent.fuzzy.map((f) => f.heard).join("”, “")}” as ${intent.fuzzy.map((f) => f.title).join(", ")}`);
  if (intent.followUp) bits.unshift("Follow-up");
  return {
    ...base,
    cards: [], stats: [], evidence: [], links: [], followUps: [], offers: [],
    ...part,
    resolved: { kind: intent.kind, mediaIds: intent.mediaIds.slice(0, 10), types: intent.types, range: intent.range, budgetMin: intent.budgetMin },
    followUp: intent.followUp,
    // Evidence always includes each card's grounded reasons, so every claim points at a record.
    understood: bits.join(" · "),
  };
}
