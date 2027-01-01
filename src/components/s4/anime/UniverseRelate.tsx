"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { eco } from "@/lib/client/eco";
import { useToast } from "@/components/Toasts";

/** Connect two titles of the universe (any relation type, including companion / alternate timeline / your own link). */
export function UniverseRelate({ franchiseId, members, relations }: { franchiseId: number; members: { id: number; title: string }[]; relations: { k: string; label: string }[] }) {
  const router = useRouter();
  const toast = useToast();
  const [f, setF] = useState({ from: "", relation: "sequel", to: "", note: "" });
  const [q, setQ] = useState("");
  const [found, setFound] = useState<{ id: number; title: string; type: string; year: number | null }[]>([]);
  if (members.length < 1) return null;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await eco("universe.relate", { fromId: Number(f.from), toId: Number(f.to), relation: f.relation, note: f.note || undefined });
      toast.push("ok", "Connection saved.");
      setF({ ...f, to: "", note: "" });
      router.refresh();
    } catch (err) {
      toast.push("error", (err as Error).message);
    }
  };
  const search = async (v: string) => {
    setQ(v);
    if (v.trim().length < 2) return setFound([]);
    try {
      setFound(await eco("universe.candidates", { franchiseId, q: v }));
    } catch {
      setFound([]);
    }
  };
  const targets = [...members, ...found.filter((x) => !members.some((m) => m.id === x.id)).map((x) => ({ id: x.id, title: `${x.title} (${x.type}${x.year ? `, ${x.year}` : ""}) — not in this universe` }))];
  return (
    <details className="an-details">
      <summary>Connect titles</summary>
      <form className="an-form" onSubmit={submit} aria-label="Connect two titles">
        <label>Title
          <select required value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })}>
            <option value="">Choose…</option>
            {members.map((m) => <option key={m.id} value={m.id}>{m.title}</option>)}
          </select>
        </label>
        <label>has
          <select value={f.relation} onChange={(e) => setF({ ...f, relation: e.target.value })}>
            {relations.map((r) => <option key={r.k} value={r.k}>{r.label.toLowerCase()}</option>)}
          </select>
        </label>
        <label>Find another title<input value={q} onChange={(e) => void search(e.target.value)} placeholder="Search your library" /></label>
        <label>Other title
          <select required value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })}>
            <option value="">Choose…</option>
            {targets.filter((m) => String(m.id) !== f.from).map((m) => <option key={m.id} value={m.id}>{m.title}</option>)}
          </select>
        </label>
        <label>Note<input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} maxLength={500} /></label>
        <button className="btn" type="submit">Connect</button>
      </form>
      <p className="hint">Read it as “Title → has sequel → Other title”. Connections never merge titles.</p>
    </details>
  );
}
