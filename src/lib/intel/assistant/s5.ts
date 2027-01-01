import { mediaHref } from "../../domain/links";
import type { MediaType } from "../../domain/types";
import type { Evidence } from "../contracts";
import { addDays, localDay } from "../../analytics/time";
import { progressFor } from "../../spoiler/shield";
import { isSpoilerFor, listCharacters } from "../../repo/eco/ratings";
import { comparePeriods, thisTimeInPastYears } from "../../s5/history/profile";
import { timelineEntries } from "../../s5/history/timeline";
import { likelyNext, predictMany, type Prediction } from "../../s5/intel/predict";
import { audienceView, NORMALISATION } from "../../s5/intel/audience";
import { franchisesToExplore } from "../../s5/intel/franchise";
import { nostalgia } from "../../s5/intel/nostalgia";
import { activeLeisureWindows } from "../../s5/bridge/leisure";
import { S5_ROUTES } from "../../s5/contracts";
import type { AnswerCard, Kind } from "./types";
import type { Ctx } from "./answers";
import { card, durationFor, hours, remainingFor, STARTED, stars, titlesById, TYPE_WORD, type TitleRow } from "./library";

/**
 * Sprint 05 questions for the ONE Assistant. Each handler uses the real modules (the recommender
 * and its forecasts, the Time Machine, rating intelligence, franchise intelligence, the leisure
 * windows shared by Ash HQ) and keeps the answer's contract: facts in `text`/`cards`/`stats`,
 * judgement in `interpretation`, estimates labelled as estimates, and nothing changed without a
 * preview you confirm.
 */

type Part = ReturnType<typeof import("./answers").help>;

const wordFor = (types: Kind[]) => (types.length === 1 ? TYPE_WORD[types[0]][1] : "titles");
const fc = (p: Prediction) => (p.forecast ? `forecast ${p.forecast.stars}★ (${p.forecast.low}–${p.forecast.high}, ${p.forecast.confidence} confidence)` : "no forecast");
const predCard = (p: Prediction, t: TitleRow | undefined): AnswerCard | null => {
  if (!t) return null;
  return card(t, [...p.why.slice(0, 2), ...p.risks.slice(0, 1).map((r) => ({ text: `Might reduce enjoyment: ${r.text}`, href: r.href })), { text: `Confidence: ${p.confidenceWhy}` }], fc(p));
};

/** "What anime would I most likely enjoy next?" — forecasts from the recommender's taste model. */
export function likelyEnjoy(c: Ctx): Part {
  const preds = likelyNext(c.db, { types: c.intent.types as MediaType[], limit: 5 });
  const w = wordFor(c.intent.types);
  if (!preds.length) return { state: "insufficient", text: `I can't forecast ${w} yet: it needs at least 5 rated titles, and unrated ${w} in your library whose traits you've rated before.`, followUps: ["What have I watched but never rated?"] };
  const byId = titlesById(c.db, preds.map((p) => p.mediaId));
  return {
    state: "ok",
    text: `Most likely to land: ${preds[0].title} — ${fc(preds[0])}.${preds.length > 1 ? ` Then ${preds.slice(1, 3).map((p) => `${p.title} (${p.forecast?.stars}★)`).join(", ")}.` : ""}`,
    interpretation: "These are forecasts from your own ratings (genres, themes, creators, franchises, format, related titles, characters you've rated, your feedback) — not ratings, and never saved as one. The range shows the uncertainty.",
    cards: preds.map((p) => predCard(p, byId.get(p.mediaId))).filter((x): x is AnswerCard => !!x),
    evidence: preds[0].influences.slice(0, 3).map((i) => ({ text: `Influenced by ${i.title} (you rated it ${i.rating}★)`, href: i.href })),
    offers: preds[0] && byId.get(preds[0].mediaId) ? [{ action: "queue.add", label: `Add ${preds[0].title} to Up next`, args: { mediaId: preds[0].mediaId, lane: "up_next" } }] : [],
    links: [{ label: "Recommendations", href: "/recommended" }, { label: "Rating intelligence", href: S5_ROUTES.ratingIntelligence }],
    followUps: ["Which franchise should I explore next?", "Which titles have I enjoyed more than the audience?"],
  };
}

