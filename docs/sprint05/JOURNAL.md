# Entertainment Journal (Sprint 05)

Route: `/journal` (list), `/journal/new` (editor; prefill with `?media=ID&character=ID&moment=ID&franchise=ID&prompt=KEY`),
`/journal/<id>` (entry), `/journal/<id>?edit=1` (editor). Owner-only.

## What it is, and how it differs from its neighbours

| Place | Holds |
|---|---|
| Moments | One memorable scene, fight, quote, boss or ending |
| Memory Vault | A significant personal memory (a cinema trip, a first, a convention) |
| Wiki | Organised knowledge: lore, theories, research |
| **Journal** | Chronological personal reflections and experiences — how it felt, over time |

A journal entry **links** to moments, memories, wiki notes, reviews, titles, characters, franchises, award
ceremonies, ranking boards, tournaments and drafts (`journal_link`). It never copies their content, so each
record keeps one home. The distinction is stated (briefly) in the `/journal` page header.

## Data (schema v35, no new migrations)

- `journal_entry` — title, body (source text), `entry_date` + `date_precision`, moods (JSON array),
  favourite, `share_excerpt` / `share_approved_at`, `prompt_key`, timestamps. `deleted_at` is not used: deletes
  go through the app's exact recoverable delete (below).
- `journal_link(entry_id, subject, subject_id)` — subjects as in the CHECK constraint. `review` uses the title's
  media id (reviews are keyed by title). Links to records that no longer exist are hidden, not deleted.
- `journal_revision` — the previous title/body, written on every save that changes the words.
- `journal_attachment` — `/api/uploads/<uuid>.<ext>` only.
- `journal_prompt_dismissal` — permanently dismissed prompt keys.

Code: `src/lib/s5/journal/{markup,entries,links,prompts}.ts`; actions `journal.*` in
`src/lib/intel/actions/s5-journal.ts`; UI in `src/components/s5/journal/`.

## Text format and XSS safety

A small Markdown subset, parsed by our own parser (`markup.ts`) into a block/inline tree and rendered with
React `createElement` (`JournalBody.ts`), so every string is escaped:
`# / ## / ###` headings, paragraphs, `-`/`*` lists, `1.` lists, `> quote`, `**bold**`, `_italic_`/`*italic*`,
`[label](https://…)`. Links must be absolute `http:`/`https:` with a host; anything else (javascript:, data:,
vbscript:, protocol-relative, relative) keeps its label as plain text and the address is dropped. No HTML is ever
interpreted; `dangerouslySetInnerHTML` is not used. Nesting depth is bounded.
`tests/s5-journal-xss.test.ts` renders 26 payloads (script tags, event handlers, javascript:/data: URLs, SVG,
nested markup, attribute breaking, comments, base/form/style/iframe/object) and asserts only the renderer's own
tags, no `on*`/`style` attributes, and only http(s) hrefs.

The editor is a textarea with a small toolbar (heading, bold, italic, lists, quote, link) and a live preview using
the same parser/renderer as the saved entry.

## Dates

Precision `day | month | year | approximate | unknown`. Stored exactly as given (`YYYY-MM-DD`, `YYYY-MM`, `YYYY`;
approximate accepts any of the three; unknown stores NULL). Nothing is completed, rounded or guessed. If neither a
date nor a precision is sent, the entry is `unknown` — the server never defaults to "today" (the editor pre-fills
today visibly, and you can change it). Display: "20 May 2026", "July 2019", "2012", "Around June 2012",
"Date unknown".

## Revisions and stale edits

Each save that changes title/body stores the previous version in `journal_revision` (saved_at = the previous
`updated_at`). `updated_at` comes from `nextStamp()` (strictly increasing). Saves carry `expectUpdatedAt`; a save
based on an older version is refused with a conflict and nothing changes (the editor shows "Reload"). Restoring a
revision goes through the same update, so the current text becomes a revision first.

## Images

Uploaded with the existing `/api/uploads` (owner-only; magic-byte sniffing, JPEG/PNG/WebP/GIF/AVIF, 10 MB max).
`journal.attach` only accepts URLs of the form `/api/uploads/<uuid>.<jpg|png|webp|gif|avif>`, max 20 per entry.
Removing an image is recoverable (Undo / Recently Deleted).

