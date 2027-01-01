"use client";
import { useCallback, useState } from "react";
import { eco } from "@/lib/client/eco";
import { useToast } from "./Toasts";

/**
 * Busy state plus toasts around an async call. Resolves to the call's result,
 * or undefined after showing the error (the caller's state is left untouched).
 */
export function useAction() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = useCallback(
    async <T,>(fn: () => Promise<T>, opts: { ok?: string | ((r: T) => string); errorPrefix?: string; onUndone?: () => void } = {}): Promise<T | undefined> => {
      setBusy(true);
      try {
        const r = await fn();
        // An exact delete returns a server-side undo token: offer Undo when the caller can refresh afterwards.
        const token = (r as { undoToken?: string | null } | null)?.undoToken;
        const undo = token && opts.onUndone
          ? { label: "Undo", run: () => void eco("undo", { token }).then(() => { toast.push("info", "Undone."); opts.onUndone!(); }).catch((e) => toast.push("error", `Couldn't undo: ${(e as Error).message}`)) }
          : undefined;
        if (opts.ok) toast.push("ok", typeof opts.ok === "function" ? opts.ok(r) : opts.ok, undo);
        return r;
      } catch (e) {
        toast.push("error", `${opts.errorPrefix ?? ""}${(e as Error).message}`);
        return undefined;
      } finally {
        setBusy(false);
      }
    },
    [toast],
  );
  return { busy, run };
}
