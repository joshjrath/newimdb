import Link from "next/link";

/**
 * Entry point to the Assistant from other screens (assistant area). STUB: a plain link until the
 * Assistant is built. `context` tells the Assistant where you asked from.
 */
export function AskBox({ context, compact }: { context: { kind: "home" | "title" | "queue" | "calendar" | "insights" | "together"; mediaId?: number; spaceId?: number }; compact?: boolean }) {
  const q = new URLSearchParams({ from: context.kind, ...(context.mediaId ? { mediaId: String(context.mediaId) } : {}), ...(context.spaceId ? { spaceId: String(context.spaceId) } : {}) });
  return (
    <Link className={`btn small ghost ask-box${compact ? " compact" : ""}`} href={`/assistant?${q}`}>
      Ask
    </Link>
  );
}
