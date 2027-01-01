import type { DB } from "../../db";
import { mediaHref } from "../../domain/links";
import type { MediaType } from "../../domain/types";
import { summarize, timeSplit } from "../../analytics/facts";
import { planRows } from "../../analytics/timeSplit";
import { timeZoneOf, type LedgerEntry } from "../../analytics/ledger";
import { todayIn, addDays } from "../../analytics/time";
import { progressFor } from "../../spoiler/shield";
import { isSpoilerFor, listCharacters } from "../../repo/eco/ratings";
import { getSettings } from "../../repo/eco/prefs";
import { recommend } from "../recs";
import { plan } from "../planner";
import { tasteProfile } from "../dna";
import { servicesInsight } from "../services";
import type { Evidence } from "../contracts";
import type { Answer, AnswerCard, AskContext, Intent, Kind, ProposalOffer } from "./types";
import { allTitles, card, durationFor, hours, lastActivity, remainingFor, stars, STARTED, titlesById, TYPE_WORD, unitLabel, type TitleRow } from "./library";

/**
 * One handler per kind of question. Each reads records (through the shared ledger, the library
 * and the Spoiler Shield), and returns facts in `text`/`cards`/`stats`/`evidence`, with any
 * judgement kept in `interpretation`. When there isn't enough data, the answer says so.
 */

export interface Ctx {
  db: DB;
  intent: Intent;
  ask: AskContext;
  question: string;
  today: string;
  entries: LedgerEntry[];
  titles: TitleRow[];
  /** Spoiler Shield on? */
  shield: boolean;
}

type Partial = Omit<Answer, "question" | "intent" | "understood" | "routing" | "stats" | "evidence" | "links" | "followUps" | "offers" | "cards"> &
  Pick<Partial_<Answer>, "stats" | "evidence" | "links" | "followUps" | "offers" | "cards" | "spoilersHidden">;
type Partial_<T> = { [K in keyof T]?: T[K] };

/** A duration for running text: "1 h 30 min", "about 40 min", or "length unknown". */
const short = (d: { minutes: number | null; basis: string }) => (d.minutes == null ? "length unknown" : `${d.basis === "verified" ? "" : "about "}${hours(d.minutes)}`);
const wordFor = (types: Kind[], plural = true) => (types.length === 1 ? TYPE_WORD[types[0]][plural ? 1 : 0] : plural ? "titles" : "title");
const ofTypes = (t: TitleRow, types: Kind[]) => !types.length || types.includes(t.type);
const insufficient = (text: string, followUps: string[] = []): Partial => ({ state: "insufficient", text, followUps });
const queueOffer = (t: TitleRow): ProposalOffer => ({ action: "queue.add", label: `Add ${t.title} to Up next`, args: { mediaId: t.id, lane: "up_next" } });
const planOffer = (t: TitleRow, on: string, time: string | null, minutes: number | null): ProposalOffer => ({
  action: "plan.create",
  label: `Plan ${t.title} for ${on}${time ? ` at ${time}` : ""}`,
  args: { mediaId: t.id, startsOn: on, startTime: time, durationMin: minutes },
});

function started(c: Ctx) {
  return c.titles.filter((t) => STARTED.has(t.status ?? ""));
}

// ---------------------------------------------------------------------------------------------

export function tonight(c: Ctx): Partial {
  const budget = c.intent.budgetMin;
  // The planner (if implemented) builds realistic plans; otherwise answer from your own records.
  const p = plan("tonight", { budgetMin: budget }, c.db);
  if (p.state === "ok" && p.steps.length) {
    return {
      state: "ok",
      text: `A plan for tonight${budget ? ` in about ${hours(budget)}` : ""}: ${p.steps.map((s) => `${s.card.title} (${s.what})`).join(", then ")}.`,
      cards: p.steps.map((s) => ({ ...s.card, line: `${s.what} · ${s.duration.label}`, reasons: s.why })),
      stats: [{ label: "Known time", value: hours(p.totals.knownMin), basis: "estimated" }, ...(p.totals.unknownSteps ? [{ label: "Steps with unknown length", value: String(p.totals.unknownSteps), basis: "count" as const }] : [])],
      interpretation: "Built from what you're in the middle of and your queue; lengths are labelled by how they're known.",
      // Offer to put the first step on tonight's calendar (a proposal: preview + confirm, undoable).
      offers: (() => {
        const first = p.steps.find((s) => s.card.mediaId);
        const t = first ? titlesById(c.db, [first.card.mediaId!]).get(first.card.mediaId!) : undefined;
        return first && t ? [planOffer(t, c.today, "20:00", first.duration.minutes ?? null)] : [];
      })(),
      followUps: ["What can I finish in 2 hours?", "What's closest to finishing?", "What should I watch together?"],
    };
  }
  const types = c.intent.types.length ? c.intent.types : (["movie", "tv", "anime", "game", "book", "manga", "comic"] as Kind[]);
  const last = lastActivity(c.entries);
  const queue = c.db.prepare(`SELECT media_id AS id, lane, position FROM queue_item WHERE space_id IS NULL`).all() as { id: number; lane: string; position: number }[];
  const laneRank = new Map(queue.map((q) => [q.id, (q.lane === "up_next" ? 0 : q.lane === "high" ? 1 : q.lane === "normal" ? 2 : 3) * 1000 + q.position]));
  const pool = c.titles.filter((t) => ofTypes(t, types) && (STARTED.has(t.status ?? "") || laneRank.has(t.id) || (t.type === "movie" && t.status === "plan")));
  if (!pool.length) return insufficient("Nothing is in progress or queued yet, so I have nothing of yours to suggest for tonight.", ["What have I watched but never rated?", "What are my favourite films?"]);
  const rem = remainingFor(c.db, pool.map((t) => t.id));
  const scored = pool
    .map((t) => {
      const r = rem.get(t.id);
      // One sitting: a film, or the next two episodes of a show.
      const sitting = t.type === "tv" || t.type === "anime" ? (r && r.unit === "episodes" ? { ...r, amount: Math.min(2, r.amount) } : null) : r;
      const d = durationFor(c.db, t, sitting);
      const reasons: Evidence[] = [];
      if (STARTED.has(t.status ?? "")) reasons.push({ text: last.get(t.id) ? `You're in the middle of it (last activity ${last.get(t.id)})` : "You're in the middle of it" });
      if (laneRank.has(t.id)) reasons.push({ text: (laneRank.get(t.id)! < 1000 ? "It's in Up next" : "It's in your queue") });
      if (t.type === "movie" && t.status === "plan") reasons.push({ text: "On your watchlist" });
      if (r && r.unit !== "percent" && r.amount === 0) return null;
      const fits = budget == null || (d.minutes != null && d.minutes <= budget);
      if (!fits) return null;
      const score = (laneRank.has(t.id) ? 2000 - laneRank.get(t.id)! : 0) + (STARTED.has(t.status ?? "") ? 1500 : 0) + (last.get(t.id) ? Number(last.get(t.id)!.replace(/-/g, "")) / 1e5 : 0);
      const what = t.type === "tv" || t.type === "anime" ? (sitting ? `${sitting.amount === 1 ? "1 episode" : `${sitting.amount} episodes`}${r?.next ? ` from ${r.next}` : ""}` : "Continue") : t.type === "movie" ? "The film" : r ? unitLabel(r) : "Pick up where you left off";
      return { t, d, reasons, score, what };
    })
    .filter((x): x is NonNullable<typeof x> => !!x)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);
  if (!scored.length) return insufficient(`Nothing in progress or queued fits ${budget ? `in ${hours(budget)}` : "tonight"} with a known length.`, ["What's closest to finishing?", "What should I watch tonight?"]);
  const top = scored[0];
  return {
    state: "ok",
    text: `${top.t.title}: ${top.what.charAt(0).toLowerCase()}${top.what.slice(1)}${top.d.minutes != null ? `, ${short(top.d)}` : ""}.${scored.length > 1 ? ` Also ready: ${scored.slice(1).map((s) => s.t.title).join(", ")}.` : ""}`,
    interpretation: "Ranked by your Up next lane, what you're in the middle of, and how recently you touched it.",
    cards: scored.map((s) => card(s.t, s.reasons, `${s.what} · ${s.d.label}`)),
    offers: [planOffer(top.t, c.today, "20:00", top.d.minutes)],
    followUps: ["What can I finish in 2 hours?", "What can I finish in 45 minutes?", "What should I watch together?"],
  };
}

