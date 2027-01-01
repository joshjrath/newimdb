import Link from "next/link";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { Poster } from "@/components/Poster";
import { ContinueCard } from "@/components/home/ContinueCard";
import { ArtworkTheme } from "@/components/ui/ArtworkTheme";
import { homeCommand, homeData, type HomeCard } from "@/lib/repo/home";
import { airLabel } from "@/components/AiringStrips";
import { Stars } from "@/components/Stars";
import { TYPE_LABEL } from "@/lib/domain/types";
import { ProgressTile, TimerStrip } from "@/components/home/OtherRows";
import { AskBox } from "@/components/intel/assistant/AskBox";
import { getBriefing } from "@/lib/intel/notify";
import { recommend } from "@/lib/intel/recs";
import { plan } from "@/lib/intel/planner";
import type { DataState } from "@/lib/intel/contracts";
import { Fragment } from "react";
import { DEFAULT_ORDER, HOME_SECTIONS, getHomeLayout, type HomeSection } from "@/lib/s4/track/homeLayout";
import { captureContext } from "@/lib/s4/track/capture";
import { listChallenges } from "@/lib/s4/track/challenges";
import { CaptureStrip, QuickCapture } from "@/components/s4/capture/QuickCapture";
import { HomeCustomizer } from "@/components/s4/home/HomeCustomizer";
import { connectedSuggestions, homeMemories } from "@/lib/s5/ux/home";
import { currentJournalPrompt } from "@/lib/s5/journal/prompts";
import { JournalPrompt } from "@/components/s5/journal/JournalPrompt";

export const metadata = { title: "Home" };

const KIND_WORD: Record<string, string> = { watch: "Watch", play: "Play", read: "Read", listen: "Listen", together: "Together", cinema: "Cinema", other: "Plan" };

function greeting(d = new Date()) {
  const h = d.getHours();
  return h < 5 ? "Late night" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}
const longDay = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
const safe = <T,>(f: () => T, fallback: T): T => {
  try {
    return f();
  } catch {
    return fallback;
  }
};

/** A compact panel header: title, optional count, optional link. */
function Head({ id, title, href, link, count }: { id: string; title: string; href?: string; link?: string; count?: number }) {
  return (
    <header className="cmd-h">
      <h2 id={id}>
        {title}
        {count != null && count > 0 && <span className="row-count">{count}</span>}
      </h2>
      {href && <Link className="row-link" href={href}>{link ?? "See all"} →</Link>}
    </header>
  );
}

/** What a section says when the engine behind it isn't ready or has too little to go on. */
function Pending({ state, what }: { state: DataState | "none"; what: string }) {
  const text =
    state === "unavailable" ? `${what} isn't available right now.` : state === "empty" ? `Nothing for ${what.toLowerCase()} yet.` : `${what} will appear here once there's enough of your own history to base it on.`;
  return <p className="cmd-pending">{text}</p>;
}

/**
 * Home, the command centre: what to continue, what's on tonight, what's coming, and how you're
 * doing, in compact panels. Built from your own records; engines that aren't ready say so.
 */
