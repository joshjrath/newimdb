"use client";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { eco } from "@/lib/client/eco";
import { useToast } from "@/components/Toasts";
import { StarInput } from "@/components/StarInput";
import type { MediaType } from "@/lib/domain/types";
import type { StoryPartView, PartKind } from "@/lib/s4/anime/structure";
import type { EpisodePage } from "@/lib/s4/anime/episodes";
import type { OrderSummary, OrderView } from "@/lib/s4/anime/orders";
import type { CreditsView, MediaPref, ThemeView, CreditRole } from "@/lib/s4/anime/meta";
import type { AdaptationProgress, ContinueReading, MappingView } from "@/lib/s4/anime/adaptation";
import { EpisodeBrowser } from "./EpisodeBrowser";

type Pair = { id: number; title: string; type: MediaType; href: string; role: "source" | "adaptation"; mappings: number };
interface Initial {
  parts: StoryPartView[];
  episodes: EpisodePage | null;
  orders: OrderSummary[];
  credits: CreditsView;
  themes: ThemeView[];
  pref: MediaPref;
  source: { source: string | null; status: string | null; format: string | null; studios: string[]; origin: "cached" | null };
  pairs: Pair[];
  adapt: { next: ContinueReading | null; progress: AdaptationProgress } | null;
}
type Tab = "story" | "episodes" | "orders" | "credits" | "adapt" | "stats";

const KIND_LABEL: Record<PartKind, string> = { saga: "Saga", arc: "Arc", part: "Part", season_arc: "Season arc" };
const PREC_LABEL: Record<string, string> = { exact: "Exact", approximate: "Approximate", user: "Your mapping", unknown: "Unknown precision" };
const SRC_LABEL: Record<string, string> = { MANGA: "Manga", LIGHT_NOVEL: "Light novel", NOVEL: "Novel", ORIGINAL: "Original", VISUAL_NOVEL: "Visual novel", VIDEO_GAME: "Video game", WEB_NOVEL: "Web novel", OTHER: "Other" };

export function AnimeTitleClient(props: { mediaId: number; type: MediaType; screen: boolean; shield: boolean; mainEpisodes: number; segments: { id: number; label: string; kind: string }[]; initial: Initial; stats: ReactNode }) {
  const { initial, screen } = props;
  const tabs: { k: Tab; label: string }[] = [
    ...(screen ? [{ k: "story" as Tab, label: "Arcs & sagas" }] : []),
    ...(screen && initial.episodes ? [{ k: "episodes" as Tab, label: "Episode guide" }] : []),
    ...(screen ? [{ k: "orders" as Tab, label: "Viewing orders" }] : []),
    { k: "credits", label: screen ? "Credits & music" : "Credits" },
    ...(initial.pairs.length || screen ? [{ k: "adapt" as Tab, label: props.type === "anime" ? "Manga & source" : "Adaptations" }] : []),
    ...(props.stats ? [{ k: "stats" as Tab, label: "Stats" }] : []),
  ];
  const [tab, setTab] = useState<Tab>(tabs[0].k);
  return (
    <section className="panel an-panel" aria-labelledby="an-panel-h" id="anime-intel">
      <div className="an-panel-head">
        <h2 id="an-panel-h" className="panel-title">{screen ? "Story, episodes & sources" : "Adaptations"}</h2>
        {props.shield && <span className="an-shield" title="Spoiler Shield is on: names and titles past where you are aren't sent to this page.">Spoiler Shield on</span>}
      </div>
      <div className="an-tabs" role="tablist" aria-label="Sections">
        {tabs.map((t) => (
          <button key={t.k} role="tab" id={`an-tab-${t.k}`} aria-controls={`an-pane-${t.k}`} aria-selected={tab === t.k} tabIndex={tab === t.k ? 0 : -1} className="chip" aria-pressed={tab === t.k}
            onClick={() => setTab(t.k)}
            onKeyDown={(e) => {
              const i = tabs.findIndex((x) => x.k === tab);
              if (e.key === "ArrowRight") setTab(tabs[(i + 1) % tabs.length].k);
              if (e.key === "ArrowLeft") setTab(tabs[(i - 1 + tabs.length) % tabs.length].k);
            }}>{t.label}</button>
        ))}
      </div>
      <div role="tabpanel" id={`an-pane-${tab}`} aria-labelledby={`an-tab-${tab}`} className="an-pane">
        {tab === "story" && <StoryTab mediaId={props.mediaId} initial={initial.parts} mainEpisodes={props.mainEpisodes} />}
        {tab === "episodes" && initial.episodes && <EpisodeBrowser mediaId={props.mediaId} initial={initial.episodes} segments={props.segments} />}
        {tab === "orders" && <OrdersTab mediaId={props.mediaId} initial={initial.orders} parts={initial.parts} segments={props.segments} />}
        {tab === "credits" && <CreditsTab mediaId={props.mediaId} screen={screen} credits={initial.credits} themes={initial.themes} pref={initial.pref} source={initial.source} />}
        {tab === "adapt" && <AdaptTab mediaId={props.mediaId} type={props.type} pairs={initial.pairs} initial={initial.adapt} />}
        {tab === "stats" && props.stats}
      </div>
    </section>
  );
}