export function together(c: Ctx): Partial {
  const db = c.db;
  let person: { id: number; name: string } | null = c.intent.people[0] ?? null;
  const spaces = db.prepare(`SELECT s.id, s.name FROM space s WHERE s.archived = 0`).all() as { id: number; name: string }[];
  let spaceId = c.ask.spaceId ?? null;
  if (!spaceId && person) spaceId = (db.prepare(`SELECT space_id AS id FROM space_member WHERE person_id = ? LIMIT 1`).get(person.id) as { id: number } | undefined)?.id ?? null;
  if (!spaceId && !person && spaces.length === 1) spaceId = spaces[0].id;
  if (!spaceId && !person) {
    const people = db.prepare(`SELECT p.name FROM person p ORDER BY (SELECT COUNT(*) FROM media_person mp WHERE mp.person_id = p.id) DESC LIMIT 4`).all() as { name: string }[];
    if (!people.length && !spaces.length) return insufficient("You haven't recorded anyone you watch with or any Together space, so I can't tell what you'd watch together.", ["What should I watch tonight?"]);
    return { state: "insufficient", text: "Who with? I'll only use what you've recorded together, never guess someone else's taste.", followUps: [...spaces.map((s) => `What should we watch next in ${s.name}?`), ...people.map((p) => `What should I watch with ${p.name}?`)].slice(0, 4) };
  }
  if (!person && spaceId) {
    const m = db.prepare(`SELECT p.id, p.name FROM space_member x JOIN person p ON p.id = x.person_id WHERE x.space_id = ? LIMIT 1`).get(spaceId) as { id: number; name: string } | undefined;
    person = m ?? null;
  }
  const spaceName = spaces.find((s) => s.id === spaceId)?.name;
  const items = spaceId ? (db.prepare(`SELECT media_id AS id, list, position FROM space_item WHERE space_id = ? ORDER BY CASE list WHEN 'active' THEN 0 WHEN 'watchlist' THEN 1 ELSE 2 END, position`).all(spaceId) as { id: number; list: string; position: number }[]) : [];
  const withPerson = person ? (db.prepare(`SELECT media_id AS id FROM media_person WHERE person_id = ?`).all(person.id) as { id: number }[]).map((r) => r.id) : [];
  const byId = new Map(c.titles.map((t) => [t.id, t]));
  const rem = remainingFor(db, [...items.map((i) => i.id), ...withPerson]);
  const cards: AnswerCard[] = [];
  const seen = new Set<number>();
  for (const i of items.filter((i) => i.list !== "done")) {
    const t = byId.get(i.id);
    if (!t || seen.has(t.id)) continue;
    seen.add(t.id);
    const r = rem.get(t.id);
    cards.push(card(t, [{ text: i.list === "active" ? `You're watching it together in ${spaceName}` : `On ${spaceName}'s shared watchlist` }], r ? `${unitLabel(r)}${r.next ? ` · next ${r.next}` : ""}` : undefined));
  }
  for (const id of withPerson) {
    const t = byId.get(id);
    if (!t || seen.has(id) || !STARTED.has(t.status ?? "")) continue;
    seen.add(id);
    const r = rem.get(id);
    cards.push(card(t, [{ text: `You marked ${person!.name} as watching it with you, and it's in progress` }], r ? unitLabel(r) : undefined));
  }
  const who = spaceName ?? person?.name ?? "them";
  if (!cards.length) return insufficient(`Nothing is in progress or on a shared list with ${who}. Add titles to a Together watchlist and I can pick from them.`, ["What should I watch tonight?"]);
  return {
    state: "ok",
    text: `With ${who}: ${cards[0].title}${cards.length > 1 ? `, or ${cards.slice(1, 3).map((x) => x.title).join(" / ")}` : ""}.`,
    interpretation: "Only shared lists and titles you've marked as watched together are used; I don't infer anyone else's preferences.",
    cards: cards.slice(0, 6),
    links: spaceId ? [{ label: `Open ${spaceName}`, href: `/together/${spaceId}` }] : [],
    followUps: ["What's closest to finishing?", "What should I watch tonight?"],
  };
}

export function closest(c: Ctx): Partial {
  const pool = started(c).filter((t) => ofTypes(t, c.intent.types));
  const rem = remainingFor(c.db, pool.map((t) => t.id));
  const rows = pool
    .map((t) => ({ t, r: rem.get(t.id) }))
    .filter((x): x is { t: TitleRow; r: NonNullable<ReturnType<typeof rem.get>> } => !!x.r && x.r.amount > 0 && x.r.total != null && x.r.total > 0 && (x.r.done ?? 0) > 0)
    .sort((a, b) => a.r.amount / a.r.total! - b.r.amount / b.r.total! || a.r.amount - b.r.amount)
    .slice(0, 6);
  const w = wordFor(c.intent.types);
  if (!rows.length) return insufficient(`No ${w} with some progress recorded and a known amount left.`, ["What have I abandoned the longest?"]);
  return {
    state: "ok",
    text: `Closest to finishing: ${rows[0].t.title}, ${unitLabel(rows[0].r)} (${Math.round(((rows[0].r.done ?? 0) / rows[0].r.total!) * 100)}% done).`,
    cards: rows.map(({ t, r }) => card(t, [{ text: `${r.done} of ${r.total} ${r.unit === "percent" ? "%" : r.unit} done` }], `${unitLabel(r)}${r.next ? ` · next ${r.next}` : ""} · ${durationFor(c.db, t, r).label}`)),
    offers: [queueOffer(rows[0].t)],
    followUps: ["What can I finish in 2 hours?", "What have I abandoned the longest?"],
  };
}

export function abandoned(c: Ctx): Partial {
  const last = lastActivity(c.entries);
  const pool = started(c).filter((t) => ofTypes(t, c.intent.types));
  const rows = pool
    .map((t) => ({ t, last: last.get(t.id) ?? null }))
    .sort((a, b) => (a.last ?? "0000").localeCompare(b.last ?? "0000"))
    .slice(0, 6);
  const w = wordFor(c.intent.types);
  if (!rows.length) return insufficient(`No ${w} are in progress, so nothing looks abandoned.`, ["What's closest to finishing?"]);
  const days = (d: string | null) => (d ? Math.round((Date.parse(c.today) - Date.parse(d)) / 86_400_000) : null);
  const f = rows[0];
  return {
    state: "ok",
    text: f.last ? `${f.t.title} has gone longest untouched: your last activity was ${f.last} (${days(f.last)} days ago).` : `${f.t.title} is in progress but has no dated activity at all.`,
    cards: rows.map(({ t, last }) => card(t, [{ text: last ? `Last activity ${last}` : "No dated activity recorded" }], last ? `${days(last)} days untouched` : "never dated")),
    interpretation: "Based on dated records only (sessions, episodes, chapters, finishes). A title with no dated record may simply have been logged without dates.",
    offers: [queueOffer(f.t)],
    followUps: ["What's closest to finishing?", "What should I do tonight?"],
  };
}