/** "How has my taste changed since 2024?" — two periods compared with the Time Machine's rules. */
export function tasteSince(c: Ctx, year: number): Part {
  const from = `${year}-01-01`;
  const a = { from: addDays(from, -365 * 2), to: addDays(from, -1), label: `the two years before ${year}` };
  const b = { from, to: c.today, label: `since ${year}` };
  const cmp = comparePeriods(a, b, c.db);
  if (cmp.b.titles.length < 3 || cmp.a.titles.length < 3)
    return { state: "insufficient", text: `There aren't enough dated records to compare: ${cmp.a.titles.length} titles in ${a.label} and ${cmp.b.titles.length} ${b.label} (I need at least 3 in each).${cmp.a.notRecordedBefore ? ` Nothing was recorded before ${cmp.a.notRecordedBefore}.` : ""}`, links: [{ label: "Time Machine", href: S5_ROUTES.timeMachine }] };
  const top = cmp.genreShifts.filter((g) => g.delta !== 0).slice(0, 3);
  return {
    state: "ok",
    text: `Since ${year}: ${cmp.b.titles.length} titles (${cmp.b.byType.map((t) => `${t.titles} ${t.label.toLowerCase()}`).join(", ")}), against ${cmp.a.titles.length} in ${a.label}.${top.length ? ` Biggest shifts: ${top.map((g) => `${g.genre} ${Math.round(g.a * 100)}% → ${Math.round(g.b * 100)}%`).join(", ")}.` : ""}`,
    stats: [
      ...(cmp.a.recorded.avg != null && cmp.b.recorded.avg != null ? [{ label: "Ratings recorded then → since", value: `${cmp.a.recorded.avg}★ (${cmp.a.recorded.ratings.length}) → ${cmp.b.recorded.avg}★ (${cmp.b.recorded.ratings.length})`, basis: "recorded" as const }] : []),
      { label: "Current ratings of titles active then → since", value: `${cmp.a.current.avg ?? "—"}★ → ${cmp.b.current.avg ?? "—"}★ (rating as of now)`, basis: "rating" as const },
      ...cmp.typeShifts.map((t) => ({ label: t.label, value: `${t.a} → ${t.b} titles`, basis: "count" as const })),
    ],
    interpretation: `Genre shares are the share of titles you were active on. ${cmp.notes.slice(0, 2).join(" ")}`,
    links: [{ label: "Compare periods", href: `${S5_ROUTES.timeMachineCompare}?a=${a.from}_${a.to}&b=${b.from}_${b.to}` }],
    followUps: ["What was I watching this time last year?", "What genres do I genuinely enjoy?"],
  };
}

/** "Which games should I revisit?" — finished favourites you haven't touched in a long time. */
export function revisit(c: Ctx): Part {
  const last = new Map<number, string>();
  for (const e of c.entries) if (e.day && (last.get(e.mediaId) ?? "") < e.day) last.set(e.mediaId, e.day);
  const types = c.intent.types;
  const cutoff = addDays(c.today, -365);
  const rows = c.titles
    .filter((t) => (!types.length || types.includes(t.type)) && t.status === "completed" && t.rating != null && t.rating >= 4)
    .map((t) => ({ t, last: last.get(t.id) ?? null }))
    .filter((x) => !x.last || x.last < cutoff)
    .sort((a, b) => b.t.rating! - a.t.rating! || (a.last ?? "").localeCompare(b.last ?? ""))
    .slice(0, 6);
  const w = wordFor(types);
  if (!rows.length) return { state: "insufficient", text: `No finished ${w} rated 4★ or more that you haven't touched in the last year.`, followUps: ["Which franchises should I revisit?"] };
  const memories = new Set(nostalgia(c.db).memoryTitles.map((m) => m.title.id));
  return {
    state: "ok",
    text: `Worth revisiting: ${rows.slice(0, 3).map((x) => `${x.t.title} (${stars(x.t.rating!)}${x.last ? `, last ${x.last}` : ""})`).join("; ")}.`,
    cards: rows.map((x) => card(x.t, [{ text: `You rated it ${stars(x.t.rating!)} (rating as of now)` }, { text: x.last ? `Last recorded activity ${x.last}` : "No dated activity recorded" }, ...(memories.has(x.t.id) ? [{ text: "You've written memories about it" }] : [])])),
    interpretation: "Finished, rated 4★+, and untouched for a year or more. Nothing is assumed about why.",
    followUps: ["Which franchise should I explore next?"],
  };
}

