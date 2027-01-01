"use client";
import { useRouter } from "next/navigation";
import { eco } from "@/lib/client/eco";
import { useAction } from "@/components/useAction";
import { useToast } from "@/components/Toasts";

/** The per-title "I finished this" spoiler setting (undoable; writes no watch history). */
export function TreatFinishedButton({ mediaId, on }: { mediaId: number; on: boolean }) {
  const { busy, run } = useAction();
  const toast = useToast();
  const router = useRouter();
  const flip = async (next: boolean) => {
    const r = await run(() => eco("ux.spoiler.treatFinished", { mediaId, on: next }));
    if (!r) return;
    router.refresh();
    toast.push("ok", next ? "Every released part now counts as seen for spoilers." : "Back to your episode marks for spoilers.", {
      label: "Undo",
      run: async () => {
        await eco("ux.spoiler.treatFinished", { mediaId, on: !next });
        router.refresh();
      },
    });
  };
  return on ? (
    <button type="button" className="btn small ghost" disabled={busy} onClick={() => flip(false)}>Use my episode marks instead</button>
  ) : (
    <button type="button" className="btn small" disabled={busy} onClick={() => flip(true)}>I finished this: treat all as seen</button>
  );
}
