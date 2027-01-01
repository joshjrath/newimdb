import { getDb } from "@/lib/db";
import { llmStatus, routingRequest, LLM_PROVIDERS } from "@/lib/intel/assistant/llm";
import { getAssistantSettings } from "@/lib/intel/assistant/settings";
import { AssistantSettingsForm } from "./AssistantSettingsForm";

/** Settings → Assistant. Server part: reads status (never the key) and passes it to the form. */
export function AssistantSettings() {
  const db = getDb();
  const s = getAssistantSettings(db);
  const llm = llmStatus(db);
  const example = routingRequest("What should I watch tonight?", ["tonight", "stats", "…"] as never);
  return (
    <AssistantSettingsForm
      initial={s}
      configured={llm.state === "on" || llm.reason === "no-consent"}
      provider={llm.provider}
      providers={[...LLM_PROVIDERS]}
      example={JSON.stringify(example, null, 2)}
    />
  );
}
