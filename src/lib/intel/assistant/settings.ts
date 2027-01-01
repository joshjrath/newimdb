import type { DB } from "../../db";
import { nowIso } from "../../db";

/**
 * Assistant preferences, stored in app_setting under "assistant.*" keys. Defaults are the safe
 * choices: no external model, nothing sent anywhere, history kept only in this browser session.
 */
export interface AssistantSettings {
  /** You agreed that question text (and only the routing request) may go to the configured model. */
  llmConsent: boolean;
  /** Keep the conversation when you reload the page (this browser tab only; never on the server). */
  keepConversation: boolean;
}
export const ASSISTANT_DEFAULTS: AssistantSettings = { llmConsent: false, keepConversation: false };
const KEYS = Object.keys(ASSISTANT_DEFAULTS) as (keyof AssistantSettings)[];

export function getAssistantSettings(db: DB): AssistantSettings {
  const out: AssistantSettings = { ...ASSISTANT_DEFAULTS };
  const rows = db.prepare(`SELECT key, value FROM app_setting WHERE key LIKE 'assistant.%'`).all() as { key: string; value: string }[];
  for (const r of rows) {
    const k = r.key.slice("assistant.".length) as keyof AssistantSettings;
    if (!KEYS.includes(k)) continue;
    try {
      const v = JSON.parse(r.value);
      if (typeof v === typeof ASSISTANT_DEFAULTS[k]) (out as unknown as Record<string, unknown>)[k] = v;
    } catch {}
  }
  return out;
}

export function setAssistantSettings(db: DB, patch: Partial<AssistantSettings>): AssistantSettings {
  const up = db.prepare(`INSERT INTO app_setting (key, value, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`);
  db.transaction(() => {
    for (const k of KEYS) if (patch[k] !== undefined && typeof patch[k] === typeof ASSISTANT_DEFAULTS[k]) up.run(`assistant.${k}`, JSON.stringify(patch[k]), nowIso());
  })();
  return getAssistantSettings(db);
}