/** "Which franchise should I explore next?" — unexplored entries with the best forecasts. */
export function franchiseNext(c: Ctx): Part {
  const rows = franchisesToExplore(c.db, 5);
  if (!rows.length) return { state: "insufficient", text: "No franchise has an unexplored title I can forecast yet (group titles into franchises, and rate at least 5 titles).", links: [{ label: "Universe Explorer", href: "/universe" }] };
  const ids = rows.map((r) => r.best.mediaId);
  const byId = titlesById(c.db, ids);
  return {
    state: "ok",
    text: `Explore ${rows[0].name} next: start with ${rows[0].best.title} (${fc(rows[0].best)}).${rows.length > 1 ? ` Also: ${rows.slice(1, 3).map((r) => r.name).join(", ")}.` : ""}`,
    cards: rows.map((r) => {
      const t = byId.get(r.best.mediaId);
      return t ? card(t, [{ text: `${r.name}: ${r.unexplored} unexplored${r.avg != null ? `, you average ${r.avg}★ there` : ""}` }, ...r.best.why.slice(0, 1)], fc(r.best)) : null;
    }).filter((x): x is AnswerCard => !!x),
    interpretation: "Forecasts, not ratings. Only titles already in your library are named, so nothing new about a story is revealed.",
    links: rows.slice(0, 3).map((r) => ({ label: r.name, href: `/franchises/${r.id}` })),
    followUps: ["What anime would I most likely enjoy next?"],
  };
}

/** "Which characters do I consistently rate highly?" — rated 4.5★+, spoiler-safe, with rating history. */
export function characterConsistency(c: Ctx): Part {
  const chars = listCharacters({}, c.db).filter((x) => x.rating != null && x.rating >= 4);
  if (!chars.length) return { state: "insufficient", text: "You haven't rated any characters 4★ or higher yet.", links: [{ label: "Characters", href: "/characters" }] };
  const prog = progressFor(chars.flatMap((x) => x.appearances.map((a) => a.mediaId)), c.db);
  let hidden = 0;
  const safe = chars.filter((x) => {
    const spoil = x.appearances.length > 0 && x.appearances.every((a) => isSpoilerFor(x, a.mediaId, prog.get(a.mediaId), c.shield));
    if (spoil) hidden++;
    return !spoil;
  });
  const hist = new Map((c.db.prepare(`SELECT subject_id AS id, COUNT(*) AS n, MIN(score) AS lo, MAX(score) AS hi FROM rating_history WHERE subject = 'character' AND criterion IS NULL AND score IS NOT NULL GROUP BY subject_id`).all() as { id: number; n: number; lo: number; hi: number }[]).map((r) => [r.id, r]));
  const rows = safe
    .map((x) => ({ x, h: hist.get(x.id) }))
    .sort((a, b) => (b.x.rating ?? 0) - (a.x.rating ?? 0) || (b.h?.n ?? 0) - (a.h?.n ?? 0))
    .slice(0, 8);
  if (!rows.length) return { state: "ok", text: "Your highly rated characters are all beyond where you've got to, so I've kept them hidden.", spoilersHidden: hidden };
  return {
    state: "ok",
    text: `Consistently high: ${rows.slice(0, 5).map((r) => `${r.x.name} (${stars(r.x.rating!)})`).join(", ")}.`,
    cards: rows.map((r) => ({
      key: `character:${r.x.id}`, type: (r.x.appearances[0]?.type ?? "movie") as MediaType, title: r.x.name, posterUrl: r.x.imageUrl, href: `/characters/${r.x.id}`, origin: "library" as const,
      line: `${stars(r.x.rating!)}${r.h && r.h.n > 1 ? ` · ${r.h.n} ratings recorded, ${r.h.lo}–${r.h.hi}★` : ""}`,
      reasons: [{ text: r.h && r.h.n > 1 ? `Rated ${r.h.n} times since rating history began, never below ${r.h.lo}★` : "One rating recorded so far (consistency shows as you re-rate)" }],
    })),
    interpretation: "\"Consistently\" uses recorded rating history where it exists; a single rating is shown as a single rating.",
    spoilersHidden: hidden || undefined,
    links: [{ label: "Characters", href: "/characters" }],
    followUps: ["Who are my top characters?"],
  };
}