export function finishWithin(c: Ctx): Partial {
  const budget = c.intent.budgetMin;
  if (!budget) return { state: "insufficient", text: "How much time do you have? For example: “What can I finish in 2 hours?”", followUps: ["What can I finish in 2 hours?", "What can I finish in 45 minutes?"] };
  const pool = c.titles.filter((t) => ofTypes(t, c.intent.types) && (STARTED.has(t.status ?? "") || (t.type === "movie" && t.status === "plan")));
  const rem = remainingFor(c.db, pool.map((t) => t.id));
  const fits: { t: TitleRow; d: ReturnType<typeof durationFor> }[] = [];
  let unknown = 0;
  for (const t of pool) {
    const r = rem.get(t.id);
    if (t.type !== "movie" && (!r || r.amount === 0)) continue;
    const d = durationFor(c.db, t, r);
    if (d.minutes == null) unknown++;
    else if (d.minutes <= budget) fits.push({ t, d });
  }
  fits.sort((a, b) => (b.d.minutes ?? 0) - (a.d.minutes ?? 0));
  if (!fits.length) return { state: "empty", text: `Nothing you've started (or have on your film watchlist) can be finished in ${hours(budget)} as far as I can tell.${unknown ? ` ${unknown} title${unknown === 1 ? " has" : "s have"} no known length, so I left them out rather than guess.` : ""}`, followUps: ["What's closest to finishing?"] };
  return {
    state: "ok",
    text: `${fits.length} can be finished in ${hours(budget)}: ${fits.slice(0, 3).map((f) => `${f.t.title} (${short(f.d)})`).join("; ")}.`,
    cards: fits.slice(0, 8).map((f) => card(f.t, [{ text: `Time left: ${f.d.label}` }], f.d.basis === "assumed" ? "length assumed from a typical runtime" : f.d.basis === "user" ? "from your estimate" : "from the runtime")),
    stats: unknown ? [{ label: "Left out (length unknown)", value: String(unknown), basis: "count" }] : [],
    interpretation: "Episode and film lengths come from runtimes (or a typical length where none is stored). Games and books count only if you've recorded your own estimate.",
    offers: [planOffer(fits[0].t, c.today, null, fits[0].d.minutes)],
    followUps: ["What should I watch tonight?", "What's closest to finishing?"],
  };
}

export function trip(c: Ctx): Partial {
  const budget = c.intent.budgetMin;
  const pool = c.titles.filter((t) => ofTypes(t, c.intent.types) && (STARTED.has(t.status ?? "") || t.status === "plan"));
  if (!pool.length) return insufficient("Nothing is in progress or planned, so I can't put a trip list together from your library.");
  const rem = remainingFor(c.db, pool.map((t) => t.id));
  const chosen: { t: TitleRow; d: ReturnType<typeof durationFor> }[] = [];
  let total = 0;
  const ranked = pool
    .map((t) => ({ t, d: durationFor(c.db, t, rem.get(t.id)) }))
    .sort((a, b) => Number(STARTED.has(b.t.status ?? "")) - Number(STARTED.has(a.t.status ?? "")) || (b.t.rating ?? 0) - (a.t.rating ?? 0));
  for (const x of ranked) {
    if (budget && x.d.minutes != null && total + x.d.minutes > budget) continue;
    chosen.push(x);
    total += x.d.minutes ?? 0;
    if (chosen.length >= 8) break;
  }
  const mix = [...new Set(chosen.map((x) => x.t.type))].map((k) => TYPE_WORD[k][1]).join(", ");
  return {
    state: "ok",
    text: `For the trip: ${chosen.length} ${chosen.length === 1 ? "title" : "titles"} (${mix}), about ${hours(total)} of known length${budget ? ` within ${hours(budget)}` : ""}.`,
    cards: chosen.map((x) => card(x.t, [{ text: STARTED.has(x.t.status ?? "") ? "Already in progress" : "On your list" }], x.d.label)),
    interpretation: "A mix of things you're in the middle of and titles waiting on your lists. Check each is downloaded or owned before you go: access isn't guaranteed offline.",
    followUps: ["What can I finish in 2 hours?", "Which of my services have these?"],
  };
}

export function favorites(c: Ctx): Partial {
  const r = c.intent.range;
  const types = c.intent.types;
  let rows: { t: TitleRow; ev: Evidence[] }[];
  if (r) {
    const inRange = new Map<number, string>();
    for (const e of c.entries) if (e.day && e.day >= r.from && e.day <= r.to && (e.source === "film" || e.source === "rewatch" || e.source === "episode" || e.source === "unit" || e.source === "finish")) inRange.set(e.mediaId, e.day);
    rows = c.titles.filter((t) => inRange.has(t.id) && t.rating != null && ofTypes(t, types)).map((t) => ({ t, ev: [{ text: `You rated it ${stars(t.rating!)}` }, { text: `Activity in ${r.label} (${inRange.get(t.id)})` }] }));
  } else rows = c.titles.filter((t) => t.rating != null && ofTypes(t, types)).map((t) => ({ t, ev: [{ text: `You rated it ${stars(t.rating!)}` }] }));
  rows.sort((a, b) => b.t.rating! - a.t.rating! || a.t.title.localeCompare(b.t.title));
  const w = wordFor(types);
  if (!rows.length) return insufficient(`No rated ${w}${r ? ` with activity in ${r.label}` : ""} yet.`, ["What have I watched but never rated?"]);
  const top = rows.filter((x) => x.t.rating === rows[0].t.rating);
  return {
    state: "ok",
    text: `Your highest rated ${w}${r ? ` in ${r.label}` : ""}: ${top.slice(0, 5).map((x) => x.t.title).join(", ")} (${stars(rows[0].t.rating!)}).`,
    cards: rows.slice(0, 10).map((x) => card(x.t, x.ev, stars(x.t.rating!))),
    stats: [{ label: `Rated ${w}${r ? ` in ${r.label}` : ""}`, value: String(rows.length), basis: "count" }],
    followUps: [r ? `What were my favourite ${w} of all time?` : "What were my favourite films last year?", "What genres do I genuinely enjoy?"],
  };
}

