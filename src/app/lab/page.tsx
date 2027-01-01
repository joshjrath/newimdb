import Link from "next/link";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { Pager, pageCount } from "@/components/Pager";
import { DepthNav } from "@/components/s4/depth/DepthNav";
import { CriteriaEditor, CriterionDescription, DeleteTemplate, EnsureCharacterCriteria, SnapshotButton, TemplateEditor } from "@/components/s4/depth/LabEditor";
import { TitlePickLink } from "@/components/s4/depth/LabPick";
import { posterSrc } from "@/lib/posterSrc";
import { CHARACTER_CRITERIA, criteriaFor, labOverview, labTitle, listTemplates } from "@/lib/s4/depth/lab";
import { adaptationPairs } from "@/lib/s4/depth/compare";
import { listCriteria } from "@/lib/repo/eco/ratings";
import { MEDIA_TYPES, TYPE_LABEL, type MediaType } from "@/lib/domain/types";
import { RepoError } from "@/lib/errors";
import { mediaHref } from "@/lib/domain/links";
import { all } from "@/lib/repo/eco/util";
import { getDb } from "@/lib/db";

export const metadata = { title: "Rating Lab" };
export const dynamic = "force-dynamic";

const TABS = [["titles", "Titles"], ["templates", "Templates"], ["criteria", "Criteria"], ["adaptations", "Adaptations"]] as const;
const fmt = (v: number | null) => (v == null ? "—" : `${v}★`);