## Search, filters, export

`/journal` searches title, text and moods (LIKE with escaped wildcards) and filters by favourite, year, mood;
`?media=ID` (entries linked to the title, its review or its moments) and `?about=subject:ID`. Chronological,
newest entry date first, undated last, grouped by year.
Export (`journal.export`): JSON (`format: "entertainment-os.journal", version: 1`, every entry's source text,
date + precision, moods, links with titles, attachments, shared excerpt, revision count) or Markdown. Downloaded
client-side from the action result.

## Recoverable deletion

`journal.delete` uses `deleteUndoable` (exact delete): the entry, its links, revisions and attachments are captured
in `undo_entry` and appear in **Recently Deleted** (`/studio/recently-deleted`) for 14 days; restore brings back the
same ids and timestamps. A shared excerpt is withdrawn from bridge feeds on delete (`noteBridgeChange delete`).
Note: restoring a previously shared entry brings `share_excerpt` back but does not emit a new `upsert`; a feed that
snapshots approved excerpts will include it again — the BRIDGE worker may want to treat restores explicitly.

## Title / character / franchise pages

`JournalFor` (server component) is mounted in `src/components/s4/TitleExtensions.tsx` (title page
`/watch/<category>/<slug>`), `src/app/characters/[id]/page.tsx` and `src/app/franchises/[id]/page.tsx`: up to 5
entries plus "Write about this". Linked characters/moments go through the depth area's spoiler-aware resolver:
hidden ones show as "Hidden character" without name, image or link.

## Prompts from real activity

`prompts.ts` derives at most a few prompts from what actually happened (last 21 days):
a completed series/book/manga/comic/game; a rewatch/re-read ≥ 2 years after the first recorded date; every title
of a franchise (≥ 2) completed. One prompt is shown at a time on `/journal` (not while filtering), with the reason.
"Not now" hides it for the visit; "Don't suggest this again" stores the key permanently. A prompt also disappears
once you've written an entry linked to that title/franchise since the event, or an entry answering that prompt.
No notifications are sent. An empty library produces no prompts. `JournalPrompt` accepts `compact` for an optional
Home card (not mounted — the UX/home worker can add it).

## Time Machine

`createJournalEntry` calls `recordHistory({ kind: "journal_written", subject: "journal", subjectId, mediaId })`
(media = first linked title/review, if any).

## Ash HQ excerpt sharing

Private by default. The owner selects words (≤ 500 chars) that must appear in the entry's title or text
(whitespace-normalised) — so a share never contains anything not written there. The first call returns
`needs_confirmation` with the exact normalised text; the UI shows it and asks to confirm. On approval:
`share_excerpt` + `share_approved_at` set, `noteBridgeChange('journal_excerpt', entryId, 'upsert')`.
Withdrawal clears both and calls `noteBridgeChange('journal_excerpt', entryId, 'delete')`.
`approvedJournalExcerpts()` returns only `{entryId, uid, excerpt, entryDate, datePrecision, approvedAt}` — never the
body, links, moods or attachments. The BRIDGE worker builds the feed from `share_excerpt` with these semantics.

## Tests (executed)

- `tests/s5-journal-xss.test.ts` — 31 tests (stored XSS suite).
- `tests/s5-journal.test.ts` — 13 tests: links (all subject kinds, no duplication), date precision, revisions /
  strictly increasing stamps / stale-edit refusal / restore, search + filters, attachment URL validation, export
  JSON + Markdown, recoverable delete + exact restore via Recently Deleted, excerpt approval (confirmation,
  must-be-from-entry, length, bridge_change upsert/delete, feed content), delete withdraws excerpt, strict action
  validation, prompts (finished, dismissal, disappears after writing, rewatch years later).
- `e2e/s5-profile.test.mjs` tests **C** and **C2** — Workflow C journal piece in Chromium: from the title page's
  Journal panel → editor with the title pre-linked → link a character and a moment through the picker → live
  preview → save → entry shows on the title page, character page and `/journal`; mobile (390×844 Chromium
  emulation) has no horizontal overflow on `/journal`, the entry, the editor and `/profile`; excerpt approval and
  withdrawal through the UI.
