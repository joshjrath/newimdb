import { z } from "zod";
import { getDb } from "../../db";
import { def, type Def } from "../../eco/actionKit";
import { apply, cancel, propose, undo } from "../assistant/proposals";
import { setAssistantSettings } from "../assistant/settings";
import { llmStatus } from "../assistant/llm";

/**
 * The Assistant's writes. `propose` stores a preview and changes nothing; `apply` needs the
 * token AND confirm: true; `undo` reverses exactly what `apply` did. Only three additive actions
 * can ever be proposed (see proposals.ts): nothing here can delete, rate, change progress,
 * purchase, renew or cancel.
 */
const token = z.string().min(16).max(64).regex(/^[A-Za-z0-9_-]+$/);
export const ACTIONS_ASSISTANT: Record<string, Def<z.ZodTypeAny>> = {
  "assistant.propose": def(z.object({ action: z.enum(["queue.add", "plan.create", "list.add"]), args: z.record(z.string(), z.unknown()) }), (a) => propose(getDb(), a.action, a.args)),
  "assistant.apply": def(z.object({ token, confirm: z.literal(true) }), (a) => apply(getDb(), a.token, a.confirm)),
  "assistant.decline": def(z.object({ token }), (a) => cancel(getDb(), a.token)),
  "assistant.undo": def(z.object({ token }), (a) => undo(getDb(), a.token)),
  "assistant.settings": def(z.object({ llmConsent: z.boolean().optional(), keepConversation: z.boolean().optional() }).strict(), (a) => ({ settings: setAssistantSettings(getDb(), a), llm: llmStatus(getDb()) })),
};