// ---- arcs & sagas ---------------------------------------------------------------------------

function StoryTab({ mediaId, initial, mainEpisodes }: { mediaId: number; initial: StoryPartView[]; mainEpisodes: number }) {
  const toast = useToast();
  const [parts, setParts] = useState(initial);
  const [form, setForm] = useState({ name: "", kind: "arc" as PartKind, parentId: "", from: "", to: "" });
  const sagas = parts.filter((p) => p.kind === "saga" && !p.legacy && p.name);
  const run = async <T,>(f: () => Promise<T>) => {
    try {
      return await f();
    } catch (e) {
      toast.push("error", (e as Error).message);
      return undefined;
    }
  };
  const add = async (ev: React.FormEvent) => {
    ev.preventDefault();
    const ranges = form.from && form.to ? [{ fromPos: Number(form.from), toPos: Number(form.to) }] : [];
    const r = await run(() => eco<{ parts: StoryPartView[] }>("anime.part.create", { mediaId, name: form.name, kind: form.kind, parentId: form.parentId ? Number(form.parentId) : null, ranges }));
    if (r) {
      setParts(r.parts);
      setForm({ name: "", kind: form.kind, parentId: form.parentId, from: "", to: "" });
      toast.push("ok", `Added ${form.name}.`);
    }
  };
  const rate = async (p: StoryPartView, rating: number | null) => {
    const r = await run(() => eco<StoryPartView[]>("anime.part.rate", { id: p.id, rating }));
    if (r) setParts(r);
  };
  const remove = async (p: StoryPartView) => {
    if (!window.confirm(`Delete “${p.name ?? "this arc"}”? Episodes, your episode ratings and progress aren't touched. You can undo.`)) return;
    const r = await run(() => eco<{ parts: StoryPartView[]; undoToken: string | null }>("anime.part.delete", { id: p.id }));
    if (!r) return;
    setParts(r.parts);
    toast.push("ok", "Arc deleted.", r.undoToken ? { label: "Undo", run: async () => { await eco("undo", { token: r.undoToken }); setParts(await eco<StoryPartView[]>("anime.parts", { mediaId })); } } : undefined);
  };
  const Row = ({ p, depth }: { p: StoryPartView; depth: number }) => (
    <li className={`an-part d${depth}`}>
      <div className="an-part-row">
        <span className="an-part-kind">{KIND_LABEL[p.kind]}</span>
        <span className="an-part-name">{p.name ?? <em className="an-dim">Name hidden until you reach it</em>}</span>
        {p.canon !== "unknown" && <span className={`an-tag t-${p.canon}`}>{p.canon}</span>}
        {p.source !== "user" && <span className="an-tag" title={`From ${p.source}${p.certainty !== "exact" ? `, ${p.certainty}` : ""}`}>{p.source}</span>}
        <span className="an-dim">{p.ranges.map((r) => (r.from && r.to ? `Ep ${r.from}–${r.to}` : r.label)).filter(Boolean).join(", ")}</span>
        {p.episodes > 0 && (
          <span className="an-meter" role="img" aria-label={`${p.watched} of ${p.episodes} episodes watched`}><span style={{ width: `${(p.watched / p.episodes) * 100}%` }} /></span>
        )}
        <span className="an-dim">{p.episodes ? `${p.watched}/${p.episodes}` : ""}</span>
        {!p.legacy && !p.withheld && <StarInput value={p.rating} onChange={(v) => void rate(p, v)} label={`Your rating for ${p.name}`} />}
        {p.legacy ? <span className="hint" title="Made on the episodes grid; edit it there">episodes grid</span> : <button className="btn small ghost" onClick={() => void remove(p)} aria-label={`Delete ${p.name ?? "arc"}`}>✕</button>}
      </div>
      {p.children.length > 0 && <ul role="list">{p.children.map((c) => <Row key={c.id} p={c} depth={depth + 1} />)}</ul>}
    </li>
  );
  return (
    <div className="stack">
      {parts.length ? (
        <ul className="an-parts" role="list">{parts.map((p) => <Row key={p.id} p={p} depth={0} />)}</ul>
      ) : (
        <p className="hint">No arcs yet. Add sagas and arcs below — ranges are episode numbers in the main order (1–{mainEpisodes || "?"}). Arcs may overlap; nothing is reorganised.</p>
      )}
      <form className="an-form" onSubmit={add} aria-label="Add an arc or saga">
        <label>Name<input required maxLength={120} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
        <label>Kind
          <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as PartKind })}>
            {(Object.keys(KIND_LABEL) as PartKind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
          </select>
        </label>
        {form.kind !== "saga" && sagas.length > 0 && (
          <label>In saga
            <select value={form.parentId} onChange={(e) => setForm({ ...form, parentId: e.target.value })}>
              <option value="">—</option>
              {sagas.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
        )}
        <label>From ep<input inputMode="numeric" size={5} value={form.from} onChange={(e) => setForm({ ...form, from: e.target.value.replace(/\D/g, "") })} /></label>
        <label>To ep<input inputMode="numeric" size={5} value={form.to} onChange={(e) => setForm({ ...form, to: e.target.value.replace(/\D/g, "") })} /></label>
        <button className="btn primary" type="submit" disabled={!form.name.trim()}>Add</button>
      </form>
    </div>
  );
}

// ---- viewing orders -------------------------------------------------------------------------

function OrdersTab({ mediaId, initial, parts, segments }: { mediaId: number; initial: OrderSummary[]; parts: StoryPartView[]; segments: { id: number; label: string; kind: string }[] }) {
  const toast = useToast();
  const [orders, setOrders] = useState(initial);
  const [view, setView] = useState<OrderView | null>(null);
  const [draft, setDraft] = useState<{ name: string; kind: "chronological" | "recommended" | "custom"; items: { key: string; label: string; item: Record<string, number> }[] } | null>(null);
  const flatParts = (list: StoryPartView[]): StoryPartView[] => list.flatMap((p) => [p, ...flatParts(p.children)]).filter((p) => !p.legacy && p.name);
  const choices = [...segments.map((s) => ({ key: `segment:${s.id}`, label: `${s.label} (${s.kind})`, item: { segmentId: s.id } })), ...flatParts(parts).map((p) => ({ key: `part:${p.id}`, label: `${KIND_LABEL[p.kind]}: ${p.name}`, item: { partId: p.id } }))];
  const open = async (o: OrderSummary, offset = 0) => {
    try {
      const v = await eco<OrderView>("anime.order.view", o.id ? { orderId: o.id, window: { offset, limit: 200 } } : { mediaId, derived: o.kind === "canon" ? "canon" : "release", window: { offset, limit: 200 } });
      setView(offset && view ? { ...v, entries: [...view.entries, ...v.entries] } : v);
    } catch (e) {
      toast.push("error", (e as Error).message);
    }
  };
  const save = async () => {
    if (!draft) return;
    try {
      await eco("anime.order.create", { mediaId, name: draft.name, kind: draft.kind, items: draft.items.map((i) => i.item) });
      setOrders(await eco<OrderSummary[]>("anime.orders", { mediaId }));
      setDraft(null);
      toast.push("ok", "Order saved.");
    } catch (e) {
      toast.push("error", (e as Error).message);
    }
  };
  const remove = async (o: OrderSummary) => {
    if (!o.id || !window.confirm(`Delete “${o.name}”? Only the order is removed. You can undo.`)) return;
    try {
      const r = await eco<{ undoToken: string | null }>("anime.order.delete", { id: o.id });
      setOrders(await eco<OrderSummary[]>("anime.orders", { mediaId }));
      if (view?.id === o.id) setView(null);
      toast.push("ok", "Order deleted.", r.undoToken ? { label: "Undo", run: async () => { await eco("undo", { token: r.undoToken }); setOrders(await eco<OrderSummary[]>("anime.orders", { mediaId })); } } : undefined);
    } catch (e) {
      toast.push("error", (e as Error).message);
    }
  };
  const move = (i: number, d: number) => draft && setDraft({ ...draft, items: draft.items.map((x, j, all) => (j === i ? all[i + d] : j === i + d ? all[i] : x)) });
  return (
    <div className="stack">
      <ul className="an-list" role="list">
        {orders.map((o) => (
          <li key={`${o.kind}-${o.id ?? "d"}`}>
            <button className="btn small" onClick={() => void open(o)}>{o.name}</button>
            <span className="an-dim">{o.derived ? "worked out from dates & classifications" : o.source === "user" ? "yours" : `from ${o.source}`} · {o.count.toLocaleString()} entries</span>
            {!o.derived && <button className="btn small ghost" onClick={() => void remove(o)} aria-label={`Delete ${o.name}`}>✕</button>}
          </li>
        ))}
      </ul>
      {view && (
        <div className="an-order">
          <h3 className="an-h3">{view.name}</h3>
          {view.note && <p className="hint">{view.note}</p>}
          <ol className="an-list" role="list">
            {view.entries.map((e) => (
              <li key={e.key} className={e.done ? "done" : ""}>
                <span>{e.done ? "✓ " : ""}{e.href ? <Link href={e.href}>{e.label}</Link> : e.label}</span>
                <span className="an-dim">{e.sub ?? (e.withheld ? "title hidden until watched" : "")}</span>
                {e.note && <span className="an-dim">{e.note}</span>}
              </li>
            ))}
          </ol>
          {view.entries.length < view.total && <button className="btn small" onClick={() => void open({ id: view.id, kind: view.kind, name: view.name, derived: view.derived, source: view.source, count: view.total }, view.entries.length)}>Show more ({(view.total - view.entries.length).toLocaleString()} left)</button>}
        </div>
      )}
      {draft ? (
        <div className="an-form col" aria-label="New viewing order">
          <label>Name<input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} maxLength={120} /></label>
          <label>Kind
            <select value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value as typeof draft.kind })}>
              <option value="custom">Your own order</option>
              <option value="chronological">Chronological (story) order</option>
              <option value="recommended">Recommended order</option>
            </select>
          </label>
          <label>Add
            <select value="" onChange={(e) => { const c = choices.find((x) => x.key === e.target.value); if (c) setDraft({ ...draft, items: [...draft.items, c] }); }}>
              <option value="">Choose a season, cour, special or arc…</option>
              {choices.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
            </select>
          </label>
          <ol className="an-list" role="list">
            {draft.items.map((it, i) => (
              <li key={`${it.key}-${i}`}>
                <span>{i + 1}. {it.label}</span>
                <button className="btn small" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move ${it.label} earlier`}>↑</button>
                <button className="btn small" disabled={i === draft.items.length - 1} onClick={() => move(i, 1)} aria-label={`Move ${it.label} later`}>↓</button>
                <button className="btn small ghost" onClick={() => setDraft({ ...draft, items: draft.items.filter((_, j) => j !== i) })} aria-label={`Remove ${it.label}`}>✕</button>
              </li>
            ))}
          </ol>
          <div className="an-field-row">
            <button className="btn primary" disabled={!draft.items.length} onClick={() => void save()}>Save order</button>
            <button className="btn ghost" onClick={() => setDraft(null)}>Cancel</button>
          </div>
        </div>
      ) : (
        <button className="btn" onClick={() => setDraft({ name: "", kind: "custom", items: [] })} disabled={!choices.length}>New order{choices.length ? "" : " (add seasons or arcs first)"}</button>
      )}
    </div>
  );
}

// ---- credits, themes, dub/sub ---------------------------------------------------------------

const ROLE_LABEL: Record<CreditRole, string> = { studio: "Studio", director: "Director", writer: "Writer", creator: "Original creator", voice: "Voice", composer: "Music", artist: "Artist", author: "Author", translator: "Translator", narrator: "Narrator", producer: "Producer", other: "Other" };

function CreditsTab({ mediaId, screen, credits: c0, themes: t0, pref: p0, source }: { mediaId: number; screen: boolean; credits: CreditsView; themes: ThemeView[]; pref: MediaPref; source: Initial["source"] }) {
  const toast = useToast();
  const [credits, setCredits] = useState(c0);
  const [themes, setThemes] = useState(t0);
  const [pref, setPref] = useState(p0);
  const [cf, setCf] = useState({ person: "", role: "studio" as CreditRole, language: "" });
  const [tf, setTf] = useState({ kind: "opening" as ThemeView["kind"], number: "", title: "", artist: "", episodes: "" });
  const err = (e: unknown) => toast.push("error", (e as Error).message);
  const addCredit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    try {
      const r = await eco<{ credits: CreditsView; duplicate: boolean }>("anime.credit.add", { mediaId, person: cf.person, role: cf.role, language: cf.language || null });
      setCredits(r.credits);
      setCf({ ...cf, person: "" });
      if (r.duplicate) toast.push("info", "That credit is already listed.");
    } catch (e) {
      err(e);
    }
  };
  const addTheme = async (ev: React.FormEvent) => {
    ev.preventDefault();
    try {
      setThemes(await eco<ThemeView[]>("anime.theme.add", { mediaId, kind: tf.kind, number: tf.number ? Number(tf.number) : null, title: tf.title, artist: tf.artist || null, episodes: tf.episodes || null }));
      setTf({ ...tf, title: "", artist: "", episodes: "", number: "" });
    } catch (e) {
      err(e);
    }
  };
  const savePref = async (patch: Partial<MediaPref>) => {
    try {
      setPref(await eco<MediaPref>("anime.pref", { mediaId, ...patch }));
    } catch (e) {
      err(e);
    }
  };
  const groups = [...new Set(credits.credits.map((x) => x.role))];
  return (
    <div className="an-credits">
      {(source.source || source.studios.length) && (
        <p className="hint">Catalogue (cached): {[source.source ? `source ${SRC_LABEL[source.source] ?? source.source}` : null, source.format, source.status?.toLowerCase().replace(/_/g, " "), source.studios.length ? `studio ${source.studios.join(", ")}` : null].filter(Boolean).join(" · ")}</p>
      )}
      {groups.length ? (
        <dl className="an-dl">
          {groups.map((g) => (
            <div key={g}>
              <dt>{ROLE_LABEL[g]}</dt>
              <dd>{credits.credits.filter((x) => x.role === g).map((x) => `${x.person}${x.character ? ` (as ${x.character.name})` : ""}${x.language ? ` · ${x.language}` : ""}${x.source !== "user" ? " *" : ""}`).join(", ")}</dd>
            </div>
          ))}
        </dl>
      ) : <p className="hint">No credits recorded yet.</p>}
      {credits.hiddenVoices > 0 && <p className="hint">{credits.hiddenVoices} voice credit{credits.hiddenVoices === 1 ? " is" : "s are"} hidden: the character hasn't appeared yet where you are.</p>}
      <form className="an-form" onSubmit={addCredit} aria-label="Add a credit">
        <label>Name<input required value={cf.person} onChange={(e) => setCf({ ...cf, person: e.target.value })} maxLength={160} /></label>
        <label>Role
          <select value={cf.role} onChange={(e) => setCf({ ...cf, role: e.target.value as CreditRole })}>
            {(Object.keys(ROLE_LABEL) as CreditRole[]).filter((r) => r !== "voice").map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
          </select>
        </label>
        <button className="btn" type="submit">Add credit</button>
      </form>
      <p className="hint">Voice credits are added from a character's page so they stay linked to the right character version.</p>
      {screen && (
        <>
          <h3 className="an-h3">Opening &amp; ending themes</h3>
          {themes.length ? (
            <ul className="an-list" role="list">
              {themes.map((t) => (
                <li key={t.id}>
                  <span>{t.kind === "opening" ? "OP" : t.kind === "ending" ? "ED" : t.kind === "insert" ? "Insert" : "Theme"}{t.number ? ` ${t.number}` : ""} — “{t.title}”{t.artist ? ` by ${t.artist}` : ""}</span>
                  <span className="an-dim">{[t.segment, t.episodes ? `eps ${t.episodes}` : null].filter(Boolean).join(" · ")}</span>
                  <StarInput value={t.rating} onChange={async (v) => { try { setThemes(await eco<ThemeView[]>("anime.theme.rate", { id: t.id, rating: v })); } catch (e) { err(e); } }} label={`Your rating for ${t.title}`} />
                  <button className="btn small ghost" aria-pressed={t.favorite} onClick={async () => { try { setThemes(await eco<ThemeView[]>("anime.theme.rate", { id: t.id, favorite: !t.favorite })); } catch (e) { err(e); } }} aria-label={t.favorite ? `Unfavourite ${t.title}` : `Favourite ${t.title}`}>{t.favorite ? "♥" : "♡"}</button>
                </li>
              ))}
            </ul>
          ) : <p className="hint">No themes recorded. Names only — no audio is stored or played.</p>}
          <form className="an-form" onSubmit={addTheme} aria-label="Add a theme song">
            <label>Kind
              <select value={tf.kind} onChange={(e) => setTf({ ...tf, kind: e.target.value as ThemeView["kind"] })}>
                <option value="opening">Opening</option><option value="ending">Ending</option><option value="insert">Insert song</option><option value="theme">Theme</option>
              </select>
            </label>
            <label>#<input inputMode="numeric" size={3} value={tf.number} onChange={(e) => setTf({ ...tf, number: e.target.value.replace(/\D/g, "") })} /></label>
            <label>Title<input required value={tf.title} onChange={(e) => setTf({ ...tf, title: e.target.value })} maxLength={200} /></label>
            <label>Artist<input value={tf.artist} onChange={(e) => setTf({ ...tf, artist: e.target.value })} maxLength={200} /></label>
            <label>Episodes<input value={tf.episodes} placeholder="1–12" onChange={(e) => setTf({ ...tf, episodes: e.target.value })} maxLength={60} size={7} /></label>
            <button className="btn" type="submit">Add</button>
          </form>
          <h3 className="an-h3">How you watch it</h3>
          <div className="an-field-row" role="group" aria-label="Audio preference">
            {(["sub", "dub", "original", "either"] as const).map((a) => (
              <button key={a} className="chip" aria-pressed={pref.audio === a} onClick={() => void savePref({ audio: pref.audio === a ? null : a })}>{a === "sub" ? "Subtitled" : a === "dub" ? "Dubbed" : a === "original" ? "Original audio" : "Either"}</button>
            ))}
          </div>
          <label className="an-block">Languages (comma-separated)
            <input defaultValue={pref.languages.join(", ")} onBlur={(e) => void savePref({ languages: e.target.value.split(",").map((x) => x.trim()).filter(Boolean) })} maxLength={400} />
          </label>
        </>
      )}
    </div>
  );
}

// ---- adaptation -----------------------------------------------------------------------------

function AdaptTab({ mediaId, type, pairs, initial }: { mediaId: number; type: MediaType; pairs: Pair[]; initial: Initial["adapt"] }) {
  const toast = useToast();
  const [sel, setSel] = useState<Pair | null>(pairs[0] ?? null);
  const [info, setInfo] = useState(initial);
  const [maps, setMaps] = useState<{ items: MappingView[]; total: number } | null>(null);
  const [f, setF] = useState({ episodePos: "", fromChapter: "", toChapter: "", precision: "user", animeOriginal: false });
  const isAdaptation = sel?.role === "source"; // the OTHER title is the source → this page is the adaptation
  const animeId = sel ? (isAdaptation ? mediaId : sel.id) : mediaId;
  const sourceId = sel ? (isAdaptation ? sel.id : mediaId) : 0;
  const pick = async (p: Pair) => {
    setSel(p);
    setMaps(null);
    try {
      const a = p.role === "source" ? mediaId : p.id, s = p.role === "source" ? p.id : mediaId;
      const r = await eco<{ next: ContinueReading; progress: AdaptationProgress }>("adapt.continue", { adaptationId: a, sourceId: s });
      setInfo({ next: p.role === "source" ? r.next : null, progress: r.progress });
    } catch (e) {
      toast.push("error", (e as Error).message);
    }
  };
  const loadMaps = async () => {
    try {
      setMaps(await eco("adapt.list", { mediaId: animeId, sourceId }));
    } catch (e) {
      toast.push("error", (e as Error).message);
    }
  };
  const add = async (ev: React.FormEvent) => {
    ev.preventDefault();
    try {
      const r = await eco<{ items: MappingView[]; total: number }>("adapt.addByNumber", { mediaId: animeId, sourceMediaId: sourceId, episodePos: Number(f.episodePos), fromChapter: f.animeOriginal ? undefined : f.fromChapter || undefined, toChapter: f.animeOriginal ? undefined : f.toChapter || undefined, precision: f.precision, animeOriginal: f.animeOriginal });
      setMaps(r);
      setF({ ...f, episodePos: "", fromChapter: "", toChapter: "" });
      if (sel) void pick(sel);
    } catch (e) {
      toast.push("error", (e as Error).message);
    }
  };
  const remove = async (m: MappingView) => {
    try {
      const r = await eco<{ undoToken: string | null }>("adapt.remove", { id: m.id });
      void loadMaps();
      toast.push("ok", "Mapping removed.", r.undoToken ? { label: "Undo", run: async () => { await eco("undo", { token: r.undoToken }); void loadMaps(); } } : undefined);
    } catch (e) {
      toast.push("error", (e as Error).message);
    }
  };
  if (!pairs.length)
    return <p className="hint">No source or adaptation is linked yet. On the franchise page (or Connections on this page) add a relation “Original source” to the manga, light novel or book, then record which chapters each episode adapts. Nothing is guessed.</p>;
  return (
    <div className="stack">
      {pairs.length > 1 && (
        <div className="chip-row" role="group" aria-label="Linked titles">
          {pairs.map((p) => <button key={p.id} className="chip" aria-pressed={sel?.id === p.id} onClick={() => void pick(p)}>{p.title}</button>)}
        </div>
      )}
      {sel && (
        <>
          <p>{isAdaptation ? "Source" : "Adaptation"}: <Link href={sel.href}>{sel.title}</Link> <span className="an-dim">({sel.type})</span></p>
          {info?.next && (
            <div className={`an-continue st-${info.next.state}`} role="status">
              <strong>{info.next.state === "ok" || info.next.state === "gap" ? "Continue reading" : "Where to continue reading"}</strong>
              <span>{info.next.message}</span>
            </div>
          )}
          {info && <p className="hint">{info.progress.line} {info.progress.mappedEpisodes ? `${info.progress.mappedEpisodes} of ${info.progress.episodesInAdaptation} episodes mapped` : ""}{info.progress.animeOriginalEpisodes ? ` · ${info.progress.animeOriginalEpisodes} anime-original` : ""}. Progress in each stays separate.</p>}
          {maps ? (
            maps.items.length ? (
              <ul className="an-list" role="list">
                {maps.items.map((m) => (
                  <li key={m.id}>
                    <span>{m.episode?.label ?? (m.part ? (m.part.name ?? "Arc (hidden)") : "—")}</span>
                    <span>→ {m.animeOriginal ? <em>anime-original</em> : [m.from?.label, m.to?.label && m.to.label !== m.from?.label ? m.to.label : null].filter(Boolean).join(" – ")}</span>
                    <span className={`an-tag p-${m.precision}`}>{PREC_LABEL[m.precision]}</span>
                    <button className="btn small ghost" onClick={() => void remove(m)} aria-label="Remove this mapping">✕</button>
                  </li>
                ))}
              </ul>
            ) : <p className="hint">No mappings recorded.</p>
          ) : (
            <button className="btn small" onClick={() => void loadMaps()}>Show mappings{sel.mappings ? ` (${sel.mappings})` : ""}</button>
          )}
          {(type === "anime" || type === "tv" || !isAdaptation) && (
            <form className="an-form" onSubmit={add} aria-label="Add a chapter mapping">
              <label>Episode (main order)<input required inputMode="numeric" size={5} value={f.episodePos} onChange={(e) => setF({ ...f, episodePos: e.target.value.replace(/\D/g, "") })} /></label>
              <label><input type="checkbox" checked={f.animeOriginal} onChange={(e) => setF({ ...f, animeOriginal: e.target.checked })} /> Anime-original</label>
              {!f.animeOriginal && (
                <>
                  <label>From chapter<input size={5} value={f.fromChapter} onChange={(e) => setF({ ...f, fromChapter: e.target.value })} maxLength={20} /></label>
                  <label>To chapter<input size={5} value={f.toChapter} onChange={(e) => setF({ ...f, toChapter: e.target.value })} maxLength={20} /></label>
                </>
              )}
              <label>Precision
                <select value={f.precision} onChange={(e) => setF({ ...f, precision: e.target.value })}>
                  <option value="user">Your mapping</option><option value="exact">Exact</option><option value="approximate">Approximate</option><option value="unknown">Unknown</option>
                </select>
              </label>
              <button className="btn" type="submit">Add mapping</button>
            </form>
          )}
        </>
      )}
    </div>
  );
}