/** "Which titles have I enjoyed more than the audience?" — per provider, normalisation stated. */
export function vsAudience(c: Ctx): Part {
  const v = audienceView(c.db);
  if (v.state === "empty") return { state: "insufficient", text: "I don't have audience scores with known provenance for any title you've rated, so I can't compare.", interpretation: "Audience scores come only from stored provider data (with its date and source); nothing is fetched or invented.", links: [{ label: "Rating intelligence", href: S5_ROUTES.ratingIntelligence }] };
  const p = v.providers[0];
  const lists = v.byProvider[p.provider];
  const less = /\b(less|lower|didn'?t land|overrated|worse)\b/.test(c.question.toLowerCase());
  const picks = less ? lists.enjoyedLess : lists.enjoyedMore;
  const byId = titlesById(c.db, picks.map((x) => x.id));
  return {
    state: picks.length ? "ok" : "empty",
    text: picks.length
      ? `Enjoyed ${less ? "less" : "more"} than ${p.provider} voters: ${picks.slice(0, 4).map((x) => `${x.title} (you ${x.minePct}, ${p.provider} ${x.audience.pct})`).join("; ")}.`
      : `No title differs by ${15}+ points from ${p.provider} in that direction.`,
    stats: v.providers.map((x) => ({ label: x.provider, value: `${x.compared} compared · average gap ${x.avgGap != null ? `${x.avgGap > 0 ? "+" : ""}${x.avgGap}` : "—"} points · ${x.provenance.join("/")}${x.latest ? ` · retrieved ${x.latest.slice(0, 10)}` : ""}${x.medianVotes != null ? ` · median ${x.medianVotes.toLocaleString("en-GB")} votes` : ""}`, basis: "recorded" as const })),
    cards: picks.slice(0, 8).map((x) => { const t = byId.get(x.id); return t ? card(t, [{ text: `You: ${x.mine}★ = ${x.minePct}/100 · ${x.audience.provider}: ${x.audience.value}/${x.audience.scaleMax} = ${x.audience.pct}/100 (${x.audience.provenance}${x.audience.votes != null ? `, ${x.audience.votes.toLocaleString("en-GB")} votes` : ""})` }], `${x.gap > 0 ? "+" : ""}${x.gap} points`) : null; }).filter((x): x is AnswerCard => !!x),
    interpretation: `${NORMALISATION} Each provider is a different audience; they are never combined.`,
    links: [{ label: "Rating intelligence", href: S5_ROUTES.ratingIntelligence }],
    followUps: [less ? "Which titles have I enjoyed more than the audience?" : "Which acclaimed titles didn't land for me?"],
  };
}

/** "Recommend something I can finish in the free time approved from Ash HQ." */
export function leisureFit(c: Ctx): Part {
  let windows: ReturnType<typeof activeLeisureWindows> = [];
  try {
    windows = activeLeisureWindows(new Date(), c.db);
  } catch {
    windows = [];
  }
  // A window open now first, otherwise the next one; only its usable minutes (after Ash HQ's constraints).
  const w = windows.filter((x) => x.usableMinutes > 0).sort((a, b) => Number(b.activeNow) - Number(a.activeNow) || a.startsAt.localeCompare(b.startsAt))[0];
  if (!w)
    return {
      state: "insufficient",
      text: "There's no approved free time from Ash HQ right now (no connection, the leisure permission is off or was withdrawn, or no window is open), so I won't assume any. Tell me how long you have instead, e.g. “What can I finish in 2 hours?”",
      followUps: ["What can I finish in 2 hours?", "What should I watch tonight?"],
      links: [{ label: "Connections", href: S5_ROUTES.connections }],
    };
  const budget = w.usableMinutes;
  const src = `${w.origin}${w.provenance === "mock" ? ", mock data" : ""}`;
  const pool = c.titles.filter((t) => (!c.intent.types.length || c.intent.types.includes(t.type)) && (STARTED.has(t.status ?? "") || (t.type === "movie" && t.status === "plan")));
  const rem = remainingFor(c.db, pool.map((t) => t.id));
  const fits = pool
    .map((t) => ({ t, d: durationFor(c.db, t, rem.get(t.id)) }))
    .filter((x) => x.d.minutes != null && x.d.minutes > 0 && x.d.minutes <= budget && (x.t.type === "movie" || (rem.get(x.t.id)?.amount ?? 0) > 0));
  const preds = new Map(predictMany(fits.map((f) => f.t.id), c.db).map((p) => [p.mediaId, p]));
  fits.sort((a, b) => Number(STARTED.has(b.t.status ?? "")) - Number(STARTED.has(a.t.status ?? "")) || (preds.get(b.t.id)?.forecast?.stars ?? b.t.rating ?? 0) - (preds.get(a.t.id)?.forecast?.stars ?? a.t.rating ?? 0) || (b.d.minutes ?? 0) - (a.d.minutes ?? 0));
  const day = w.activeNow ? c.today : localDay(w.startsAt, w.tz) ?? c.today;
  const when = `${w.activeNow ? "now" : day}, ${w.start}–${w.end}`;
  if (!fits.length) return { state: "empty", text: `Your approved window (${hours(budget)}, ${when}, from ${src}) is too short for anything in progress or on your film watchlist with a known length.`, followUps: ["What's closest to finishing?"] };
  const top = fits[0];
  return {
    state: "ok",
    text: `In your approved free time (${hours(budget)}, ${when}): ${top.t.title}, ${top.d.label}.${fits.length > 1 ? ` Also fits: ${fits.slice(1, 3).map((f) => f.t.title).join(", ")}.` : ""}`,
    stats: [{ label: "Approved window", value: `${hours(budget)} · ${when} (${w.tz}) · from ${src}`, basis: "recorded" }],
    cards: fits.slice(0, 5).map((f) => card(f.t, [{ text: `Time needed: ${f.d.label}` }, ...(preds.get(f.t.id)?.forecast && f.t.rating == null ? [{ text: fc(preds.get(f.t.id)!) }] : [])])),
    interpretation: "The window comes from Ash HQ's leisure permission and stops being used the moment that permission is withdrawn. Lengths are labelled by how they're known.",
    offers: [{ action: "plan.create", label: `Plan ${top.t.title} for ${day}`, args: { mediaId: top.t.id, startsOn: day, startTime: w.activeNow ? null : w.start, durationMin: top.d.minutes } }],
    followUps: ["What's closest to finishing?"],
  };
}

/** "Which franchises have upcoming releases?" (and research opportunities for Specular HQ: proposal only). */
export function upcomingFranchise(c: Ctx, research = false): Part {
  const rows = c.db
    .prepare(
      `SELECT DISTINCT f.id AS fid, f.name, e.media_id AS mid, m.title, m.type, e.date, e.precision, e.kind, e.status,
              (SELECT AVG(r.rating) FROM franchise_member x JOIN review r ON r.media_id = x.media_id WHERE x.franchise_id = f.id AND r.rating IS NOT NULL) AS avg
         FROM release_event e JOIN media m ON m.id = e.media_id JOIN franchise_member fm ON fm.media_id = e.media_id JOIN franchise f ON f.id = fm.franchise_id
        WHERE e.status IN ('scheduled','delayed','tba') AND (e.date IS NULL OR e.date >= ?)
        ORDER BY e.date IS NULL, e.date LIMIT 40`,
    )
    .all(c.today) as { fid: number; name: string; mid: number; title: string; type: MediaType; date: string | null; precision: string; kind: string; status: string; avg: number | null }[];
  if (!rows.length) return { state: "insufficient", text: "No upcoming release dates are recorded for titles in your franchises.", links: [{ label: "Calendar", href: "/calendar" }] };
  const byF = new Map<number, typeof rows>();
  for (const r of rows) { const arr = byF.get(r.fid); if (arr) arr.push(r); else byF.set(r.fid, [r]); }
  const list = [...byF.values()].sort((a, b) => (research ? (b[0].avg ?? 0) - (a[0].avg ?? 0) : 0) || (a[0].date ?? "9999").localeCompare(b[0].date ?? "9999"));
  const when = (r: (typeof rows)[number]) => (r.date ? `${r.date}${r.precision !== "day" ? ` (${r.precision})` : ""}` : "date TBA");
  const base = {
    stats: list.slice(0, 8).map((xs) => ({ label: xs[0].name, value: `${xs.map((r) => `${r.title} · ${when(r)}${r.status === "delayed" ? " (delayed)" : ""}`).join("; ")}${xs[0].avg != null ? ` · you average ${xs[0].avg.toFixed(1)}★ here` : ""}`, basis: "recorded" as const })),
    evidence: list.slice(0, 5).map((xs) => ({ text: `${xs[0].title}: ${when(xs[0])} (${xs[0].kind})`, href: mediaHref({ id: xs[0].mid, type: xs[0].type, title: xs[0].title }) })),
    links: [{ label: "Calendar", href: "/calendar" }],
  };
  if (research)
    return {
      state: "ok",
      ...base,
      text: `Possible research opportunities for Specular HQ: ${list.slice(0, 3).map((xs) => `${xs[0].name} (${xs[0].title}, ${when(xs[0])})`).join("; ")}.`,
      interpretation: "A proposal only: ranked by how highly you rate each franchise, then by date. Nothing is sent to Specular HQ or any other app; sharing would need an approved connection and your confirmation.",
      followUps: ["Which franchises have upcoming releases?"],
    };
  return { state: "ok", ...base, text: `Upcoming in your franchises: ${list.slice(0, 4).map((xs) => `${xs[0].name} — ${xs[0].title} (${when(xs[0])})`).join("; ")}.`, followUps: ["What should I watch before the upcoming release?"] };
}

/** "What memories did I create this year?" — memories, moments and journal entries from the Time Machine. */
export function periodMemories(c: Ctx): Part {
  const r = c.intent.range ?? { from: `${c.today.slice(0, 4)}-01-01`, to: c.today, label: `${c.today.slice(0, 4)} so far` };
  const es = timelineEntries({ range: r, cats: ["memory", "moment", "journal"] }, c.db);
  if (!es.length) return { state: "empty", text: `No memories, moments or journal entries dated in ${r.label}.`, links: [{ label: "Time Machine", href: S5_ROUTES.timeMachine }] };
  const count = (k: string) => es.filter((e) => e.category === k).length;
  return {
    state: "ok",
    text: `In ${r.label}: ${count("memory")} memor${count("memory") === 1 ? "y" : "ies"}, ${count("moment")} moment${count("moment") === 1 ? "" : "s"} and ${count("journal")} journal entr${count("journal") === 1 ? "y" : "ies"}. Latest: ${es.slice(0, 3).map((e) => (e.category === "moment" ? `${e.detail} (${e.title})` : e.title)).join("; ")}.`,
    evidence: es.slice(0, 8).map((e) => ({ text: `${e.day}${e.precision !== "day" && e.precision !== "time" ? ` (${e.precision})` : ""} · ${e.category === "moment" ? `${e.title}: ${e.detail}` : e.title}${e.basis === "retrospective" ? " · written later" : ""}`, href: e.href })),
    interpretation: "Moments you marked as spoilers show without their title. Memories written later about the past are labelled as written later.",
    links: [{ label: "Time Machine", href: `${S5_ROUTES.timeMachine}?zoom=custom&from=${r.from}&to=${r.to}&group=memories` }],
    followUps: ["What was I watching this time last year?"],
  };
}

/** "What was I watching this time last year?" */
export function onThisDay(c: Ctx): Part {
  const years = thisTimeInPastYears(c.db, { today: c.today, years: 3 });
  if (!years.length) return { state: "empty", text: "Nothing is recorded around this date in earlier years.", links: [{ label: "Time Machine", href: S5_ROUTES.timeMachine }] };
  const y = years[0];
  return {
    state: "ok",
    text: `${y.range.label} (${y.range.from} – ${y.range.to}): ${y.titles.slice(0, 4).map((t) => t.title).join(", ")}.`,
    cards: y.titles.slice(0, 6).map((t) => ({ key: `media:${t.id}`, mediaId: t.id, type: t.type, title: t.title, posterUrl: t.posterUrl, href: t.href, origin: "library" as const, line: `${t.activity} record${t.activity === 1 ? "" : "s"} then${t.currentRating != null ? ` · ${t.currentRating}★ (rating as of now)` : ""}`, reasons: [{ text: `Active ${t.firstDay}${t.lastDay !== t.firstDay ? ` – ${t.lastDay}` : ""}` }, ...t.recordedRatings.slice(-1).map((r) => ({ text: `You rated it ${r.rating}★ on ${r.day}` }))] })),
    stats: years.slice(1).map((o) => ({ label: o.range.label, value: o.titles.slice(0, 3).map((t) => t.title).join(", ") || "—", basis: "recorded" as const })),
    interpretation: "From dated records a week either side of this date. Ratings shown are today's unless a rating was recorded at the time.",
    links: [{ label: "Time Machine", href: `${S5_ROUTES.timeMachine}?zoom=custom&from=${y.range.from}&to=${y.range.to}` }],
    followUps: ["How has my taste changed since last year?", "What memories did I create this year?"],
  };
}

/** "Help me build a spoiler-safe tournament" — a reversible proposal, nothing created here. */
export function tournamentHelp(c: Ctx): Part {
  const types = c.intent.types;
  const chars = /\bcharacters?\b/.test(c.question.toLowerCase());
  const entrants: { ref: string; label: string; why: Evidence }[] = [];
  let hidden = 0;
  if (chars) {
    const list = listCharacters({}, c.db).filter((x) => x.rating != null || x.favorite);
    const prog = progressFor(list.flatMap((x) => x.appearances.map((a) => a.mediaId)), c.db);
    for (const x of list.sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0))) {
      const spoil = x.appearances.length === 0 || x.appearances.every((a) => isSpoilerFor(x, a.mediaId, prog.get(a.mediaId), true));
      if (spoil) {
        hidden++;
        continue;
      }
      entrants.push({ ref: `character:${x.id}`, label: x.name, why: { text: x.rating != null ? `You rated them ${stars(x.rating)}` : "A favourite" } });
      if (entrants.length >= 16) break;
    }
  } else {
    // Only titles you've finished: their details can't spoil anything you haven't seen.
    for (const t of c.titles.filter((t) => t.rating != null && t.status === "completed" && (!types.length || types.includes(t.type))).sort((a, b) => b.rating! - a.rating!).slice(0, 16))
      entrants.push({ ref: `media:${t.id}`, label: t.title, why: { text: `Finished, rated ${stars(t.rating!)}` } });
  }
  const size = entrants.length >= 16 ? 16 : entrants.length >= 8 ? 8 : entrants.length >= 4 ? 4 : 0;
  if (!size) return { state: "insufficient", text: `I need at least 4 spoiler-safe ${chars ? "characters" : "finished, rated titles"} to propose a bracket.`, spoilersHidden: hidden || undefined };
  const pick = entrants.slice(0, size);
  const href = `${S5_ROUTES.tournaments}?new=1&entrants=${encodeURIComponent(pick.map((e) => e.ref).join(","))}`;
  return {
    state: "ok",
    text: `A ${size}-entrant bracket: ${pick.slice(0, 6).map((e) => e.label).join(", ")}${size > 6 ? "…" : ""}, seeded by your ratings.`,
    evidence: pick.map((e) => ({ text: `${e.label}: ${e.why.text}` })),
    interpretation: `A proposal only: nothing is created until you open it in Tournaments and confirm there (and you can change or discard it). ${chars ? "Only characters within your progress were considered" : "Only finished titles were considered"}, so no entrant gives anything away. Tournament results never change your ratings.`,
    spoilersHidden: hidden || undefined,
    links: [{ label: "Open this proposal in Tournaments", href }],
    followUps: ["Who are my top characters?"],
  };
}

