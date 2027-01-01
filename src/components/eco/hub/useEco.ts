"use client";
import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import { eco } from "@/lib/client/eco";
import { useToast } from "../../Toasts";

type Undo<T> = (result: T) => { action: string; args: unknown; label?: string } | null;

/**
 * Run an ecosystem action: busy state, a toast, a refresh of the server-rendered page, and an
 * optional Undo button that replays exactly what the action returned as "before".
 */
export function useEco() {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = useCallback(
    async <T,>(action: string, args: unknown, opts: { ok?: string | ((r: T) => string); undo?: Undo<T>; quiet?: boolean } = {}): Promise<T | undefined> => {
      setBusy(true);
      try {
        const r = await eco<T>(action, args);
        // Any exact delete returns a server-side undo token: offer Undo for it automatically.
        const token = (r as { undoToken?: string | null } | null)?.undoToken;
        const undo = opts.undo?.(r) ?? (token ? { action: "undo", args: { token } } : null);
        const text = typeof opts.ok === "function" ? opts.ok(r) : opts.ok;
        if (text || undo)
          toast.push(
            "ok",
            text ?? "Saved.",
            undo
              ? {
                  label: undo.label ?? "Undo",
                  run: () => {
                    eco(undo.action, undo.args)
                      .then(() => {
                        toast.push("info", "Undone.");
                        router.refresh();
                      })
                      .catch((e) => toast.push("error", `Couldn't undo: ${(e as Error).message}`));
                  },
                }
              : undefined,
          );
        router.refresh();
        return r;
      } catch (e) {
        toast.push("error", (e as Error).message);
        return undefined;
      } finally {
        setBusy(false);
      }
    },
    [router, toast],
  );
  return { busy, run };
}

export const fmtMinutes = (min: number | null | undefined) => {
  if (min == null) return "—";
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return h ? `${h} h ${m ? `${m} min` : ""}`.trim() : `${m} min`;
};
