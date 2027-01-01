"use client";
import { createContext, useCallback, useContext, useRef, useState } from "react";

/** An optional button on the toast, e.g. Undo. */
type ToastAction = { label: string; run: () => void };
type Toast = { id: number; kind: "ok" | "error" | "info"; text: string; action?: ToastAction; leaving?: boolean };
const Ctx = createContext<{ push: (kind: Toast["kind"], text: string, action?: ToastAction) => void }>({ push: () => {} });

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const n = useRef(0);
  // slide out (the way it came in), then go
  const dismiss = useCallback((id: number) => {
    setToasts((t) => t.map((x) => (x.id === id ? { ...x, leaving: true } : x)));
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 250);
  }, []);
  const push = useCallback((kind: Toast["kind"], text: string, action?: ToastAction) => {
    const id = ++n.current;
    // A repeat of the same message (e.g. "Result saved." for each pick in a bracket) replaces the earlier one
    // instead of stacking: on a phone a stack of identical toasts covers what you're tapping.
    setToasts((t) => [...t.filter((x) => action || x.action || x.kind !== kind || x.text !== text).slice(-3), { id, kind, text, action }]);
    // Errors stay until dismissed so they can't be missed; one with a button stays a little longer.
    if (kind !== "error") setTimeout(() => dismiss(id), action ? 8000 : 3500);
  }, [dismiss]);
  return (
    <Ctx.Provider value={{ push }}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}${t.leaving ? " leaving" : ""}`} role={t.kind === "error" ? "alert" : undefined}>
            <span>{t.text}</span>
            {t.action && (
              <button
                className="toast-action"
                onClick={() => {
                  t.action!.run();
                  dismiss(t.id);
                }}
              >
                {t.action.label}
              </button>
            )}
            <button aria-label="Dismiss" onClick={() => dismiss(t.id)}>×</button>
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}

export const useToast = () => useContext(Ctx);