export default async function HomePage() {
  await requireOwnerPage("/");
  const h = homeData();
  const cmd = homeCommand();
  const briefing = safe(() => getBriefing(), null);
  const forYou = safe(() => recommend("for-you", { limit: 8 }), { mode: "for-you" as const, state: "unavailable" as const, items: [], basis: "" });
  const tonight = safe(() => plan("tonight"), { mode: "tonight" as const, state: "unavailable" as const, budgetMin: null, steps: [], totals: { knownMin: 0, unknownSteps: 0 }, range: { from: "", to: "" }, basis: "" });
  const hero = h.hero;
  const cont: (HomeCard & { kind: "show" | "other" })[] = [
    ...h.continueWatching.map((c) => ({ ...c, kind: "show" as const })),
    ...[...h.continuePlaying, ...h.continueReading].map((c) => ({ ...c, kind: "other" as const })),
  ].sort((a, b) => (b.lastAt ?? "").localeCompare(a.lastAt ?? ""));
  const releases = [...h.onAir, ...h.watchlist, ...h.comingUp]
    .filter((c, i, a) => a.findIndex((x) => x.id === c.id && x.type === c.type) === i)
    .sort((a, b) => (a.date ?? "9999").localeCompare(b.date ?? "9999"))
    .slice(0, 7);
  const pulseMax = Math.max(1, ...cmd.pulse.map((p) => p.entries));
  const pulseTotal = cmd.pulse.reduce((a, p) => a + p.entries, 0);
  const activeDays = cmd.pulse.filter((p) => p.entries > 0).length;
  const recs = forYou.state === "ok" ? forYou.items.filter((r) => r.origin !== "sample") : [];


  const layout = safe(() => getHomeLayout(), { order: [...DEFAULT_ORDER], hidden: [] as HomeSection[], customised: false });
  const hiddenSet = new Set(layout.hidden);
  const order = layout.order.filter((k) => !hiddenSet.has(k));
  // Split the order at full-width sections: [main/side run] [full] [main/side run] …
  const segments: { full?: HomeSection; main: HomeSection[]; side: HomeSection[] }[] = [];
  for (const k of order) {
    const col = HOME_SECTIONS[k].column;
    if (col === "full") segments.push({ full: k, main: [], side: [] });
    else {
      const last = segments[segments.length - 1];
      const run = last && !last.full ? last : (segments.push({ main: [], side: [] }), segments[segments.length - 1]);
      (col === "side" ? run.side : run.main).push(k);
    }
  }
  const capture = hiddenSet.has("capture") ? { targets: [] } : safe(() => captureContext(), { today: cmd.today, targets: [], timers: [] });
  const challenges = safe(() => listChallenges().active.filter((c) => c.kind !== "metric").slice(0, 4), []);
  const mem = hiddenSet.has("memories") ? { items: [], hiddenMoments: 0, onThisDay: [] } : safe(() => homeMemories(), { items: [], hiddenMoments: 0, onThisDay: [] });
  const connected = hiddenSet.has("connected") ? [] : safe(() => connectedSuggestions(), []);
  const journalPrompt = hiddenSet.has("memories") ? null : safe(() => currentJournalPrompt(), null);
  const sections: Record<HomeSection, React.ReactNode> = {
    capture: (
      <>
            <section className="cmd-panel cap-panel" aria-labelledby="h-capture">
              <header className="cmd-h">
                <h2 id="h-capture">Quick capture</h2>
                <QuickCapture fab={false} label="Log something" />
              </header>
              <CaptureStrip targets={capture.targets} />
            </section>
      </>
    ),
    continue: (
      <>
        {cont.length > 0 && (
          <section className="home-row cmd-continue" aria-labelledby="h-continue">
            <Head id="h-continue" title="Continue" count={cont.length} href="/watch/all?status=watching" link="Everything in progress" />
            <div className="rail-scroll">
              {cont.map((c) => (c.kind === "show" ? <ContinueCard key={`s${c.id}`} card={c} /> : <ProgressTile key={`o${c.id}`} c={c} />))}
            </div>
          </section>
        )}
      </>
    ),
    tonight: (
      <>
            <section className="cmd-panel" aria-labelledby="h-tonight">
              <Head id="h-tonight" title="Tonight" href="/calendar?view=week" link="Plan the week" />
              {cmd.todayPlans.length > 0 && (
                <ul className="cmd-list">
                  {cmd.todayPlans.map((p) => (
                    <li key={p.id} className={p.done ? "done" : ""}>
                      <span className="cmd-time">{p.startTime ?? "Any time"}</span>
                      <span className="cmd-what">{p.href ? <Link href={p.href}>{p.title}</Link> : p.title}<small>{KIND_WORD[p.kind] ?? "Plan"}{p.durationMin ? ` · ${p.durationMin} min` : ""}{p.done ? " · done" : ""}</small></span>
                    </li>
                  ))}
                </ul>
              )}
              {tonight.state === "ok" && tonight.steps.length > 0 ? (
                <>
                  <h3 className="cmd-sub">Suggested</h3>
                  <ul className="cmd-list">
                    {tonight.steps.filter((s) => s.card.origin !== "sample").map((s, i) => (
                      <li key={i}>
                        <span className="cmd-time">{s.duration.basis === "unknown" ? "?" : `${s.duration.basis === "assumed" ? "≈" : ""}${s.duration.minutes} min`}</span>
                        <span className="cmd-what">{s.card.href ? <Link href={s.card.href}>{s.card.title}</Link> : s.card.title}<small>{s.what}{s.why[0] ? ` · ${s.why[0].text}` : ""}</small></span>
                      </li>
                    ))}
                  </ul>
                </>
              ) : cmd.todayPlans.length === 0 && cmd.upNext.length === 0 ? (
                <Pending state={tonight.state} what="A plan for tonight" />
              ) : null}
              {cmd.upNext.length > 0 && (
                <>
                  <h3 className="cmd-sub">Up next in your queue</h3>
                  <ul className="cmd-list compact">
                    {cmd.upNext.map((q) => (
                      <li key={q.mediaId}>
                        <span className={`kind-dot t-${q.type}`} aria-hidden="true" />
                        <span className="cmd-what"><Link href={q.href}>{q.title}</Link><small>{TYPE_LABEL[q.type]}{q.remaining ? ` · ${q.remaining}` : ""}</small></span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </section>
      </>
    ),
    releases: (
      <>
            <section className="cmd-panel" aria-labelledby="h-releases">
              <Head id="h-releases" title="Releases" href="/calendar" link="Calendar" />
              {releases.length ? (
                <ul className="cmd-list">
                  {releases.map((c) => (
                    <li key={`${c.type}${c.id}`}>
                      <span className="cmd-time">{c.date ? airLabel(c.date) : "TBA"}</span>
                      <span className="cmd-what"><Link href={c.href}>{c.title}</Link><small>{TYPE_LABEL[c.type]} · {c.line}</small></span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="cmd-pending">Nothing announced for what you follow. Add release dates on a title, or follow films on the release calendar.</p>
              )}
            </section>
      </>
    ),
    foryou: (
      <>
            <section className="home-row" aria-labelledby="h-foryou">
              <Head id="h-foryou" title="For you" href="/recommended" link="Discover" />
              {recs.length > 0 ? (
                <div className="rail-scroll">
                  {recs.map((r) => (
                    <Link key={r.key} className="tile pick" href={r.href ?? "/recommended"}>
                      <Poster url={r.posterUrl ?? null} title={r.title} />
                      <span className="tile-text">
                        <b>{r.title}</b>
                        <small>{TYPE_LABEL[r.type]}{r.year ? ` · ${r.year}` : ""}</small>
                        {r.reasons[0] && <small className="tile-line">{r.reasons[0].text}</small>}
                      </span>
                    </Link>
                  ))}
                </div>
              ) : h.picks.length > 0 ? (
                <>
                  <p className="cmd-note">From your last recommendations run{forYou.state !== "ok" ? " (the new engine isn't ready yet)" : ""}.</p>
                  <div className="rail-scroll">
                    {h.picks.map((p) => (
                      <Link key={p.key} className="tile pick" href="/recommended?for=screen">
                        <Poster url={p.posterUrl} title={p.title} />
                        <span className="tile-text">
                          <b>{p.title}</b>
                          <small>{TYPE_LABEL[p.type]}{p.year ? ` · ${p.year}` : ""}</small>
                          <em className="match">{Math.round(p.match)}% match</em>
                        </span>
                      </Link>
                    ))}
                  </div>
                </>
              ) : (
                <Pending state={forYou.state} what="Recommendations" />
              )}
            </section>
      </>
    ),
    recent: (
      <>
            {h.recent.length > 0 && (
              <section className="cmd-panel" aria-labelledby="h-recent">
                <Head id="h-recent" title="Recently" href="/diary" link="Diary" />
                <ul className="cmd-activity">
                  {h.recent.slice(0, 8).map((c) => (
                    <li key={c.id}>
                      <Link href={c.href} className="cmd-act">
                        <Poster url={c.posterUrl} title={c.title} />
                        <span><b>{c.title}</b><small>{c.line}</small></span>
                        {c.rating != null && <Stars value={c.rating} />}
                      </Link>
                    </li>
                  ))}
                </ul>
                {h.onThisDay.length > 0 && (
                  <p className="cmd-otd">
                    On this day:{" "}
                    {h.onThisDay.slice(0, 3).map((c, i) => (
                      <span key={c.id}>{i ? ", " : ""}<Link href={c.href}>{c.title}</Link> ({c.yearsAgo} year{c.yearsAgo === 1 ? "" : "s"} ago)</span>
                    ))}
                  </p>
                )}
              </section>
            )}
      </>
    ),
    briefing: (
      <>
            <section className="cmd-panel" aria-labelledby="h-brief">
              <Head id="h-brief" title="Briefing" href="/notifications" link="Notifications" />
              {briefing && briefing.lines.length ? (
                <ul className="cmd-brief">
                  {briefing.lines.map((l, i) => <li key={i}>{l.href ? <Link href={l.href}>{l.text}</Link> : l.text}</li>)}
                </ul>
              ) : (
                <p className="cmd-pending">Your daily briefing appears here once it&apos;s switched on in Notifications: new episodes, releases you follow, plans for today.</p>
              )}
            </section>
      </>
    ),
    pulse: (
      <>
            <section className="cmd-panel" aria-labelledby="h-pulse">
              <Head id="h-pulse" title="Last 14 days" href="/stats" link="Insights" />
              <p className="cmd-pulse-sum"><b>{pulseTotal}</b> record{pulseTotal === 1 ? "" : "s"} on <b>{activeDays}</b> day{activeDays === 1 ? "" : "s"}</p>
              <ol className="cmd-pulse" aria-label="Records per day, last 14 days">
                {cmd.pulse.map((p) => (
                  <li key={p.day} title={`${longDay(p.day)}: ${p.entries} record${p.entries === 1 ? "" : "s"}`}>
                    <span style={{ height: `${Math.max(p.entries ? 8 : 2, (p.entries / pulseMax) * 100)}%` }} className={p.entries ? "" : "zero"} />
                    <span className="visually-hidden">{longDay(p.day)}: {p.entries}</span>
                  </li>
                ))}
              </ol>
              <Link className="cmd-wrapped" href="/wrapped">Your Wrapped →</Link>
            </section>
      </>
    ),
    goals: (
      <>
            <section className="cmd-panel" aria-labelledby="h-goals">
              <Head id="h-goals" title="Goals & challenges" href="/challenges" link="Challenges" />
              {cmd.goals.length ? (
                <ul className="cmd-goals">
                  {cmd.goals.map((g) => {
                    const pct = Math.min(100, Math.round((g.current / g.target) * 100));
                    return (
                      <li key={g.id}>
                        <span className="cmd-goal-l">{g.label}<small>{g.period}</small></span>
                        <span className="cmd-goal-n">{g.current.toLocaleString()} / {g.target.toLocaleString()}</span>
                        <span className="cmd-track" role="progressbar" aria-label={`${g.label}: ${g.current} of ${g.target}`} aria-valuemin={0} aria-valuemax={g.target} aria-valuenow={g.current}><span style={{ width: `${pct}%` }} /></span>
                      </li>
                    );
                  })}
                </ul>
              ) : challenges.length === 0 ? (
                <p className="cmd-pending">No goals for this period. <Link href="/stats#goals">Set one</Link>, or start a <Link href="/challenges">challenge</Link>. Entirely optional.</p>
              ) : null}
              {challenges.length > 0 && (
                <ul className="cmd-goals">
                  {challenges.map((c) => {
                    const pct = Math.min(100, Math.round((c.current / Math.max(c.target, 1)) * 100));
                    return (
                      <li key={`c${c.id}`}>
                        <span className="cmd-goal-l"><Link href="/challenges">{c.title}</Link><small>{c.window.label}</small></span>
                        <span className="cmd-goal-n">{c.current.toLocaleString()} / {c.target.toLocaleString()}</span>
                        <span className="cmd-track" role="progressbar" aria-label={`${c.title}: ${c.current} of ${c.target}`} aria-valuemin={0} aria-valuemax={c.target} aria-valuenow={c.current}><span style={{ width: `${pct}%` }} /></span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
      </>
    ),
    memories: (
      <>
        <section className="cmd-panel" aria-labelledby="h-memories">
          <Head id="h-memories" title="Memories & milestones" href="/history" link="History" />
          {mem.items.length ? (
            <ul className="cmd-list compact ux-mem-list">
              {mem.items.map((m, i) => (
                <li key={`${m.kind}${i}`}>
                  <span className={`ux-mem-dot k-${m.kind}`} aria-hidden="true" />
                  <span className="cmd-what"><Link href={m.href}>{m.title}</Link><small>{m.line}</small></span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="cmd-pending">Moments you loved, memories and journal entries gather here. <Link href="/journal/new">Write in your journal</Link> or capture a moment from any title.</p>
          )}
          {mem.hiddenMoments > 0 && <p className="cmd-note">{mem.hiddenMoments} recent moment{mem.hiddenMoments === 1 ? " is" : "s are"} hidden until you reach {mem.hiddenMoments === 1 ? "it" : "them"}.</p>}
          {journalPrompt && <JournalPrompt prompt={journalPrompt} compact />}
          {mem.onThisDay.length > 0 && (
            <p className="cmd-otd">On this day: {mem.onThisDay.map((o, i) => <span key={o.href}>{i ? ", " : ""}<Link href={o.href}>{o.title}</Link> ({o.yearsAgo} year{o.yearsAgo === 1 ? "" : "s"} ago)</span>)}</p>
          )}
        </section>
      </>
    ),
    connected: (
      <>
        {connected.length > 0 && (
          <section className="cmd-panel" aria-labelledby="h-connected">
            <Head id="h-connected" title="From your other apps" href="/studio/connections" link="Connections" />
            <ul className="cmd-list compact">
              {connected.map((c) => (
                <li key={c.key}>
                  <span className="cmd-what">{c.href ? <Link href={c.href}>{c.title}</Link> : c.title}<small>{c.line} · from {c.origin}</small></span>
                </li>
              ))}
            </ul>
            <p className="cmd-note">Suggestions only: nothing is added to your plans unless you do it.</p>
          </section>
        )}
      </>
    ),
    together: (
      <>
            <section className="cmd-panel" aria-labelledby="h-shared">
              <Head id="h-shared" title="Together" href="/together" link="Spaces" />
              {cmd.shared.length ? (
                <ul className="cmd-list compact">
                  {cmd.shared.map((s) => (
                    <li key={s.id}>
                      <span className="cmd-what"><Link href={`/together/${s.id}`}>{s.name}</Link><small>{s.active ? `${s.active} in progress` : "Nothing in progress"}{s.lastMark ? ` · last shared ${s.lastMark}` : ""}</small></span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="cmd-pending">Make a space to keep shared progress apart from your own.</p>
              )}
            </section>
      </>
    ),
  };

  if (h.empty)
    return (
      <Shell active="home">
        <div className="cmd cmd-welcome">
          <p className="eyebrow">{greeting()}</p>
          <h1>Everything you watch, play and read, in one place.</h1>
          <p className="sub">Add a film, show, game, book or comic, or import your Letterboxd or IMDb history to begin.</p>
          <div className="toolbar">
            <Link className="btn primary" href="/studio/new">Add a title</Link>
            <Link className="btn glass" href="/studio/import">Import history</Link>
          </div>
        </div>
      </Shell>
    );

  return (
    <Shell active="home">
      <div className={`cmd${hero?.backdropUrl ? " cmd-cinematic" : ""}`} data-art>
        {hero && <ArtworkTheme url={hero.backdropUrl ?? hero.posterUrl} />}
        {hero?.backdropUrl && (
          <div className="cmd-hero-art" aria-hidden="true">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={hero.backdropUrl} alt="" decoding="async" fetchPriority="high" />
          </div>
        )}
        <header className="cmd-top">
          <div className="cmd-hello">
            <p className="eyebrow">{greeting()} · {longDay(cmd.today)}</p>
            <h1>
              {hero?.verb ? (
                <>Pick up <Link href={hero.href}>{hero.title}</Link></>
              ) : cmd.todayPlans.length ? (
                <>{cmd.todayPlans.length} plan{cmd.todayPlans.length === 1 ? "" : "s"} today</>
              ) : (
                <>What&apos;s next?</>
              )}
            </h1>
          </div>
          <div className="cmd-tools">
            <AskBox context={{ kind: "home" }} />
            <Link className="btn small ghost" href="/calendar?view=week">This week</Link>
            <HomeCustomizer sections={Object.entries(HOME_SECTIONS).map(([key, v]) => ({ key, label: v.label, blurb: v.blurb }))} order={layout.order} hidden={layout.hidden} />
          </div>
          <dl className="cmd-year" aria-label={`${h.year.year} so far`}>
            <div className="cmd-year-k" aria-hidden="true">{h.year.year} so far</div>
            <div><dt>Films</dt><dd>{h.year.movies}</dd></div>
            <div><dt>Episodes</dt><dd>{h.year.episodes.toLocaleString()}</dd></div>
            {h.year.chapters > 0 && <div><dt>Chapters &amp; issues</dt><dd>{h.year.chapters.toLocaleString()}</dd></div>}
            {h.year.games > 0 && <div><dt>Games finished</dt><dd>{h.year.games}</dd></div>}
            {h.year.books > 0 && <div><dt>Books finished</dt><dd>{h.year.books}</dd></div>}
            <div><dt>Screen hours (est.)</dt><dd>{h.year.hours.toLocaleString()}</dd></div>
            {h.year.recordedHours > 0 && <div><dt>Hours logged</dt><dd>{h.year.recordedHours.toLocaleString()}</dd></div>}
            <div className="cmd-year-link"><Link href="/stats">{h.year.year} in Insights →</Link></div>
          </dl>
        </header>

        {h.timers.length > 0 && <TimerStrip timers={h.timers} />}

        {/* Full-width sections (Continue) break the two-column grid where they sit in your order, so
            whatever you put above them renders above them, on phones and desktops alike. */}
        {segments.map((seg, i) =>
          seg.full ? (
            <Fragment key={seg.full}>{sections[seg.full]}</Fragment>
          ) : seg.side.length === 0 ? (
            <div key={`g${i}`} className="cmd-main">{seg.main.map((k) => <Fragment key={k}>{sections[k]}</Fragment>)}</div>
          ) : (
            <div key={`g${i}`} className="cmd-grid">
              <div className="cmd-main">{seg.main.map((k) => <Fragment key={k}>{sections[k]}</Fragment>)}</div>
              <aside className="cmd-side" aria-label="Briefing and progress">{seg.side.map((k) => <Fragment key={k}>{sections[k]}</Fragment>)}</aside>
            </div>
          ),
        )}
      </div>
    </Shell>
  );
}
