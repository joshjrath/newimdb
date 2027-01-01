"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { eco } from "@/lib/client/eco";
import { useAction } from "@/components/useAction";

/** Write a reflection on how your opinion of a title changed (your words; stored privately). */
export function ReflectionForm({ titles }: { titles: { id: number; title: string }[] }) {
  const router = useRouter();
  const { busy, run } = useAction();
  const [mediaId, setMediaId] = useState<number | "">(titles[0]?.id ?? "");
  const [body, setBody] = useState("");
  if (!titles.length) return null;
  return (
    <form
      className="tm-reflect"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!mediaId || !body.trim()) return;
        const r = await run(() => eco("history.reflectionAdd", { mediaId, body: body.trim() }), { ok: "Reflection saved." });
        if (r) {
          setBody("");
          router.refresh();
        }
      }}
    >
      <label>
        Title
        <select value={mediaId} onChange={(e) => setMediaId(Number(e.target.value))}>
          {titles.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
        </select>
      </label>
      <label>
        Reflection
        <textarea value={body} onChange={(e) => setBody(e.target.value)} maxLength={10000} rows={3} placeholder="How has your view of it changed, and why?" />
      </label>
      <button className="btn small" type="submit" disabled={busy || !body.trim()}>Save reflection</button>
    </form>
  );
}

export function ReflectionDelete({ id }: { id: number }) {
  const router = useRouter();
  const { busy, run } = useAction();
  return (
    <button
      type="button"
      className="btn small ghost"
      disabled={busy}
      onClick={async () => {
        if (!window.confirm("Remove this reflection?")) return;
        const r = await run(() => eco("history.reflectionDelete", { id }), { ok: "Reflection removed." });
        if (r) router.refresh();
      }}
    >
      Remove
    </button>
  );
}
