"use client";
import { useRouter } from "next/navigation";
import { eco } from "@/lib/client/eco";
import { useAction } from "@/components/useAction";

/** Take this month's snapshot now (only ever the current month; a second press does nothing). */
export function SnapshotButton() {
  const router = useRouter();
  const { busy, run } = useAction();
  return (
    <button
      type="button"
      className="btn small ghost"
      disabled={busy}
      onClick={async () => {
        const r = await run(() => eco<{ taken: boolean; reason: string }>("history.snapshotNow", {}), { ok: (x) => (x.taken ? "Snapshot taken for this month." : `No new snapshot: ${x.reason}.`) });
        if (r) router.refresh();
      }}
    >
      Take this month&apos;s snapshot
    </button>
  );
}
