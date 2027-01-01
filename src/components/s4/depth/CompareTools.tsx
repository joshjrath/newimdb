"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { eco } from "@/lib/client/eco";
import { useAction } from "@/components/useAction";
import { useToast } from "@/components/Toasts";
import type { SavedComparison } from "@/lib/s4/depth/compare";
import { SubjectPicker } from "./ui";

/** Add subjects (titles or characters) to the comparison; the URL is the source of truth. */
export function CompareAdd({ current }: { current: string }) {
  const router = useRouter();
  const parts = current ? current.split(",") : [];
  return (
    <div className="panel dp-section">
      <h2>Add to the comparison</h2>
      {parts.length >= 6 ? <p className="muted">Up to six at a time.</p> : (
        <SubjectPicker subjects={["media", "character"]} onPick={(s) => {
          const key = `${s.subject}:${s.id}`;
          if (!parts.includes(key)) router.push(`/compare?s=${[...parts, key].join(",")}`);
        }} />
      )}
    </div>
  );
}

export function CompareRemove({ current, k, label }: { current: string; k: string; label: string }) {
  const rest = current.split(",").filter((p) => p !== k).join(",");
  return <Link className="btn ghost small" href={`/compare${rest ? `?s=${rest}` : ""}`} aria-label={`Remove ${label} from the comparison`}>Remove</Link>;
}

export function SaveComparison({ subjects }: { subjects: string }) {
  const [name, setName] = useState("");
  const { busy, run } = useAction();
  const router = useRouter();
  return (
    <form className="dp-inline-form" onSubmit={async (e) => { e.preventDefault(); if (await run(() => eco("compare.save", { name, subjects }), { ok: "Comparison saved." })) (setName(""), router.refresh()); }}>
      <label className="visually-hidden" htmlFor="cmp-name">Name</label>
      <input id="cmp-name" className="input small" value={name} onChange={(e) => setName(e.target.value)} placeholder="Name this comparison" maxLength={80} />
      <button className="btn small" disabled={busy}>Save</button>
    </form>
  );
}

export function SavedList({ saved }: { saved: SavedComparison[] }) {
  const { run } = useAction();
  const toast = useToast();
  const router = useRouter();
  if (!saved.length) return null;
  return (
    <section className="panel dp-section" aria-labelledby="sv-h">
      <h2 id="sv-h">Saved comparisons</h2>
      <ul className="dp-list">
        {saved.map((s) => (
          <li key={s.subjects} className="dp-row">
            <Link href={`/compare?s=${s.subjects}`}><strong>{s.name}</strong></Link>
            <span className="muted dp-small">{s.subjects.split(",").length} items · {s.savedAt.slice(0, 10)}</span>
            <button type="button" className="btn ghost small" onClick={async () => {
              const r = await run(() => eco<{ before: SavedComparison[] }>("compare.remove", { subjects: s.subjects }));
              if (!r) return;
              router.refresh();
              toast.push("ok", `Removed “${s.name}”.`, { label: "Undo", run: () => void eco("compare.restore", { before: r.before }).then(() => router.refresh()) });
            }}>Remove</button>
          </li>
        ))}
      </ul>
    </section>
  );
}
