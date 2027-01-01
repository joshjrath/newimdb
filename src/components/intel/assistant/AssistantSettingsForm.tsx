"use client";

import { useState } from "react";
import { eco } from "@/lib/client/eco";
import type { AssistantSettings } from "@/lib/intel/assistant/settings";

export function AssistantSettingsForm({ initial, configured, provider, providers, example }: { initial: AssistantSettings; configured: boolean; provider: string | null; providers: string[]; example: string }) {
  const [s, setS] = useState(initial);
  const [msg, setMsg] = useState<string | null>(null);
  const save = async (patch: Partial<AssistantSettings>) => {
    const prev = s;
    setS({ ...s, ...patch });
    try {
      const r = await eco<{ settings: AssistantSettings }>("assistant.settings", patch);
      setS(r.settings);
      setMsg("Saved.");
    } catch (e) {
      setS(prev);
      setMsg((e as Error).message);
    }
  };
  const on = configured && s.llmConsent;
  return (
    <section className="panel as-settings" id="assistant" aria-labelledby="as-set-h">
      <header>
        <h2 id="as-set-h">Assistant</h2>
        <span className="hint">{on ? `External router on (${provider})` : "Local only: no external model"}</span>
      </header>
      <p className="muted">
        The Assistant answers from your records on this server, without any AI service. Answers are the same every time for the same library, and it can only suggest adding to your queue, a plan or a list, always with a preview you confirm.
      </p>
      <label className="check">
        <input type="checkbox" checked={s.keepConversation} onChange={(e) => save({ keepConversation: e.target.checked })} />
        Keep the conversation when I reload the page (this browser tab only)
      </label>
      <div className="as-llm-box">
        <h3>Optional external model</h3>
        {!configured ? (
          <p className="hint">
            Off. Not configured on this server. An administrator can set <code>ASSISTANT_LLM_PROVIDER</code> ({providers.join(" or ")}) and <code>ASSISTANT_LLM_API_KEY</code> as server environment variables; the key is never stored in the database or in backups.
          </p>
        ) : (
          <>
            <p className="hint">
              Configured ({provider}). Even when on, the model is only asked which kind of question you typed: it receives your question text and a fixed list of kinds, nothing from your library. Its reply must be one of those kinds or it&apos;s ignored. Answers are always computed locally, so it can&apos;t add invented facts.
            </p>
            <label className="check">
              <input type="checkbox" checked={s.llmConsent} onChange={(e) => save({ llmConsent: e.target.checked })} />
              I agree to send the text of questions the local engine can&apos;t place to {provider}
            </label>
          </>
        )}
        <details>
          <summary className="hint">Exactly what would be sent</summary>
          <pre className="as-example">{example}</pre>
        </details>
      </div>
      {msg && (
        <p className="hint" role="status">
          {msg}
        </p>
      )}
    </section>
  );
}
