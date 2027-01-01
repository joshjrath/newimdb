"use client";
import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/client/api";
import { eco } from "@/lib/client/eco";
import { useToast } from "@/components/Toasts";

export type NextUpTarget = { kind: "episode"; mediaId: number; episodeId: number; label: string } | { kind: "unit"; mediaId: number; unitId: number; label: string };

/**
 * Title page primary action: one tap marks the next episode watched (or next chapter/issue read),
 * with Undo on the toast. Uses the same endpoints as Home's Continue cards.
 */
export function NextUp({ target, title, compact = false }: { target: NextUpTarget; title: string; compact?: boolean }) {
  const toast = useToast();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const verb = target.kind === "episode" ? "Watched" : "Read";
  const mark = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (target.kind === "episode") {
        await api(`/api/media/${target.mediaId}/episodes/${target.episodeId}`, { method: "PATCH", body: { state: "watched" } });
        setDone(target.label);
        toast.push("ok", `${title} ${target.label} watched.`, {
          label: "Undo",
          run: async () => {
            await api(`/api/media/${target.mediaId}/episodes/${target.episodeId}`, { method: "PATCH", body: { state: "unwatched" } });
            setDone(null);
            router.refresh();
          },
        });
      } else {
        const r = (await eco("units.mark", { ids: [target.unitId], patch: { state: "read" } })) as { before: unknown[] };
        setDone(target.label);
        toast.push("ok", `${title} ${target.label} read.`, {
          label: "Undo",
          run: async () => {
            await eco("units.restore", { before: r.before });
            setDone(null);
            router.refresh();
          },
        });
      }
      router.refresh();
    } catch (e) {
      toast.push("error", `Not saved: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={compact ? "ux-nextup compact" : "ux-nextup"}>
      {done ? (
        <span className="ux-nextup-done" role="status">✓ {done} {target.kind === "episode" ? "watched" : "read"}</span>
      ) : (
        <button type="button" className="btn primary ux-nextup-btn" onClick={mark} disabled={busy} aria-label={`Mark ${target.label} ${target.kind === "episode" ? "watched" : "read"}`}>
          ✓ {verb} {target.label}
        </button>
      )}
      {!compact && <Link className="btn ghost small" href={target.kind === "episode" ? "#episodes" : "#chapters"}>{target.kind === "episode" ? "All episodes" : "All chapters"}</Link>}
    </div>
  );
}
