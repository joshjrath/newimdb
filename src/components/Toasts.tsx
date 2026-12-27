"use client";
import { createContext, useCallback, useContext, useRef, useState } from "react";

/** An optional button on the toast, e.g. Undo. */
type ToastAction = { label: string; run: () => void };
type Toast = { id: number; kind: "ok" | "error" | "info"; text: string; action?: ToastAction };
const Ctx = createContext<{ push: (kind: Toast["kind"], text: string, action?: ToastAction) => void }>({ push: () => {} });

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const n = useRef(0);
  const push = useCallback((kind: Toast["kind"], text: string, action?: ToastAction) => {
    const id = ++n.current;
    setToasts((t) => [...t.slice(-3), { id, kind, text, action }]);
    // Errors stay until dismissed so they can't be missed; one with a button stays a little longer.
    if (kind !== "error") setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), action ? 8000 : 3500);
  }, []);
  return (
    <Ctx.Provider value={{ push }}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`} role={t.kind === "error" ? "alert" : undefined}>
            <span>{t.text}</span>
            {t.action && (
              <button
                className="toast-action"
                onClick={() => {
                  t.action!.run();
                  setToasts((x) => x.filter((y) => y.id !== t.id));
                }}
              >
                {t.action.label}
              </button>
            )}
            <button aria-label="Dismiss" onClick={() => setToasts((x) => x.filter((y) => y.id !== t.id))}>×</button>
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}

export const useToast = () => useContext(Ctx);