/** "Which unfinished games align with my current interests?" — recent taste (last 12 months) × backlog. */
export function unfinishedAligned(c: Ctx): Part {
  const types = c.intent.types.length ? c.intent.types : (["game"] as Kind[]);
  const pool = c.titles.filter((t) => types.includes(t.type) && (STARTED.has(t.status ?? "") || t.status === "plan" || t.status == null));
  if (!pool.length) return { state: "insufficient", text: `No unfinished ${wordFor(types)} in your library.` };
  // Current interests: genres of what you were active on in the last 12 months.
  const since = addDays(c.today, -365);
  const recent = new Set(c.entries.filter((e) => e.day && e.day >= since).map((e) => e.mediaId));
  const g = new Map<string, number>();
  for (const t of c.titles.filter((t) => recent.has(t.id))) for (const x of t.genres) g.set(x, (g.get(x) ?? 0) + 1);
  const preds = new Map(predictMany(pool.map((t) => t.id), c.db).map((p) => [p.mediaId, p]));
  const rows = pool
    .map((t) => ({ t, shared: t.genres.filter((x) => (g.get(x) ?? 0) >= 2), p: preds.get(t.id) }))
    .filter((x) => x.shared.length || x.p?.forecast)
    .sort((a, b) => b.shared.length - a.shared.length || (b.p?.forecast?.stars ?? 0) - (a.p?.forecast?.stars ?? 0))
    .slice(0, 6);
  if (!rows.length) return { state: "insufficient", text: `I couldn't connect any unfinished ${wordFor(types)} to what you've been into over the last 12 months.` };
  return {
    state: "ok",
    text: `Closest to your current interests: ${rows.slice(0, 3).map((r) => r.t.title).join(", ")}.`,
    cards: rows.map((r) => card(r.t, [...(r.shared.length ? [{ text: `Shares ${r.shared.slice(0, 3).join(", ")} with what you've been into lately` }] : []), ...(r.p?.forecast ? [{ text: fc(r.p) }] : []), { text: STARTED.has(r.t.status ?? "") ? "Already started" : "Not started" }])),
    interpretation: "\"Current interests\" = genres of titles you were active on in the last 12 months. Forecasts are estimates, never ratings.",
    followUps: ["Which games have I abandoned the longest?"],
  };
}

export function sinceYear(q: string, today: string): number | null {
  const m = /\bsince (?:(last year)|(19[5-9]\d|20\d\d))\b/.exec(q.toLowerCase());
  if (!m) return null;
  const y = m[1] ? Number(today.slice(0, 4)) - 1 : Number(m[2]);
  return y <= Number(today.slice(0, 4)) ? y : null;
}
