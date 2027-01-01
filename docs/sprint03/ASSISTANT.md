# Sprint 03 §2: the native Assistant

The Assistant answers questions about **your own library**. It works without any AI service:
a deterministic local engine reads your records and returns typed answers. The same question
over the same library always gives the same answer.

## How a question is answered

1. **Parse** (`src/lib/intel/assistant/parse.ts`). Word patterns pick one of the known intents.
   The parser also extracts:
   - kinds (films, anime, games…);
   - a time budget ("2 hours", "90min", "an hour and a half");
   - a date range ("last year", "this month", "in 2024");
   - titles from your library, matched on whole words, longest match first;
   - people from your "watched with" list.

   On a title page, "this" means that title.
2. **Answer** (`answers.ts`). One handler per intent queries the shared analytics ledger, the
   library tables, and the planner, recommendations, DNA and services contracts when they have
   data. Each handler returns:
   - `text`: the direct answer. Facts only, shown as **From your records**.
   - `interpretation`: a judgement such as a pick or a comparison, shown as *Interpretation*.
   - `cards`: library titles with artwork and a link. Each card carries `reasons`, the evidence
     from your records.
   - `stats`: each figure labelled by how it's known (count, recorded, estimated or rating).
   - `evidence`, `links` and `followUps`.
   - `offers`: changes the Assistant could propose. Showing one does nothing.
   - `state`:
     - `ok`;
     - `insufficient`: says what's missing;
     - `empty`;
     - `unknown`: "I can't answer that from your records", with suggestions.
3. **Spoiler Shield.** The shield covers every answer:
   - Characters whose first appearance is beyond your frontier are removed, and the answer says
     how many were hidden.
   - Episodes appear only as codes (S1 E11); episode titles and overviews are never included.

### Intents

| Intent | Example |
|---|---|
| tonight | What should I watch tonight? |
| together | What should I watch with Robin? / …together? |
| closest-to-finish | Which anime am I closest to finishing? |
| abandoned | Which games have I abandoned the longest? |
| finish-within | What can I finish in 2 hours? |
| trip | Build me something for a flight |
| favorites | What were my favourite movies last year? |
| top-characters | Who are my top characters? |
| genres-enjoyed | What genres do I genuinely enjoy? |
| franchises-revisit | Which franchises should I revisit? |
| before-release | What should I watch before the new … ? |
| subscription-value | Are my subscriptions worth it? |
| taste-change | How has my taste changed? |
| priorities | What are my priorities this month? |
| decide | Decide between A, B or C |
| never-rated | What have I watched but never rated? |
| stats | How many films did I watch this year? |
| title-lookup | What did I think of …? / Where am I in this? |
| similar | What's similar to … in my library? |

Honesty rules built into the handlers:

- **Durations.** Film and episode lengths use the stored runtime, or a typical length labelled
  "typical". Games, books, manga and comics count only when you've recorded your own estimate.
  Titles with no known length are left out and counted, never guessed.
- **Enjoyment is not frequency.** Genre enjoyment compares average ratings against your own
  average, needs at least 3 rated titles per genre, and shows sample size and confidence.
- **Together** uses only shared spaces and titles you marked as watched with someone. It never
  infers another person's taste.
- **Services** show recorded costs per currency. Cost per hour appears only where logged time
  exists. The Assistant never offers to cancel or renew.

## Proposed changes

`proposals.ts` allows exactly three additive actions:

- `queue.add`: add or move a title in your queue;
- `plan.create`: add a calendar plan;
- `list.add`: add titles to a manual list.

The flow for any of them:

1. **`assistant.propose`** stores an exact, line-by-line preview in `assistant_proposal`. Nothing
   in your library changes.
2. **`assistant.apply {token, confirm: true}`** applies it.
   - Without `confirm: true` the request is rejected.
   - The preview is recomputed first. If your library changed since it was shown, nothing is
     applied and you're asked to review again.
   - It is idempotent: applying the same token again returns the first result.
   - Proposals expire after 24 hours.