export function topCharacters(c: Ctx): Partial {
  const chars = listCharacters({}, c.db).filter((x) => x.rating != null || x.favorite);
  if (!chars.length) return insufficient("You haven't rated or favourited any characters yet.", ["What are my favourite films?"]);
  const prog = progressFor(chars.flatMap((x) => x.appearances.map((a) => a.mediaId)), c.db);
  let hidden = 0;
  const safe = chars.filter((x) => {
    const spoil = x.appearances.length > 0 && x.appearances.every((a) => isSpoilerFor(x, a.mediaId, prog.get(a.mediaId), c.shield));
    if (spoil) hidden++;
    return !spoil;
  });
  const rows = safe.sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0) || Number(b.favorite) - Number(a.favorite)).slice(0, 10);
  if (!rows.length) return { state: "ok", text: "Your rated characters are all beyond where you've got to, so I've kept them hidden.", spoilersHidden: hidden, links: [{ label: "Characters", href: "/characters" }] };
  return {
    state: "ok",
    text: `Your top characters: ${rows.slice(0, 5).map((x) => x.name).join(", ")}.`,
    cards: rows.map((x) => ({
      key: `character:${x.id}`, type: (x.appearances[0]?.type ?? "movie") as MediaType, title: x.name, posterUrl: x.imageUrl, href: "/characters", origin: "library" as const,
      line: [x.rating != null ? stars(x.rating) : null, x.favorite ? "favourite" : null, x.appearances[0]?.title].filter(Boolean).join(" · "),
      reasons: [{ text: x.rating != null ? `You rated them ${stars(x.rating)}` : "You marked them a favourite" }],
    })),
    spoilersHidden: hidden || undefined,
    links: [{ label: "All characters", href: "/characters" }],
    followUps: ["What are my favourite films?"],
  };
}

export function genresEnjoyed(c: Ctx): Partial {
  const dna = tasteProfile(c.db);
  if (dna.state === "ok") {
    const g = dna.facets.filter((f) => f.dimension === "genre" && f.enjoyment != null && f.adjusted !== "hide" && f.adjusted !== "not_me").sort((a, b) => b.enjoyment! - a.enjoyment!);
    if (g.length)
      return {
        state: "ok",
        text: `Genres you enjoy most (relative to your own average): ${g.slice(0, 4).map((f) => f.value).join(", ")}.`,
        // DNA enjoyment is an index (−1…+1, ±1 = ±1.5★ vs your average, shrunk for small samples).
        stats: g.slice(0, 6).map((f) => {
          const stars = f.enjoyment! * 1.5;
          return {
            label: f.value,
            value: f.n > 0
              ? `${stars >= 0 ? "+" : "−"}${Math.abs(stars).toFixed(2)}★ vs your average (adjusted for sample size) · ${f.n} rated · ${f.confidence} confidence`
              : `set by your taste correction (${f.adjusted}) · no ratings behind it`,
            basis: "rating" as const,
          };
        }),
        interpretation: "Enjoyment here means how you rate a genre against your own average — not how often you watch it.",
        evidence: g.slice(0, 3).flatMap((f) => f.evidence.slice(0, 1)),
        links: [{ label: "Entertainment DNA", href: "/dna" }],
        followUps: ["How has my taste changed?", "What are my favourite films?"],
      };
  }
  // Local: average rating per genre against your overall average, minimum 3 rated titles.
  const rated = c.titles.filter((t) => t.rating != null && ofTypes(t, c.intent.types));
  if (rated.length < 6) return insufficient(`Only ${rated.length} rated title${rated.length === 1 ? "" : "s"}${c.intent.types.length ? ` of that kind` : ""}: not enough to tell which genres you genuinely enjoy.`, ["What have I watched but never rated?"]);
  const avg = rated.reduce((a, t) => a + t.rating!, 0) / rated.length;
  const by = new Map<string, { n: number; sum: number; titles: string[]; seen: number; done: number }>();
  for (const t of c.titles.filter((t) => ofTypes(t, c.intent.types) && t.status !== "plan"))
    for (const g of t.genres) {
      const k = g.trim();
      const b = by.get(k) ?? { n: 0, sum: 0, titles: [], seen: 0, done: 0 };
      b.seen++;
      if (t.status === "completed") b.done++;
      if (t.rating != null) {
        b.n++;
        b.sum += t.rating;
        if (b.titles.length < 3) b.titles.push(t.title);
      }
      by.set(k, b);
    }
  const rows = [...by].filter(([, b]) => b.n >= 3).map(([g, b]) => ({ g, b, lift: b.sum / b.n - avg })).sort((a, b) => b.lift - a.lift);
  if (!rows.length) return insufficient("No genre has at least 3 rated titles yet, so any answer would be a guess.");
  const conf = (n: number) => (n >= 12 ? "high" : n >= 6 ? "medium" : "low");
  const liked = rows.filter((r) => r.lift > 0.1);
  const mostWatched = [...by].sort((a, b) => b[1].seen - a[1].seen)[0];
  return {
    state: "ok",
    text: liked.length ? `You rate ${liked.slice(0, 3).map((r) => r.g).join(", ")} above your average (${avg.toFixed(2)}★).` : `No genre stands out above your average of ${avg.toFixed(2)}★.`,
    interpretation: mostWatched && liked[0] && mostWatched[0] !== liked[0].g ? `You watch ${mostWatched[0]} most often, but that's frequency, not enjoyment: ${liked[0].g} rates higher.` : "Enjoyment here means ratings against your own average, not how often you watch something.",
    stats: rows.slice(0, 8).map((r) => ({ label: r.g, value: `${r.lift >= 0 ? "+" : ""}${r.lift.toFixed(2)}★ vs your average · ${r.b.n} rated · ${Math.round((r.b.done / Math.max(1, r.b.seen)) * 100)}% completed · ${conf(r.b.n)} confidence`, basis: "rating" })),
    evidence: rows.slice(0, 3).map((r) => ({ text: `${r.g}: ${r.b.titles.join(", ")}` })),
    followUps: ["How has my taste changed?", "What are my favourite films?"],
  };
}

