import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { getDb } from "@/lib/db";
import { llmStatus } from "@/lib/intel/assistant/llm";
import { getAssistantSettings } from "@/lib/intel/assistant/settings";
import { suggestionsFor, type AskFrom } from "@/lib/intel/assistant/suggest";
import { Conversation } from "@/components/intel/assistant/Conversation";

export const metadata = { title: "Assistant" };

const FROM = new Set<AskFrom>(["home", "title", "queue", "calendar", "insights", "together", "palette", "page"]);
const posInt = (v: string | string[] | undefined) => {
  const n = Number(Array.isArray(v) ? v[0] : v);
  return Number.isInteger(n) && n > 0 ? n : undefined;
};

export default async function AssistantPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireOwnerPage("/assistant");
  const sp = await searchParams;
  const from = FROM.has(sp.from as AskFrom) ? (sp.from as AskFrom) : "page";
  const mediaId = posInt(sp.mediaId);
  const spaceId = posInt(sp.spaceId);
  const q = typeof sp.q === "string" ? sp.q.slice(0, 500) : "";
  const db = getDb();
  const title = mediaId ? ((db.prepare(`SELECT title FROM media WHERE id = ?`).get(mediaId) as { title: string } | undefined)?.title ?? null) : null;
  const llm = llmStatus(db);
  const settings = getAssistantSettings(db);
  return (
    <Shell active="assistant">
      <header className="page-head">
        <div>
          <h1>Assistant</h1>
          <p className="sub">Ask about your own library. Answers come from your records; nothing changes unless you confirm a preview.</p>
        </div>
      </header>
      <Conversation
        context={{ from, mediaId: title ? mediaId : undefined, spaceId }}
        contextTitle={title}
        suggestions={suggestionsFor(from, title)}
        initialQuestion={q}
        llm={llm.state === "on" ? { on: true, label: `External router enabled (${llm.provider}): consulted only for questions the local engine can't place; answers are always computed locally` } : { on: false, label: llm.reason === "no-consent" ? "External model configured but off (no consent)" : "Local only · no external model" }}
        keepConversation={settings.keepConversation}
      />
    </Shell>
  );
}
