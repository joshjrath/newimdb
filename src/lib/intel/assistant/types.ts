import type { Evidence, TitleCard } from "../contracts";

/**
 * The Assistant's answer shape. Everything in `text`, `cards`, `stats` and `evidence` is RETRIEVED
 * from your own records; anything that is a judgement (a suggestion, a comparison) goes in
 * `interpretation`, so the two are never confused. Nothing here is generated free text.
 */
export type IntentKind =
  | "tonight"
  | "together"
  | "closest-to-finish"
  | "abandoned"
  | "finish-within"
  | "trip"
  | "favorites"
  | "top-characters"
  | "genres-enjoyed"
  | "franchises-revisit"
  | "before-release"
  | "subscription-value"
  | "taste-change"
  | "priorities"
  | "decide"
  | "never-rated"
  | "stats"
  | "title-lookup"
  | "similar"
  | "moments"
  | "memories"
  | "awards"
  | "hall-of-fame"
  | "wiki"
  | "saved-comparisons"
  | "help"
  // Sprint 05
  | "likely-enjoy"
  | "revisit"
  | "franchise-next"
  | "character-consistency"
  | "vs-audience"
  | "leisure-fit"
  | "upcoming-franchise"
  | "research-opportunities"
  | "period-memories"
  | "on-this-day"
  | "tournament-help"
  | "unfinished-aligned"
  | "unknown";

export type Kind = "movie" | "tv" | "anime" | "game" | "book" | "manga" | "comic";

export interface Intent {
  kind: IntentKind;
  /** Kinds mentioned ("anime", "games"…). Empty = any. */
  types: Kind[];
  /** A time budget in minutes ("2 hours", "90 min"). */
  budgetMin?: number;
  /** Inclusive local-day range ("last year", "in 2025", "this month"). */
  range?: { from: string; to: string; label: string };
  /** Library titles named in the question (resolved by exact/near title match). */
  mediaIds: number[];
  /** People named (from your "watched with" list). */
  people: { id: number; name: string }[];
  /** For stats: which measure ("films", "episodes", "time"…). */
  measure?: string;
  /** What the parser matched, for transparency. */
  matched: string;
  /** This question continued the previous one (a follow-up). */
  followUp?: boolean;
  /** Titles matched approximately (typo, alias, original title): shown so you can check. */
  fuzzy?: { id: number; heard: string; title: string }[];
}

/** What the previous question in the conversation was understood as (for follow-ups). */
export interface PreviousTurn {
  kind: IntentKind;
  mediaIds: number[];
  types: Kind[];
  range?: { from: string; to: string; label: string };
  budgetMin?: number;
}

export interface AskContext {
  from?: "home" | "title" | "queue" | "calendar" | "insights" | "together" | "palette" | "page";
  mediaId?: number;
  spaceId?: number;
  /** The previous turn, so "what about anime?" or "and last year?" continue it. */
  previous?: PreviousTurn;
}

export interface AnswerCard extends TitleCard {
  /** Grounded reasons (e.g. "You rated it 4.5"). */
  reasons: Evidence[];
}

export interface AnswerStat {
  label: string;
  value: string;
  /** How the number is known. */
  basis?: "count" | "recorded" | "estimated" | "rating";
}

/** An action the Assistant can OFFER. Offering does nothing; a preview and your confirmation do. */
export type ProposalAction = "queue.add" | "plan.create" | "list.add";
export interface ProposalOffer {
  action: ProposalAction;
  label: string;
  args: Record<string, unknown>;
}

export interface Answer {
  question: string;
  intent: IntentKind;
  state: "ok" | "insufficient" | "empty" | "unknown";
  /** The direct answer: facts from your records. */
  text: string;
  /** A judgement built on those facts (suggestions, comparisons). Shown as interpretation. */
  interpretation?: string;
  cards: AnswerCard[];
  stats: AnswerStat[];
  evidence: Evidence[];
  links: { label: string; href: string }[];
  followUps: string[];
  offers: ProposalOffer[];
  /** How the question was understood. */
  understood: string;
  /** "local" always answers; "llm-routed" = an external model only picked which question this is. */
  routing: "local" | "llm-routed";
  /** Something was left out to avoid spoilers. */
  spoilersHidden?: number;
  /** How this question was resolved, to send back as `previous` with the next question. */
  resolved?: PreviousTurn;
  /** Set when this was read as a follow-up to the previous question. */
  followUp?: boolean;
}