export function franchisesRevisit(c: Ctx): Partial {
  const rows = c.db
    .prepare(
      `SELECT f.id, f.name, f.poster_url AS poster, COUNT(fm.media_id) AS members, AVG(r.rating) AS avg, SUM(r.rating IS NOT NULL) AS rated,
              SUM(COALESCE(r.status,'') NOT IN ('completed','dropped')) AS open
         FROM franchise f JOIN franchise_member fm ON fm.franchise_id = f.id LEFT JOIN review r ON r.media_id = fm.media_id GROUP BY f.id`,
    )
    .all() as { id: number; name: string; poster: string | null; members: number; avg: number | null; rated: number; open: number }[];
  if (!rows.length) return insufficient("You haven't grouped any franchises yet.", ["What are my favourite films?"]);
  const last = lastActivity(c.entries);
  const members = c.db.prepare(`SELECT franchise_id AS f, media_id AS m FROM franchise_member`).all() as { f: number; m: number }[];
  const lastOf = (fid: number) => members.filter((x) => x.f === fid).map((x) => last.get(x.m) ?? "").sort().pop() || null;
  const scored = rows
    .filter((r) => r.rated >= 1)
    .map((r) => ({ ...r, last: lastOf(r.id) }))
    .map((r) => ({ ...r, score: (r.avg ?? 0) + (r.open > 0 ? 0.5 : 0) + (r.last ? Math.min(2, (Date.parse(c.today) - Date.parse(r.last)) / (365 * 86_400_000)) : 1) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);
  if (!scored.length) return insufficient("None of your franchises has a rated title yet.");
  return {
    state: "ok",
    text: `Worth revisiting: ${scored[0].name} (you average ${scored[0].avg!.toFixed(1)}★ there${scored[0].open ? `, ${scored[0].open} not finished` : ""}${scored[0].last ? `, last activity ${scored[0].last}` : ""}).`,
    cards: scored.map((f) => ({ key: `franchise:${f.id}`, type: "movie" as MediaType, title: f.name, posterUrl: f.poster, href: `/franchises/${f.id}`, origin: "library" as const, line: `${f.avg!.toFixed(1)}★ avg · ${f.members} titles${f.open ? ` · ${f.open} open` : ""}`, reasons: [{ text: `${f.rated} rated, averaging ${f.avg!.toFixed(1)}★` }, { text: f.last ? `Last activity ${f.last}` : "No dated activity" }] })),
    interpretation: "High average ratings, unfinished entries and time since you were last there all count towards it.",
    followUps: ["What should I watch before an upcoming release?"],
  };
}

export function beforeRelease(c: Ctx): Partial {
  const db = c.db;
  const upcoming = db
    .prepare(
      `SELECT e.media_id AS mediaId, e.date, e.precision, e.kind FROM release_event e WHERE e.status IN ('scheduled','delayed','tba') AND (e.date IS NULL OR e.date >= ?)
        UNION SELECT a.media_id, a.release_date, 'day', 'release' FROM anticipation a WHERE a.release_date >= ? AND a.skipped_at IS NULL ORDER BY 2`,
    )
    .all(c.today, c.today) as { mediaId: number; date: string | null; precision: string; kind: string }[];
  const targetId = c.intent.mediaIds[0] ?? upcoming.find((u) => (db.prepare(`SELECT 1 FROM franchise_member WHERE media_id = ?`).get(u.mediaId) as unknown))?.mediaId ?? upcoming[0]?.mediaId;
  if (!targetId) return insufficient("I don't have an upcoming release in your records. Add a release date to a title (or name the film) and ask again.", ["Which franchises should I revisit?"]);
  const target = titlesById(db, [targetId]).get(targetId)!;
  const rel = upcoming.find((u) => u.mediaId === targetId);
  const fam = db
    .prepare(`SELECT fm2.media_id AS id, fm2.order_position AS pos FROM franchise_member fm JOIN franchise_member fm2 ON fm2.franchise_id = fm.franchise_id WHERE fm.media_id = ? AND fm2.media_id <> ?`)
    .all(targetId, targetId) as { id: number; pos: number | null }[];
  const targetPos = (db.prepare(`SELECT order_position AS pos FROM franchise_member WHERE media_id = ? LIMIT 1`).get(targetId) as { pos: number | null } | undefined)?.pos ?? null;
  const rel2 = db.prepare(`SELECT to_media_id AS id FROM media_relation WHERE from_media_id = ? AND hidden = 0 AND relation IN ('prequel','sequel','source','adaptation','spin_off','side_story','shared_universe') UNION SELECT from_media_id FROM media_relation WHERE to_media_id = ? AND hidden = 0`).all(targetId, targetId) as { id: number }[];
  const ids = [...new Set([...fam.map((f) => f.id), ...rel2.map((r) => r.id)])];
  const byId = titlesById(db, ids);
  const before = ids
    .map((id) => byId.get(id))
    .filter((t): t is TitleRow => !!t)
    .filter((t) => {
      const p = fam.find((f) => f.id === t.id)?.pos;
      if (targetPos != null && p != null) return p < targetPos;
      return target.year == null || t.year == null || t.year <= target.year;
    })
    .filter((t) => t.status !== "completed" && t.status !== "dropped")
    .sort((a, b) => (fam.find((f) => f.id === a.id)?.pos ?? a.year ?? 0) - (fam.find((f) => f.id === b.id)?.pos ?? b.year ?? 0));
  const when = rel?.date ? `${rel.date}${rel.precision !== "day" ? ` (${rel.precision} precision)` : ""}` : "date not set";
  if (!ids.length) return { state: "insufficient", text: `${target.title} (${when}) isn't linked to a franchise or related titles in your library, so I can't tell what comes before it.`, links: [{ label: target.title, href: mediaHref(target as { id: number; type: MediaType; title: string }) }] };
  if (!before.length) return { state: "ok", text: `You're ready for ${target.title} (${when}): everything linked before it is finished.`, cards: [card(target, [{ text: `Release: ${when}` }])] };
  const rem = remainingFor(db, before.map((t) => t.id));
  const total = before.reduce((a, t) => a + (durationFor(db, t, rem.get(t.id)).minutes ?? 0), 0);
  return {
    state: "ok",
    text: `Before ${target.title} (${when}): ${before.map((t) => t.title).join(", ")}, about ${hours(total)} of known length.`,
    cards: before.map((t) => card(t, [{ text: t.status === "watching" ? "In progress" : "Not finished yet" }], durationFor(db, t, rem.get(t.id)).label)),
    interpretation: "Ordered by your franchise order where set, otherwise by year. Adaptations in other formats are listed as related, not required.",
    offers: before.slice(0, 1).map(queueOffer),
    followUps: ["What can I finish in 2 hours?"],
  };
}

export function subscriptionValue(c: Ctx): Partial {
  // One definition of spend and usage: the Services module (recorded sessions only, titles linked
  // to exactly one service, inside the access dates; currencies combined only with your rates).
  const ins = servicesInsight(c.db);
  const active = ins.details.filter((d) => d.status !== "cancelled");
  if (!active.length) return insufficient("You haven't recorded any services or subscriptions.", ["What should I watch tonight?"]);
  const money = (cents: number, cur: string) => `${(cents / 100).toFixed(2)} ${cur}`;
  return {
    state: "ok",
    text: `You record ${active.length} active service${active.length === 1 ? "" : "s"}, about ${ins.monthly.map((m) => `${money(m.cents, m.currency)}/month`).join(" + ") || "no costs recorded"}${ins.monthly.length > 1 ? " (currencies kept separate)" : ""}.`,
    stats: active.map((d) => ({
      label: d.name,
      value: [
        d.monthlyCents != null && d.currency ? `${money(d.monthlyCents, d.currency)}/month` : "cost not recorded",
        `${d.queuedTitles.length} queued`,
        d.recordedMin ? `${hours(d.recordedMin)} recorded (last ${ins.windowDays} days)` : "no recorded sessions",
        d.costPerHourCents != null && d.currency ? `${money(d.costPerHourCents, d.currency)} per recorded hour` : null,
      ].filter(Boolean).join(" · "),
      basis: "recorded" as const,
    })),
    interpretation:
      (ins.combined ? `With your exchange rates that's about ${money(ins.combined.monthlyCents, ins.combined.currency)}/month combined. ` : ins.missingRates.length ? `No combined total: set exchange rates for ${ins.missingRates.join(", ")} in Services. ` : "") +
      "Missing records don't mean a service is unused: only time you logged in sessions is counted, and cost per hour appears only where that relationship exists. Nothing is ever cancelled or renewed for you.",
    evidence: ins.suggestions.slice(0, 3),
    links: [{ label: "Services", href: "/services" }],
    followUps: ["What's queued that I can watch on my services?", "What should I watch tonight?"],
  };
}

export function tasteChange(c: Ctx): Partial {
  // Sprint 05: "since 2024" compares periods with the Time Machine's rules (recorded vs current ratings labelled).
  const since = s5.sinceYear(c.question, c.today);
  if (since != null) return s5.tasteSince(c, since);
  // Ratings by the date you watched/finished (first watch dates), last 12 months vs everything before.
  const cutoff = addDays(c.today, -365);
  const dated = new Map<number, string>();
  for (const e of c.entries) if (e.day && (e.source === "film" || e.source === "finish" || e.source === "episode" || e.source === "unit") && (dated.get(e.mediaId) ?? "") < e.day) dated.set(e.mediaId, e.day);
  const recent = c.titles.filter((t) => t.rating != null && (dated.get(t.id) ?? "") >= cutoff);
  const older = c.titles.filter((t) => t.rating != null && dated.has(t.id) && dated.get(t.id)! < cutoff);
  if (recent.length < 5 || older.length < 5) return insufficient(`To compare, I need at least 5 dated, rated titles in the last year and 5 before it (you have ${recent.length} and ${older.length}).`, ["What genres do I genuinely enjoy?"]);
  const share = (list: TitleRow[]) => {
    const m = new Map<string, number>();
    for (const t of list) for (const g of t.genres) m.set(g, (m.get(g) ?? 0) + 1);
    return m;
  };
  const a = share(recent), b = share(older);
  const shifts = [...new Set([...a.keys(), ...b.keys()])]
    .map((g) => ({ g, now: (a.get(g) ?? 0) / recent.length, then: (b.get(g) ?? 0) / older.length, n: (a.get(g) ?? 0) + (b.get(g) ?? 0) }))
    .filter((x) => x.n >= 3)
    .map((x) => ({ ...x, d: x.now - x.then }))
    .sort((x, y) => Math.abs(y.d) - Math.abs(x.d))
    .slice(0, 5);
  const avg = (l: TitleRow[]) => l.reduce((s, t) => s + t.rating!, 0) / l.length;
  const kinds = (l: TitleRow[]) => [...new Set(l.map((t) => t.type))];
  return {
    state: "ok",
    text: `Last 12 months: ${recent.length} rated titles averaging ${avg(recent).toFixed(2)}★, against ${older.length} before averaging ${avg(older).toFixed(2)}★.`,
    stats: shifts.map((s) => ({ label: s.g, value: `${Math.round(s.then * 100)}% → ${Math.round(s.now * 100)}% of rated titles`, basis: "count" as const })),
    interpretation: shifts.length ? `Biggest shift: ${shifts[0].g} went from ${Math.round(shifts[0].then * 100)}% to ${Math.round(shifts[0].now * 100)}% of what you rate${kinds(recent).length > kinds(older).length ? "; you're also rating more kinds of media" : ""}. Small samples move a lot, so treat this as a hint.` : "No genre has shifted clearly.",
    links: [{ label: "Entertainment DNA", href: "/dna" }],
    followUps: ["What genres do I genuinely enjoy?"],
  };
}

export function priorities(c: Ctx): Partial {
  const db = c.db;
  const r = c.intent.range ?? { from: `${c.today.slice(0, 7)}-01`, to: addDays(`${c.today.slice(0, 7)}-28`, 4).slice(0, 7) === c.today.slice(0, 7) ? addDays(`${c.today.slice(0, 7)}-28`, 3) : `${c.today.slice(0, 7)}-31`, label: "this month" };
  const upNext = db.prepare(`SELECT media_id AS id, lane FROM queue_item WHERE space_id IS NULL AND lane IN ('up_next','high') ORDER BY CASE lane WHEN 'up_next' THEN 0 ELSE 1 END, position LIMIT 6`).all() as { id: number; lane: string }[];
  const plans = db.prepare(`SELECT title, starts_on AS on_, start_time AS t FROM plan_event WHERE starts_on BETWEEN ? AND ? AND done_at IS NULL ORDER BY starts_on, start_time`).all(c.today, r.to) as { title: string; on_: string; t: string | null }[];
  const rel = db.prepare(`SELECT m.title, e.date, e.kind FROM release_event e JOIN media m ON m.id = e.media_id WHERE e.date BETWEEN ? AND ? AND e.status <> 'cancelled' ORDER BY e.date`).all(c.today, r.to) as { title: string; date: string; kind: string }[];
  const goals = db.prepare(`SELECT metric, target FROM goal WHERE period_key IN (?, ?)`).all(c.today.slice(0, 4), c.today.slice(0, 7)) as { metric: string; target: number }[];
  const byId = titlesById(db, upNext.map((u) => u.id));
  const cards = upNext.map((u) => byId.get(u.id)).filter((t): t is TitleRow => !!t).map((t) => card(t, [{ text: upNext.find((u) => u.id === t.id)!.lane === "up_next" ? "In Up next" : "High priority in your queue" }]));
  if (!cards.length && !plans.length && !rel.length && !goals.length) return insufficient("Your queue's top lanes, plans and release dates for the month are empty, so there's nothing to prioritise from.", ["What's closest to finishing?", "What have I abandoned the longest?"]);
  const evidence: Evidence[] = [...plans.map((p) => ({ text: `Planned: ${p.title} on ${p.on_}${p.t ? ` at ${p.t}` : ""}`, href: "/calendar" })), ...rel.map((x) => ({ text: `Out ${x.date}: ${x.title} (${x.kind})`, href: "/calendar" }))];
  return {
    state: "ok",
    text: `For ${r.label}: ${cards.length ? `${cards.length} in Up next/high priority` : "nothing in Up next"}, ${plans.length} plan${plans.length === 1 ? "" : "s"}, ${rel.length} release${rel.length === 1 ? "" : "s"}${goals.length ? `, ${goals.length} goal${goals.length === 1 ? "" : "s"}` : ""}.`,
    cards,
    evidence,
    links: [{ label: "Queue", href: "/queue" }, { label: "Calendar", href: "/calendar" }],
    followUps: ["What's closest to finishing?", "What should I watch before an upcoming release?"],
  };
}

export function decide(c: Ctx): Partial {
  const ids = c.intent.mediaIds.slice(0, 6);
  if (ids.length < 2) return { state: "insufficient", text: "Name at least two titles from your library, e.g. “Decide between Title A, Title B or Title C”.", followUps: [] };
  const byId = titlesById(c.db, ids);
  const list = ids.map((i) => byId.get(i)).filter((t): t is TitleRow => !!t);
  const rem = remainingFor(c.db, ids);
  const rated = c.titles.filter((t) => t.rating != null);
  const avg = rated.length ? rated.reduce((a, t) => a + t.rating!, 0) / rated.length : null;
  const genreAvg = (g: string) => {
    const r = rated.filter((t) => t.genres.includes(g));
    return r.length >= 3 ? r.reduce((a, t) => a + t.rating!, 0) / r.length : null;
  };
  const queue = new Map((c.db.prepare(`SELECT media_id AS id, lane FROM queue_item WHERE space_id IS NULL`).all() as { id: number; lane: string }[]).map((q) => [q.id, q.lane]));
  const last = lastActivity(c.entries);
  // Recommendations (if implemented) can add a score; otherwise, transparent local signals.
  const recs = recommend("for-you", { among: ids }, c.db);
  // The recommender's score is unbounded and already includes genre taste, so it's rescaled to
  // 0–1 across these candidates and used as a tie-breaker, not added raw (that double-counted taste).
  const rsVals = recs.items.map((r) => r.score);
  const lo = Math.min(...rsVals), hi = Math.max(...rsVals);
  const recScore = new Map(recs.items.map((r) => [r.mediaId, { ...r, score: hi > lo ? (r.score - lo) / (hi - lo) : 0 }]));
  const scored = list.map((t) => {
    const reasons: Evidence[] = [];
    let s = 0;
    const r = rem.get(t.id);
    const d = durationFor(c.db, t, r);
    if (STARTED.has(t.status ?? "")) (s += 2), reasons.push({ text: `Already in progress${last.get(t.id) ? ` (last ${last.get(t.id)})` : ""}` });
    if (t.status === "completed") (s -= 3), reasons.push({ text: "You've already finished it" });
    const lane = queue.get(t.id);
    if (lane) (s += lane === "up_next" ? 2 : lane === "high" ? 1.5 : 0.5), reasons.push({ text: `In your queue (${lane.replace("_", " ")})` });
    const lifts = t.genres.map((g) => ({ g, v: genreAvg(g) })).filter((x) => x.v != null && avg != null);
    if (lifts.length && avg != null) {
      const best = lifts.sort((a, b) => b.v! - a.v!)[0];
      const lift = best.v! - avg;
      s += lift * 2;
      if (Math.abs(lift) >= 0.1) reasons.push({ text: `You rate ${best.g} ${lift > 0 ? "above" : "below"} your average (${best.v!.toFixed(2)}★ vs ${avg.toFixed(2)}★)` });
    }
    const rs = recScore.get(t.id);
    if (rs) (s += rs.score), reasons.push(...rs.reasons.slice(0, 1));
    if (d.minutes != null) reasons.push({ text: `Time left: ${d.label}` });
    return { t, s, reasons, d };
  });
  scored.sort((a, b) => b.s - a.s);
  const w = scored[0];
  const close = scored.length > 1 && Math.abs(scored[0].s - scored[1].s) < 0.5;
  return {
    state: "ok",
    text: scored.map((x) => `${x.t.title}: ${x.t.status ?? "not started"}${x.d.minutes != null ? `, ${x.d.label}` : ""}`).join(" · "),
    interpretation: close ? `It's close between ${scored[0].t.title} and ${scored[1].t.title}; ${w.t.title} edges it on: ${w.reasons[0]?.text.toLowerCase() ?? "your records"}.` : `I'd pick ${w.t.title}: ${w.reasons.slice(0, 2).map((r) => r.text.toLowerCase()).join("; ")}.`,
    cards: scored.map((x) => card(x.t, x.reasons)),
    offers: [queueOffer(w.t)],
    followUps: ["What can I finish in 2 hours?"],
  };
}

export function neverRated(c: Ctx): Partial {
  const w = wordFor(c.intent.types);
  const rows = c.titles.filter((t) => ofTypes(t, c.intent.types) && t.rating == null && (t.status === "completed" || t.status === "dropped" || (t.type === "movie" && t.watchedOn)));
  if (!rows.length) return { state: "ok", text: `Every finished ${wordFor(c.intent.types, false)} has a rating. Nice.`, followUps: ["What are my favourite films?"] };
  const last = lastActivity(c.entries);
  rows.sort((a, b) => (last.get(b.id) ?? "").localeCompare(last.get(a.id) ?? ""));
  return {
    state: "ok",
    text: `${rows.length} finished ${rows.length === 1 ? wordFor(c.intent.types, false) : w} ${rows.length === 1 ? "has" : "have"} no rating. Most recent: ${rows.slice(0, 3).map((t) => t.title).join(", ")}.`,
    cards: rows.slice(0, 12).map((t) => card(t, [{ text: t.status === "dropped" ? "Dropped, unrated" : "Finished, unrated" }], last.get(t.id) ? `last activity ${last.get(t.id)}` : undefined)),
    stats: [{ label: "Unrated finished titles", value: String(rows.length), basis: "count" }],
    interpretation: "I can't rate anything for you; open a title to add your rating.",
    followUps: ["What are my favourite films?"],
  };
}

export function stats(c: Ctx): Partial {
  const r = c.intent.range ?? null;
  const entries = c.intent.types.length ? c.entries.filter((e) => c.intent.types.includes(e.type as Kind)) : c.entries;
  const f = summarize(entries, r);
  const label = r ? r.label : "all time";
  const s: Answer["stats"] = [];
  if (f.films) s.push({ label: "Films (first watches)", value: String(f.films), basis: "count" });
  if (f.rewatches) s.push({ label: "Rewatches", value: String(f.rewatches), basis: "count" });
  if (f.cinema) s.push({ label: "In a cinema", value: String(f.cinema), basis: "count" });
  if (f.episodes.tv + f.episodes.anime) s.push({ label: "Episodes", value: String(f.episodes.tv + f.episodes.anime), basis: "count" });
  if (f.chapters) s.push({ label: "Chapters", value: String(f.chapters), basis: "count" });
  if (f.issues) s.push({ label: "Issues", value: String(f.issues), basis: "count" });
  if (f.gamesFinished) s.push({ label: "Games finished", value: String(f.gamesFinished), basis: "count" });
  if (f.booksFinished) s.push({ label: "Books finished", value: String(f.booksFinished), basis: "count" });
  if (f.time.estimatedMin) s.push({ label: "Screen time (estimated from runtimes)", value: hours(f.time.estimatedMin), basis: "estimated" });
  if (f.time.recordedMin) s.push({ label: "Time logged in sessions", value: hours(f.time.recordedMin), basis: "recorded" });
  // Planned (future calendar time) and unknown-length records, from the same time split as every page.
  const split = timeSplit(entries, r, { today: todayIn(timeZoneOf(c.db)), rows: planRows(c.db) });
  if (split.unknown) s.push({ label: "Records with no known length (not timed)", value: String(split.unknown), basis: "count" });
  if (split.plannedMin && (!r || r.to >= todayIn(timeZoneOf(c.db)))) s.push({ label: "Planned on your calendar (still to come)", value: hours(split.plannedMin), basis: "estimated" });
  if (f.activeDays) s.push({ label: "Active days", value: String(f.activeDays), basis: "count" });
  if (!s.length) return { state: "empty", text: `Nothing dated is recorded for ${label}.`, stats: r && f.undated ? [{ label: "Records without a date (not placed in any period)", value: String(f.undated), basis: "count" }] : [], followUps: ["How much did I watch this year?"] };
  const m = c.intent.measure;
  const direct =
    m === "time" ? `${label[0].toUpperCase()}${label.slice(1)}: about ${hours(f.time.estimatedMin)} of screen time (estimated from runtimes)${f.time.recordedMin ? ` and ${hours(f.time.recordedMin)} logged in sessions` : ""}.`
      : m === "episodes" ? `${f.episodes.tv + f.episodes.anime} episodes in ${label}.`
        : m === "chapters" ? `${f.chapters} chapters in ${label}.`
          : m === "issues" ? `${f.issues} issues in ${label}.`
            : m === "rewatches" ? `${f.rewatches} rewatches in ${label}.`
              : m === "cinema" ? `${f.cinema} cinema visits in ${label}.`
                : c.intent.types.length === 1 && c.intent.types[0] === "movie" ? `${f.films} films (plus ${f.filmRewatches} rewatches) in ${label}.`
                  : `${f.titles} titles with activity in ${label}.`;
  if (r && f.undated) s.push({ label: "Records without a date (counted only in all time)", value: String(f.undated), basis: "count" });
  return { state: "ok", text: direct, stats: s, links: [{ label: "Insights", href: "/stats" }], followUps: ["What were my favourite films last year?", "How has my taste changed?"] };
}

export function titleLookup(c: Ctx): Partial {
  const id = c.intent.mediaIds[0];
  if (!id) return { state: "insufficient", text: "Which title? Name it (as it appears in your library) or ask from its page.", followUps: [] };
  const t = titlesById(c.db, [id]).get(id)!;
  const r = remainingFor(c.db, [id]).get(id);
  const mine = c.entries.filter((e) => e.mediaId === id && e.day).sort((a, b) => a.day!.localeCompare(b.day!));
  const first = mine[0]?.day, last = mine[mine.length - 1]?.day;
  const rewatches = c.entries.filter((e) => e.mediaId === id && e.source === "rewatch").length;
  const stats: Answer["stats"] = [];
  stats.push({ label: "Status", value: t.status ?? "not set", basis: "count" });
  stats.push({ label: "Your rating", value: t.rating != null ? stars(t.rating) : "not rated", basis: "rating" });
  if (first) stats.push({ label: "First dated activity", value: first, basis: "count" });
  if (last && last !== first) stats.push({ label: "Last activity", value: last, basis: "count" });
  if (rewatches) stats.push({ label: "Rewatches", value: String(rewatches), basis: "count" });
  if (r) stats.push({ label: "Progress", value: `${r.done} of ${r.total}${r.unit === "percent" ? "%" : ` ${r.unit}`}${r.next ? ` · next ${r.next}` : ""}`, basis: "count" });
  const sessions = c.entries.filter((e) => e.mediaId === id && e.source === "session").reduce((a, e) => a + e.recordedMin, 0);
  if (sessions) stats.push({ label: "Time logged", value: hours(sessions), basis: "recorded" });
  return {
    state: "ok",
    text: `${t.title}${t.year ? ` (${t.year})` : ""}: ${t.rating != null ? `you rated it ${stars(t.rating)}` : "not rated"}, ${t.status ?? "no status"}${last ? `, last activity ${last}` : ""}.`,
    cards: [card(t, [], r ? unitLabel(r) : undefined)],
    stats,
    offers: t.status !== "completed" ? [queueOffer(t)] : [],
    followUps: [`What's similar to ${t.title} in my library?`, "What should I watch tonight?"],
  };
}

export function similar(c: Ctx): Partial {
  const id = c.intent.mediaIds[0] ?? c.ask.mediaId;
  if (!id) return { state: "insufficient", text: "Similar to what? Name a title from your library, or ask from its page.", followUps: [] };
  const t = titlesById(c.db, [id]).get(id);
  if (!t) return { state: "insufficient", text: "I couldn't find that title.", followUps: [] };
  const g = new Set(t.genres);
  if (!g.size) return insufficient(`${t.title} has no genres recorded, so I can't find similar titles in your library.`);
  const rows = c.titles
    .filter((x) => x.id !== t.id && x.status !== "completed" && x.status !== "dropped")
    .map((x) => ({ x, shared: x.genres.filter((y) => g.has(y)) }))
    .filter((r) => r.shared.length >= Math.min(2, g.size))
    .sort((a, b) => b.shared.length - a.shared.length || Number(STARTED.has(b.x.status ?? "")) - Number(STARTED.has(a.x.status ?? "")))
    .slice(0, 8);
  if (!rows.length) return { state: "empty", text: `Nothing unfinished in your library shares ${t.title}'s genres.`, links: [{ label: "Discover", href: "/recommended" }] };
  return {
    state: "ok",
    text: `In your library, closest to ${t.title}: ${rows.slice(0, 3).map((r) => r.x.title).join(", ")}.`,
    cards: rows.map((r) => card(r.x, [{ text: `Shares ${r.shared.join(", ")}` }])),
    interpretation: "Matched on shared genres only, among titles you haven't finished. For outside suggestions, see Discover.",
    links: [{ label: "Discover", href: "/recommended" }],
    followUps: ["What genres do I genuinely enjoy?"],
  };
}

export const HELP_EXAMPLES = [
  "What should I watch tonight?",
  "What should I watch with my partner?",
  "Which anime am I closest to finishing?",
  "Which games have I abandoned the longest?",
  "What can I finish in 2 hours?",
  "Build me something for a trip",
  "What were my favourite movies last year?",
  "Who are my top characters?",
  "What genres do I genuinely enjoy?",
  "Which franchises should I revisit?",
  "What should I watch before the upcoming release?",
  "Are my subscriptions worth it?",
  "How has my taste changed?",
  "What are my priorities this month?",
  "Decide between <title>, <title> or <title>",
  "What have I watched but never rated?",
  "How many films did I watch this year?",
  "What are my top moments?",
  "Show my memories",
  "Who won my awards last year?",
  "What's in my Hall of Fame?",
  "Compare <title> and <title>",
  "What anime would I most likely enjoy next?",
  "How has my taste changed since 2024?",
  "Which games should I revisit?",
  "Which franchise should I explore next?",
  "Which characters do I consistently rate highly?",
  "Which titles have I enjoyed more than the audience?",
  "Recommend something I can finish in my free time from Ash HQ",
  "Which franchises have upcoming releases?",
  "What memories did I create this year?",
  "What was I watching this time last year?",
  "Help me build a spoiler-safe tournament",
  "Which unfinished games align with my current interests?",
];

export function help(): Partial {
  return { state: "ok", text: "I answer from your own records: what you're watching, reading and playing, your ratings, queue, plans, services and history. I can suggest changes, but nothing is saved unless you confirm the exact preview.", followUps: HELP_EXAMPLES.slice(0, 8) };
}
export function unknown(c: Ctx): Partial {
  return {
    state: "unknown",
    text: "I can't answer that from your records. I only answer questions about your own library, so I won't guess or make anything up.",
    followUps: c.ask.mediaId ? ["Where am I in this?", "What's similar to this in my library?", "What should I watch tonight?"] : HELP_EXAMPLES.slice(0, 6),
  };
}

export const HANDLERS: Record<Intent["kind"], (c: Ctx) => Partial> = {
  tonight, together, "closest-to-finish": closest, abandoned, "finish-within": finishWithin, trip, favorites, "top-characters": topCharacters, "genres-enjoyed": genresEnjoyed,
  "franchises-revisit": franchisesRevisit, "before-release": beforeRelease, "subscription-value": subscriptionValue, "taste-change": tasteChange, priorities, decide, "never-rated": neverRated,
  stats, "title-lookup": titleLookup, similar, help, unknown,
  moments: ent.moments, memories: ent.memories, awards: ent.awards, "hall-of-fame": ent.hallOfFame, wiki: ent.wiki, "saved-comparisons": ent.savedComparisons,
  // Sprint 05
  "likely-enjoy": s5.likelyEnjoy, revisit: s5.revisit, "franchise-next": s5.franchiseNext, "character-consistency": s5.characterConsistency, "vs-audience": s5.vsAudience,
  "leisure-fit": s5.leisureFit, "upcoming-franchise": (c) => s5.upcomingFranchise(c), "research-opportunities": (c) => s5.upcomingFranchise(c, true), "period-memories": s5.periodMemories,
  "on-this-day": s5.onThisDay, "tournament-help": s5.tournamentHelp, "unfinished-aligned": s5.unfinishedAligned,
};

export function buildCtx(db: DB, intent: Intent, ask: AskContext, question: string): Ctx {
  return { db, intent, ask, question, today: todayIn(timeZoneOf(db)), entries: ledgerEntries(db), titles: allTitles(db), shield: getSettings(db).spoilerShield };
}
import { ledger } from "../../analytics/ledger";
import * as ent from "./entities";
import * as s5 from "./s5";
const ledgerEntries = (db: DB) => ledger(db);
