"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { eco } from "@/lib/client/eco";
import { api, ApiError } from "@/lib/client/api";
import { useToast } from "@/components/Toasts";
import type { OwnerProfile, ProfileLinkView, ProfileSection, SectionSetting, Visibility } from "@/lib/s5/profile/profile";
import type { Candidate } from "@/lib/s5/profile/candidates";

type Accent = { key: string; label: string; hex: string };
const VIS: [Visibility, string, string][] = [
  ["private", "Private", "Only you. Links don't work."],
  ["unlisted", "Unlisted", "Only people with a link you create."],
  ["public", "Public", "Anyone with the address /u."],
];

/**
 * The profile editor: identity, accent, who can see it, which sections appear (up/down and a
 * switch — no drag needed), what each section features, and unlisted links. The preview beside
 * it is rendered on the server from the same projection visitors get.
 */
export function ProfileEditor({ profile, links: initialLinks, candidates, accents, labels, entities }: {
  profile: OwnerProfile;
  links: ProfileLinkView[];
  candidates: Partial<Record<ProfileSection, Candidate[]>>;
  accents: Accent[];
  labels: Record<ProfileSection, string>;
  entities: Partial<Record<ProfileSection, string>>;
}) {
  const router = useRouter();
  const toast = useToast();
  const [name, setName] = useState(profile.displayName);
  const [bio, setBio] = useState(profile.bio);
  const [accent, setAccent] = useState(profile.accent);
  const [avatar, setAvatar] = useState(profile.avatarUrl);
  const [banner, setBanner] = useState(profile.bannerUrl);
  const [sections, setSections] = useState<SectionSetting[]>(profile.sections);
  const [visibility, setVisibility] = useState<Visibility>(profile.visibility);
  const [allowIndex, setAllowIndex] = useState(profile.allowIndex);
  const [confirmVis, setConfirmVis] = useState<{ v: Visibility; msg: string } | null>(null);
  const [open, setOpen] = useState<ProfileSection | null>(null);
  const [picked, setPicked] = useState<Record<string, number[]>>(() => Object.fromEntries(Object.entries(profile.items).map(([k, v]) => [k, v.map((x) => x.entityId)])));
  const [links, setLinks] = useState(initialLinks);
  const [newLabel, setNewLabel] = useState("");
  const [fresh, setFresh] = useState<{ id: number; url: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async (patch: Record<string, unknown>, ok = "Profile saved") => {
    setBusy(true);
    try {
      await eco("profile.update", patch);
      toast.push("ok", ok);
      router.refresh();
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && patch.visibility) setConfirmVis({ v: patch.visibility as Visibility, msg: e.message });
      else toast.push("error", (e as Error).message);
      return false;
    } finally { setBusy(false); }
  };
  const upload = async (file: File, which: "avatar" | "banner") => {
    const fd = new FormData();
    fd.append("file", file);
    try {
      const { url } = await api<{ url: string }>("/api/uploads", { body: fd });
      if (which === "avatar") setAvatar(url); else setBanner(url);
      await save(which === "avatar" ? { avatarUrl: url } : { bannerUrl: url }, which === "avatar" ? "Avatar updated" : "Banner updated");
    } catch (e) { toast.push("error", (e as Error).message); }
  };
  const move = (k: number, d: -1 | 1) => {
    const next = [...sections];
    const j = k + d;
    if (j < 0 || j >= next.length) return;
    [next[k], next[j]] = [next[j], next[k]];
    setSections(next);
    void save({ sections: next }, "Order saved");
  };
  const toggle = (k: number) => {
    const next = sections.map((s, i) => (i === k ? { ...s, visible: !s.visible } : s));
    setSections(next);
    void save({ sections: next }, next[k].visible ? `${labels[next[k].key]} shown` : `${labels[next[k].key]} hidden`);
  };
  const savePicks = async (section: ProfileSection, ids: number[]) => {
    try {
      await eco("profile.items", { section, ids });
      setPicked((p) => ({ ...p, [section]: ids }));
      router.refresh();
    } catch (e) { toast.push("error", (e as Error).message); }
  };

  return (
    <div className="pe">
      <section className="panel pe-block" aria-labelledby="pe-who">
        <h2 id="pe-who">Who can see it</h2>
        <div className="pe-vis" role="radiogroup" aria-label="Visibility">
          {VIS.map(([v, label, hint]) => (
            <button key={v} type="button" role="radio" aria-checked={visibility === v} className={`pe-vis-opt${visibility === v ? " on" : ""}`} disabled={busy}
              onClick={async () => { if (v === visibility) return; if (await save({ visibility: v }, `Profile is now ${label.toLowerCase()}`)) setVisibility(v); }}>
              <strong>{label}</strong><small>{hint}</small>
            </button>
          ))}
        </div>
        {confirmVis && (
          <div className="mv-confirm" role="alertdialog" aria-label="Confirm sharing">
            <p>{confirmVis.msg}</p>
            <button className="btn small primary" onClick={async () => { if (await save({ visibility: confirmVis.v, confirm: true }, "Sharing turned on")) setVisibility(confirmVis.v); setConfirmVis(null); }}>Confirm</button>
            <button className="btn small ghost" onClick={() => setConfirmVis(null)}>Cancel</button>
          </div>
        )}
        {visibility === "public" && (
          <label className="mv-check"><input type="checkbox" checked={allowIndex} onChange={async (e) => { const v = e.target.checked; if (await save({ allowIndex: v }, v ? "Search engines may index /u" : "Search engines asked not to index /u")) setAllowIndex(v); }} /> Let search engines index my public profile (off: they're asked not to)</label>
        )}
        {visibility !== "private" && <p className="hint">Public address: <code>/u</code>{visibility === "unlisted" ? " (off while unlisted)" : ""}</p>}
      </section>

      <section className="panel pe-block" aria-labelledby="pe-links">
        <h2 id="pe-links">Unlisted links</h2>
        <p className="hint">Each link is separate and can be revoked instantly. Links work only while the profile is unlisted or public. Only a fingerprint of each link is stored, so it can be shown to you once.</p>
        <form className="jr-inline-add" onSubmit={async (e) => {
          e.preventDefault();
          try {
            const r = await eco<{ link: ProfileLinkView; path: string }>("profile.link.create", { label: newLabel });
            setFresh({ id: r.link.id, url: `${location.origin}${r.path}` });
            setLinks(await eco("profile.links", {}));
            setNewLabel("");
          } catch (err) { toast.push("error", (err as Error).message); }
        }}>
          <input value={newLabel} onChange={(e) => setNewLabel(e.target.value)} maxLength={80} placeholder="Label, e.g. “For Sam”" aria-label="Link label" />
          <button className="btn small">Create link</button>
        </form>
        {fresh && (
          <div className="mv-confirm pe-fresh">
            <p>Copy this link now — it won't be shown again.</p>
            <input readOnly value={fresh.url} aria-label="New link" onFocus={(e) => e.target.select()} />
            <button className="btn small" onClick={() => navigator.clipboard?.writeText(fresh.url).then(() => toast.push("ok", "Link copied"), () => undefined)}>Copy</button>
            <button className="btn small ghost" onClick={() => setFresh(null)}>Done</button>
          </div>
        )}
        {links.length > 0 && (
          <ul className="pe-links">
            {links.map((l) => (
              <li key={l.id} className={l.revokedAt ? "revoked" : ""}>
                <div><strong>{l.label || "Unlabelled link"}</strong><small className="hint"> · created {l.createdAt.slice(0, 10)}{l.lastViewedAt ? ` · last opened ${l.lastViewedAt.slice(0, 10)}` : " · not opened yet"}{l.revokedAt ? ` · revoked ${l.revokedAt.slice(0, 10)}` : ""}</small></div>
                {!l.revokedAt && <button className="btn small danger" onClick={async () => { try { setLinks(await eco("profile.link.revoke", { id: l.id })); toast.push("ok", "Link revoked — it stopped working now"); } catch (e) { toast.push("error", (e as Error).message); } }}>Revoke</button>}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel pe-block" aria-labelledby="pe-id">
        <h2 id="pe-id">Identity</h2>
        <label className="mv-field"><span className="mv-label">Display name</span><input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} onBlur={() => name !== profile.displayName && save({ displayName: name })} /></label>
        <label className="mv-field"><span className="mv-label">Bio</span><textarea rows={3} value={bio} maxLength={1000} onChange={(e) => setBio(e.target.value)} onBlur={() => bio !== profile.bio && save({ bio })} /></label>
        <div className="pe-art">
          {(["avatar", "banner"] as const).map((w) => {
            const url = w === "avatar" ? avatar : banner;
            return (
              <div key={w} className={`pe-art-slot pe-slot-${w}`}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {url ? <img src={url} alt="" /> : <span className="pe-art-empty" aria-hidden="true">{w === "avatar" ? "☺" : "▭"}</span>}
                <label className="btn small">{url ? "Replace" : "Upload"} {w}<input type="file" hidden accept="image/jpeg,image/png,image/webp,image/gif,image/avif" onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f, w); e.target.value = ""; }} /></label>
                {url && <button className="btn small ghost" onClick={async () => { if (await save(w === "avatar" ? { avatarUrl: null } : { bannerUrl: null }, "Removed")) { if (w === "avatar") setAvatar(null); else setBanner(null); } }}>Remove</button>}
              </div>
            );
          })}
        </div>
        <fieldset className="mv-field">
          <legend className="mv-label">Accent</legend>
          <div className="pe-accents" role="radiogroup" aria-label="Accent colour">
            {accents.map((a) => (
              <button key={a.key} type="button" role="radio" aria-checked={accent === a.key} aria-label={a.label} title={a.label} className="pe-swatch" style={{ background: a.hex }}
                onClick={async () => { setAccent(a.key); await save({ accent: a.key }, `Accent: ${a.label}`); }} />
            ))}
          </div>
        </fieldset>
      </section>

      <section className="panel pe-block" aria-labelledby="pe-sections">
        <h2 id="pe-sections">Sections</h2>
        <p className="hint">Order them with the arrows, switch them on or off, and choose what each one features. Nothing is shown unless you pick it.</p>
        <ol className="pe-sections">
          {sections.map((s, k) => {
            const ent = entities[s.key];
            const cands = candidates[s.key] ?? [];
            const mine = picked[s.key] ?? [];
            return (
              <li key={s.key} className={s.visible ? "on" : ""}>
                <div className="pe-sec-row">
                  <div className="pe-sec-move">
                    <button type="button" className="btn small ghost" aria-label={`Move ${labels[s.key]} up`} disabled={k === 0 || busy} onClick={() => move(k, -1)}>↑</button>
                    <button type="button" className="btn small ghost" aria-label={`Move ${labels[s.key]} down`} disabled={k === sections.length - 1 || busy} onClick={() => move(k, 1)}>↓</button>
                  </div>
                  <div className="pe-sec-name">
                    <strong>{labels[s.key]}</strong>
                    <small className="hint">{ent ? `${mine.length} chosen` : s.key === "stats" ? "Counts from your library" : s.key === "dna" ? "A short summary of your Taste DNA" : "Your latest completed titles, with month and year"}</small>
                  </div>
                  {ent && <button type="button" className="btn small" aria-expanded={open === s.key} onClick={() => setOpen(open === s.key ? null : s.key)}>Choose…</button>}
                  <label className="pe-switch"><input type="checkbox" checked={s.visible} onChange={() => toggle(k)} /><span>{s.visible ? "Shown" : "Hidden"}</span></label>
                </div>
                {open === s.key && ent && (
                  <div className="pe-picker">
                    {cands.length === 0 ? <p className="hint">Nothing to choose from yet.</p> : (
                      <ul>
                        {cands.map((c) => {
                          const on = mine.includes(c.id);
                          return (
                            <li key={c.id}>
                              <label className={`mv-check${c.disabled ? " disabled" : ""}`} title={c.disabled}>
                                <input type="checkbox" checked={on} disabled={Boolean(c.disabled) && !on} onChange={() => savePicks(s.key, on ? mine.filter((x) => x !== c.id) : [...mine, c.id].slice(0, 24))} />
                                <span>{c.label}{c.sub && <small className="hint"> · {c.sub}</small>}{c.disabled && <small className="hint"> · {c.disabled}</small>}</span>
                              </label>
                              {on && (
                                <span className="pe-pick-move">
                                  <button type="button" className="btn small ghost" aria-label={`Move ${c.label} earlier`} onClick={() => { const i = mine.indexOf(c.id); if (i > 0) { const n = [...mine]; [n[i - 1], n[i]] = [n[i], n[i - 1]]; void savePicks(s.key, n); } }}>↑</button>
                                </span>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      </section>
    </div>
  );
}
