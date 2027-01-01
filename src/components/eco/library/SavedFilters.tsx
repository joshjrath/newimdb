"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { eco } from "@/lib/client/eco";
import { useToast } from "@/components/Toasts";
import { savedFilterHref } from "./savedFilterHref";

type Saved = { id: number; name: string; scope: string; query: string };

/** Saved library filters as chips. "Save" stores the current filters (and which shelf) under a name. */
export function SavedFilters({ saved, shelf, current }: { saved: Saved[]; shelf: string; current: string }) {
  const router = useRouter();
  const toast = useToast();
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const here = new URLSearchParams(current);
  here.delete("page");
  here.delete("filters");
  const query = [`shelf=${shelf}`, here.toString()].filter(Boolean).join("&");
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await eco("filter.save", { name, scope: "library", query });
      toast.push("ok", `Saved “${name}”.`);
      setNaming(false);
      setName("");
      router.refresh();
    } catch (err) {
      toast.push("error", (err as Error).message);
    }
  };
  const remove = async (f: Saved) => {
    try {
      await eco("filter.delete", { id: f.id });
      toast.push("ok", `Removed “${f.name}”.`, { label: "Undo", run: async () => (await eco("filter.save", { name: f.name, scope: f.scope, query: f.query }), router.refresh()) });
      router.refresh();
    } catch (err) {
      toast.push("error", (err as Error).message);
    }
  };
  return (
    <div className="saved-filters chips" role="group" aria-label="Saved filters">
      <span className="label">Saved</span>
      {saved.map((f) => (
        <span key={f.id} className="chip saved-chip">
          <Link href={savedFilterHref(f.query)}>{f.name}</Link>
          <button type="button" className="saved-x" onClick={() => remove(f)} aria-label={`Delete saved filter ${f.name}`}>×</button>
        </span>
      ))}
      {naming ? (
        <form className="saved-form" onSubmit={save}>
          <label className="visually-hidden" htmlFor="sf-name">Name for these filters</label>
          <input id="sf-name" className="input small" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="Name" autoFocus required />
          <button className="btn small primary">Save</button>
          <button type="button" className="btn small ghost" onClick={() => setNaming(false)}>Cancel</button>
        </form>
      ) : (
        <button type="button" className="chip" onClick={() => setNaming(true)} disabled={!here.toString()} title={here.toString() ? "Save the current filters" : "Pick some filters first"}>
          + Save these filters
        </button>
      )}
    </div>
  );
}