3. **`assistant.undo {token}`** reverses exactly what was applied.
   - It removes the queue entry, or puts it back in its previous lane and position.
   - It deletes the plan, but refuses if you've edited the plan since.
   - It removes only the list items the proposal added.
   - It is idempotent.
4. **`assistant.decline`** discards a pending proposal.

Anything else is refused:

- delete;
- rate;
- mark progress;
- buy;
- renew;
- cancel.

The action schemas are strict, so extra fields can't add other changes. Typed requests such as
"Delete X", "Rate X 5 stars" or "Cancel my subscription" get a plain refusal.

## Optional external model (off by default)

`llm.ts` stays off unless both of these are true:

- The server has `ASSISTANT_LLM_PROVIDER` (`anthropic` or `openai-compatible`) and
  `ASSISTANT_LLM_API_KEY` set as environment variables. The key is never stored in the database
  or in backups. `ASSISTANT_LLM_MODEL` and `ASSISTANT_LLM_URL` are optional.
- You switched on consent in **Settings → Assistant**.

Even when it's on, the model only **routes**:

- It is asked only about questions the local parser couldn't place.
- It receives the question text, passed as quoted data, and the fixed list of intent names.
  Nothing from your library is sent.
- Its reply must be exactly one known intent, or it's discarded.
- The answer is still computed locally, so the model can't introduce invented facts or run SQL.
- Errors and timeouts fall back to the local answer.
- Routed answers are labelled "routed by external model".

The Settings panel shows exactly what would be sent. The /assistant page shows whether the
external model is on or off.

## Settings

Settings are stored in `app_setting` under `assistant.*` keys. No migration was needed.

| Key | Default | Meaning |
|---|---|---|
| `assistant.llmConsent` | false | Consent to the external router (it also needs server configuration). |
| `assistant.keepConversation` | false | Keep the conversation across reloads, in this browser tab's sessionStorage only. |

## UI

- **`/assistant`**:
  - conversation with answer cards;
  - retrieved facts and interpretation marked separately;
  - stats, collapsible evidence and follow-up chips;
  - a confirmation sheet with the exact preview, then a toast with Undo;
  - a privacy note that includes the external model status;
  - works on phone, tablet and desktop (the composer stays above the mobile tab bar; the sheet
    becomes a bottom sheet on phones).
- **Command palette** (⌘K): an "Ask the Assistant: …" row. It comes first when the text reads
  like a question.
- **`AskBox`**: an Ask entry with prefilled questions for each context (title, home, queue,
  insights, together, calendar). Compact mode is a popover. It passes `from`, `mediaId` and
  `spaceId` to /assistant.
- **Settings → Assistant**: the panel described in [Settings](#settings).

## Files

- `src/lib/intel/assistant/`:
  - `types.ts`, `parse.ts`, `library.ts`, `answers.ts`, `index.ts`: the local engine;
  - `proposals.ts`, `settings.ts`, `llm.ts`, `suggest.ts`.
- `src/lib/intel/actions/assistant.ts`: the `assistant.*` actions.
- `src/app/api/assistant/ask/route.ts`: the owner-only, read-only ask endpoint.
- `src/app/assistant/page.tsx` and `src/components/intel/assistant/*`.
- `src/app/intel-assistant.css`.
- Tests:
  - `tests/assistant.test.ts`: intents, grounding, insufficient data, spoilers, determinism;
  - `tests/assistantActions.test.ts`: confirmation, idempotency, undo, forbidden actions, the
    external model off by default;
  - `e2e/assistant.test.mjs`: end to end against a production build (needs `npm run build`).

## Known limits

- The parser is pattern-based, English only. Phrasings it doesn't know get the honest "can't
  answer" reply with suggestions.
- "Tonight", "decide", "genres" and "priorities" use the planner, recommendations and DNA
  modules when those return data, and fall back to transparent local signals otherwise.
- The undo for an applied proposal is available from the answer's toast and through
  `assistant.undo`. There is no proposal history page.