export default async function LabPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireOwnerPage("/lab");
  const sp = await searchParams;
  const tab = TABS.some(([k]) => k === sp.tab) ? sp.tab! : "titles";
  const titleId = Number(sp.title) || null;
  let body: React.ReactNode;

  if (titleId) {
    let lt;
    try {
      lt = labTitle(titleId);
    } catch (e) {
      if (!(e instanceof RepoError)) throw e;
    }
    body = !lt ? (
      <div className="panel empty-panel"><h2>That title no longer exists</h2><Link href="/lab">Back to Rating Lab</Link></div>
    ) : (
      <div className="stack loose">
        <section className="panel dp-section dp-lab-head">
          <div>
            <h2><Link href={mediaHref(lt.media)}>{lt.media.title}</Link> <span className="pill">{TYPE_LABEL[lt.media.type]}</span></h2>
            <p className="dp-small muted">Template: {lt.template ? `${lt.template.name}${lt.template.builtin ? " (built-in suggestion)" : ""}` : "none — all criteria for this kind"}</p>
          </div>
          <dl className="dp-kv">
            <div><dt>Your overall rating</dt><dd className="dp-big">{fmt(lt.overall)}</dd><dd className="dp-small muted">Stored exactly as you set it. Change it on the title page.</dd></div>
            <div><dt>Criteria average</dt><dd className="dp-big">{lt.criteriaAverage ?? "—"}</dd><dd className="dp-small muted">Derived from the scores below (weighted)</dd></div>
            {lt.overallViews && <div><dt>Derived views</dt><dd>{lt.overallViews.tenPoint}/10 · {lt.overallViews.hundred}/100 · {lt.overallViews.letter}</dd><dd className="dp-small muted">{lt.overallViews.note}</dd></div>}
          </dl>
        </section>
        <section className="panel dp-section" aria-labelledby="crit-h">
          <h2 id="crit-h">Criteria</h2>
          <CriteriaEditor subject="media" id={lt.media.id} criteria={lt.criteria} initial={lt.scores} weights={lt.template ? Object.fromEntries(lt.template.criteria.map((c) => [c.key, c.weight])) : undefined} />
        </section>
        <section className="panel dp-section" aria-labelledby="hist-h">
          <h2 id="hist-h">Opinion history</h2>
          <p className="dp-small muted">Recorded from Sprint 04 on. Earlier opinions aren&apos;t invented or back-filled.</p>
          <SnapshotButton subject="media" id={lt.media.id} />
          {lt.history.length === 0 ? <p className="muted">No history yet.</p> : (
            <ol className="dp-list dp-hist">
              {lt.history.map((h, i) => <li key={i}><time dateTime={h.recordedAt}>{h.recordedAt.slice(0, 10)}</time> · {h.criterion ?? "Overall"} → {h.score == null ? "cleared" : `${h.score}★`} <span className="pill">{h.context}</span></li>)}
            </ol>
          )}
        </section>
      </div>
    );
  } else if (tab === "templates") {
    const templates = listTemplates();
    const allCriteria = listCriteria().map((c) => ({ key: c.key, label: c.label }));
    const edit = sp.edit != null ? templates.find((t) => (t.id != null ? String(t.id) === sp.edit : t.name === sp.edit)) ?? null : undefined;
    body = (
      <div className="stack loose">
        <ul className="dp-grid wide">
          {templates.map((t) => (
            <li key={t.id ?? t.name} className="panel dp-section">
              <h3>{t.name} {t.builtin ? <span className="pill">Built-in suggestion</span> : t.isDefault ? <span className="pill">Default</span> : null}</h3>
              <p className="dp-small muted">{t.subject === "character" ? "Characters" : t.kinds.map((k) => TYPE_LABEL[k as MediaType] ?? k).join(", ") || "Parts of works"}</p>
              <p className="dp-small">{t.criteria.map((c) => `${c.key}${c.weight !== 1 ? ` ×${c.weight}` : ""}`).join(" · ")}</p>
              <div className="toolbar">
                <Link className="btn small" href={`/lab?tab=templates&edit=${encodeURIComponent(t.id != null ? String(t.id) : t.name)}`}>{t.builtin ? "Make my own from this" : "Edit"}</Link>
                {!t.builtin && t.id != null && <DeleteTemplate id={t.id} name={t.name} />}
              </div>
            </li>
          ))}
        </ul>
        <section className="panel dp-section" aria-labelledby="te-h">
          <h2 id="te-h">{edit ? (edit.builtin ? `New template from “${edit.name}”` : `Edit “${edit.name}”`) : "New template"}</h2>
          <TemplateEditor key={sp.edit ?? "new"} template={edit ?? null} allCriteria={allCriteria} />
        </section>
      </div>
    );
  } else if (tab === "criteria") {
    const rows = all<{ key: string; label: string; kinds: string; description: string; hidden: number }>(getDb(), `SELECT key, label, kinds, description, hidden FROM rating_criterion ORDER BY position, key`);
    const charReady = rows.some((r) => r.key === CHARACTER_CRITERIA[0].key);
    body = (
      <div className="stack loose">
        <section className="panel dp-section">
          <h2>Descriptions</h2>
          <p className="dp-small muted">Say what each criterion means to you. Rename, reweight, hide or add criteria in <Link href="/studio/ratings">Rating Studio</Link>.</p>
          {rows.length === 0 ? <p className="muted">Criteria appear here once you open Rating Studio or score something.</p> : rows.map((r) => <CriterionDescription key={r.key} k={r.key} label={`${r.label}${r.hidden ? " (hidden)" : ""}`} initial={r.description ?? ""} />)}
        </section>
        <section className="panel dp-section">
          <h2>Character criteria</h2>
          <p className="dp-small muted">{criteriaFor("character").map((c) => c.label).join(" · ")}</p>
          {!charReady && <EnsureCharacterCriteria />}
        </section>
      </div>
    );
  } else if (tab === "adaptations") {
    const pairs = adaptationPairs();
    body = pairs.length === 0 ? (
      <div className="panel empty-panel"><h2>No adaptation pairs yet</h2><p className="muted">When a title is linked to its source or adaptation (title page → related titles) and you&apos;ve rated either side, they&apos;re compared here.</p></div>
    ) : (
      <ul className="dp-list panel">
        {pairs.map((p, i) => (
          <li key={i} className="dp-row dp-adapt">
            <Link href={mediaHref(p.a)}>{p.a.title}</Link> <span className="muted">{TYPE_LABEL[p.a.type]} · {fmt(p.a.rating)}</span>
            <span aria-hidden="true">↔</span>
            <Link href={mediaHref(p.b)}>{p.b.title}</Link> <span className="muted">{TYPE_LABEL[p.b.type]} · {fmt(p.b.rating)}</span>
            <Link className="btn small ghost" href={`/compare?s=media:${p.a.id},media:${p.b.id}`}>Compare</Link>
          </li>
        ))}
      </ul>
    );
  } else {
    const page = Math.max(1, Number(sp.page) || 1);
    const kind = (MEDIA_TYPES as readonly string[]).includes(sp.kind ?? "") ? (sp.kind as MediaType) : undefined;
    const filter = sp.filter === "scored" || sp.filter === "unscored" ? sp.filter : "all";
    const o = labOverview({ kind, page, filter });
    body = (
      <div className="stack loose">
        <div className="toolbar">
          <TitlePickLink />
          <form className="dp-inline-form" action="/lab">
            <label className="visually-hidden" htmlFor="lab-k">Kind</label>
            <select id="lab-k" className="select small" name="kind" defaultValue={kind ?? ""}><option value="">All kinds</option>{MEDIA_TYPES.map((k) => <option key={k} value={k}>{TYPE_LABEL[k]}</option>)}</select>
            <label className="visually-hidden" htmlFor="lab-f">Show</label>
            <select id="lab-f" className="select small" name="filter" defaultValue={filter}><option value="all">All rated</option><option value="scored">With criteria</option><option value="unscored">Without criteria</option></select>
            <button className="btn small" type="submit">Show</button>
          </form>
        </div>
        {o.items.length === 0 ? (
          <div className="panel empty-panel"><h2>Nothing here yet</h2><p className="muted">Rated titles show up here so you can break your opinion down by criteria — optional, never required.</p></div>
        ) : (
          <ul className="dp-board panel">
            {o.items.map((t) => (
              <li key={t.mediaId}>
                <span className="dp-thumb s" aria-hidden="true">{t.posterUrl ? <img src={posterSrc(t.posterUrl) ?? ""} alt="" loading="lazy" /> : <span className="dp-thumb-ph">{t.title.slice(0, 1)}</span>}</span>
                <Link className="dp-board-name" href={`/lab?title=${t.mediaId}`}><strong>{t.title}</strong> <span className="muted">· {TYPE_LABEL[t.type]}</span></Link>
                <span className="dp-board-val">{fmt(t.overall)} <span className="muted">· criteria {t.criteriaAverage ?? "—"} ({t.scored})</span></span>
              </li>
            ))}
          </ul>
        )}
        <Pager page={o.page} pages={pageCount(o.total, o.pageSize)} href={(p) => `/lab?page=${p}${kind ? `&kind=${kind}` : ""}&filter=${filter}`} label="Rating Lab pages" />
      </div>
    );
  }

  return (
    <Shell active="rankings">
      <header className="page-head">
        <div>
          <h1>Rating Lab</h1>
          <p className="sub">Break opinions down by criteria, with your own templates and weights. Your overall ratings are never changed here; other scales are derived views.</p>
        </div>
      </header>
      <DepthNav at="lab" />
      <nav className="chips dp-tabs" aria-label="Rating Lab sections">
        {TABS.map(([k, l]) => <Link key={k} className="chip" aria-current={!titleId && tab === k ? "true" : undefined} href={`/lab?tab=${k}`}>{l}</Link>)}
        {titleId && <span className="chip" aria-current="true">Title</span>}
      </nav>
      {body}
    </Shell>
  );
}
