"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/lib/client/api";
import { useToast } from "../Toasts";

export function TitleActions({ id, title, into, intoTitle }: { id: number; title: string; into: number | null; intoTitle: string | null }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [gone, setGone] = useState(false);
  const add = async () => {
    setBusy(true);
    try {
      const r = await api<{ href: string; folded: boolean }>(`/api/discover/${id}/add${into ? `?into=${into}` : ""}`, { method: "POST" });
      toast.push("ok", r.folded ? `Added to ${intoTitle} as the next part` : `${title} is on your Plan to watch`);
      router.refresh();
    } catch (e) {
      toast.push("error", (e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const dismiss = async () => {
    await api(`/api/discover/${id}/dismiss`, { method: gone ? "DELETE" : "POST" });
    setGone(!gone);
    toast.push("info", gone ? `${title} can be suggested again` : `Won't suggest ${title} again`);
  };
  return (
    <div className="toolbar">
      <button type="button" className="btn primary" onClick={add} disabled={busy}>{busy ? "Adding…" : into ? `+ Add to ${intoTitle}` : "+ Plan to watch"}</button>
      <button type="button" className="btn" onClick={dismiss}>{gone ? "Undo: not for me" : "Not for me"}</button>
    </div>
  );
}
