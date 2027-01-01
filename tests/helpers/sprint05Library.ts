// Shared fixture: the Sprint 04 fictional library plus one of every Sprint 05 record (and every new
// Sprint 05 column on older tables in use). Fictional; used by the Sprint 05 backup/restore tests.
import type { DB } from "@/lib/db";
import { sprint04Library } from "./sprint04Library";

const T = "2026-12-01T10:00:00.000Z";

export function sprint05Library(db: DB) {
  const base = sprint04Library(db);
  const { show, manga, game, hero, rival, fr } = base;
  const x = (sql: string, ...v: unknown[]) => db.prepare(sql).run(...v).lastInsertRowid as number;
  const mo = (db.prepare(`SELECT id FROM moment WHERE uid = 'mo1'`).get() as { id: number }).id;
  const mem = (db.prepare(`SELECT id FROM memory WHERE uid = 'me1'`).get() as { id: number }).id;
  const lore = (db.prepare(`SELECT id FROM lore_entity WHERE uid = 'le1'`).get() as { id: number }).id;
  const cer = (db.prepare(`SELECT id FROM award_ceremony WHERE uid = 'aw2026'`).get() as { id: number }).id;
  const goal = (db.prepare(`SELECT id FROM goal WHERE period_key = '2026'`).get() as { id: number }).id;
  const board = x(`INSERT INTO ranking_board (name, mode, created_at, updated_at, subject) VALUES ('Best characters (fictional)', 'tiers', ?, ?, 'character')`, T, T);

  // Rating intelligence
  x(`INSERT INTO external_rating (media_id, provider, value, scale_max, votes, retrieved_at, provenance) VALUES (?, 'fixture-audience', 8.1, 10, 1200, ?, 'fixture')`, show.id, T);
  x(`INSERT INTO rating_reflection (uid, media_id, body, tags, created_at, updated_at) VALUES ('rr1', ?, 'Better on rewatch', '["rewatch"]', ?, ?)`, show.id, T, T);
  x(`INSERT INTO rating_reflection (uid, media_id, body, created_at, updated_at, deleted_at) VALUES ('rr2', ?, 'Recently deleted thought', ?, ?, ?)`, manga.id, T, T, T);
  x(`INSERT INTO taste_snapshot (period_key, taken_at, data) VALUES ('2026-12', ?, '{"favourites":["fictional"]}')`, T);

  // Drafts & tournaments
  const d1 = x(`INSERT INTO draft (uid, name, pool, rounds, status, created_at, updated_at) VALUES ('dr1', 'Fictional draft', 'character', 2, 'complete', ?, ?)`, T, T);
  x(`INSERT INTO draft (uid, name, copied_from, created_at, updated_at, deleted_at) VALUES ('dr2', 'Copy (deleted)', ?, ?, ?, ?)`, d1, T, T, T);
  const p1 = x(`INSERT INTO draft_participant (draft_id, name, position, is_owner) VALUES (?, 'Me', 1, 1)`, d1);
  const p2 = x(`INSERT INTO draft_participant (draft_id, name, position) VALUES (?, 'Friend', 2)`, d1);
  x(`INSERT INTO draft_pick (draft_id, participant_id, pick_no, entity, entity_id, slot, created_at) VALUES (?, ?, 1, 'character', ?, 'lead', ?)`, d1, p1, hero.id, T);
  x(`INSERT INTO draft_pick (draft_id, participant_id, pick_no, entity, entity_id, created_at) VALUES (?, ?, 2, 'media', ?, ?)`, d1, p2, show.id, T);
  x(`INSERT INTO draft_pick (draft_id, participant_id, pick_no, entity, entity_id, created_at) VALUES (?, ?, 3, 'faction', ?, ?)`, d1, p1, lore, T);
  x(`INSERT INTO draft_pick (draft_id, participant_id, pick_no, entity, custom_label, created_at) VALUES (?, ?, 4, 'custom', 'A custom pick', ?)`, d1, p2, T);
  const tn = x(`INSERT INTO tournament (uid, name, status, draft_id, created_at, updated_at, completed_at) VALUES ('tn1', 'Fictional cup', 'complete', ?, ?, ?, ?)`, d1, T, T, T);
  const e1 = x(`INSERT INTO tournament_entrant (tournament_id, seed, entity, entity_id) VALUES (?, 1, 'media', ?)`, tn, show.id);
  const e2 = x(`INSERT INTO tournament_entrant (tournament_id, seed, entity, entity_id) VALUES (?, 2, 'media', ?)`, tn, game.id);
  const e3 = x(`INSERT INTO tournament_entrant (tournament_id, seed, entity, entity_id, group_label) VALUES (?, 3, 'character', ?, 'A')`, tn, rival.id);
  const e4 = x(`INSERT INTO tournament_entrant (tournament_id, seed, entity, custom_label) VALUES (?, 4, 'custom', 'Wildcard')`, tn);
  const m1 = x(`INSERT INTO tournament_match (tournament_id, round, slot, a_id, b_id, winner_id, decided_at) VALUES (?, 1, 1, ?, ?, ?, ?)`, tn, e1, e4, e1, T);
  const m2 = x(`INSERT INTO tournament_match (tournament_id, round, slot, a_id, b_id, winner_id, tiebreak, decided_at) VALUES (?, 1, 2, ?, ?, ?, 'coin', ?)`, tn, e2, e3, e2, T);
  x(`INSERT INTO tournament_match (tournament_id, round, slot, a_id, b_id, winner_id, decided_at) VALUES (?, 2, 1, ?, ?, ?, ?)`, tn, e1, e2, e1, T);
  x(`UPDATE tournament SET champion_id = ? WHERE id = ?`, e1, tn);
  x(`INSERT INTO tournament_log (tournament_id, match_id, action, winner_id, at) VALUES (?, ?, 'pick', ?, ?)`, tn, m1, e1, T);
  x(`INSERT INTO tournament_log (tournament_id, match_id, action, winner_id, at) VALUES (?, ?, 'pick', ?, ?)`, tn, m2, e3, "2026-12-01T10:00:01.000Z");
  x(`INSERT INTO tournament_log (tournament_id, match_id, action, winner_id, detail, at) VALUES (?, ?, 'undo', NULL, '{"was":"b"}', ?)`, tn, m2, "2026-12-01T10:00:02.000Z");
  x(`INSERT INTO tournament_log (tournament_id, action, at) VALUES (?, 'complete', ?)`, tn, "2026-12-01T10:00:03.000Z");
  // Plain ids inside log details (entrants), and a log row whose match was deleted by a redraw.
  x(`INSERT INTO tournament_log (tournament_id, match_id, action, winner_id, detail, at) VALUES (?, ?, 'correct', ?, ?, ?)`, tn, m2, e2, JSON.stringify({ from: e3, to: e2, tiebreak: null }), "2026-12-01T10:00:04.000Z");
  x(`INSERT INTO tournament_log (tournament_id, match_id, action, detail, at) VALUES (?, 987654, 'undo', ?, ?)`, tn, JSON.stringify({ previousWinner: e4, bracketCleared: true, matches: [{ round: 1, slot: 1, a: e1, b: e4, winner: e4 }], order: [e1, e2, e3, e4] }), "2026-12-01T10:00:05.000Z");
  x(`INSERT INTO matchup (uid, title, a_character_id, b_character_id, factors, winner, created_at, updated_at) VALUES ('mu1', 'Aster vs Vex', ?, ?, '[{"label":"speed","kind":"documented"}]', 'a', ?, ?)`, hero.id, rival.id, T, T);
  // A matchup tied to story positions (title / episode ids inside its JSON).
  const ep = db.prepare(`SELECT e.id FROM episode e JOIN segment s ON s.id = e.segment_id WHERE s.media_id = ? ORDER BY e.id LIMIT 1`).get(show.id) as { id: number } | undefined;
  x(`INSERT INTO matchup (uid, title, a_character_id, b_character_id, factors, winner, created_at, updated_at) VALUES ('mu2', 'Aster vs Vex, later', ?, ?, ?, 'b', ?, ?)`, hero.id, rival.id,
    JSON.stringify({ v: 1, aPos: { mediaId: show.id, episodeId: ep?.id ?? null }, bPos: { mediaId: game.id }, factors: [{ id: "f1", key: "speed", label: "Speed", a: "x", b: "y", edge: "a", basis: "documented", position: { mediaId: show.id, episodeId: ep?.id ?? null } }] }), T, T);

  // Journal
  const j1 = x(`INSERT INTO journal_entry (uid, title, body, entry_date, moods, favourite, share_excerpt, share_approved_at, created_at, updated_at) VALUES ('je1', 'Finale night', 'It landed.', '2026-11-30', '["elated"]', 1, 'It landed.', ?, ?, ?)`, T, T, T);
  const j2 = x(`INSERT INTO journal_entry (uid, title, body, entry_date, date_precision, created_at, updated_at, deleted_at) VALUES ('je2', 'Deleted draft', '...', '2026', 'year', ?, ?, ?)`, T, T, T);
  for (const [s, id] of [["media", show.id], ["character", hero.id], ["franchise", fr.id], ["moment", mo], ["memory", mem], ["review", show.id], ["award", cer], ["ranking", board], ["tournament", tn], ["draft", d1]] as const)
    x(`INSERT INTO journal_link (entry_id, subject, subject_id) VALUES (?, ?, ?)`, j1, s, id);
  x(`INSERT INTO journal_link (entry_id, subject, subject_id) VALUES (?, 'media', ?)`, j2, manga.id);
  x(`INSERT INTO journal_revision (entry_id, title, body, saved_at) VALUES (?, 'Finale night', 'It landed?', ?)`, j1, T);
  x(`INSERT INTO journal_attachment (entry_id, url, caption, created_at) VALUES (?, '/api/uploads/fixture-attachment.png', 'Ticket stub (fictional)', ?)`, j1, T);
  x(`INSERT INTO journal_prompt_dismissal (prompt_key, dismissed_at) VALUES ('first-watch', ?)`, T);

  // Profile
  x(`INSERT INTO profile (id, display_name, bio, avatar_url, banner_url, sections, visibility, updated_at) VALUES (1, 'Fictional Viewer', 'Fictional bio', '/api/uploads/fixture-avatar.png', '/api/uploads/fixture-banner.png', '["favourites"]', 'unlisted', ?)`, T);
  x(`INSERT INTO profile_item (section, entity, entity_id, position) VALUES ('favourites', 'media', ?, 1)`, show.id);
  x(`INSERT INTO profile_item (section, entity, entity_id, position) VALUES ('favourites', 'character', ?, 2)`, hero.id);
  const listId = (db.prepare(`SELECT id FROM list LIMIT 1`).get() as { id: number }).id;
  const genreId = x(`INSERT INTO genre (name, rules, created_at) VALUES ('Fictional genre', '{"genres":[],"allGenres":[],"keywords":["fictional"]}', ?)`, T);
  x(`INSERT INTO profile_item (section, entity, entity_id, position) VALUES ('collections', 'list', ?, 1)`, listId);
  x(`INSERT INTO profile_item (section, entity, entity_id, position) VALUES ('genres', 'genre', ?, 1)`, genreId);
  x(`UPDATE goal SET completed_at = ? WHERE id = ?`, T, goal);
  x(`INSERT INTO profile_item (section, entity, entity_id, position) VALUES ('achievements', 'goal', ?, 1)`, goal);
  x(`INSERT INTO profile_item (section, entity, entity_id, position) VALUES ('awards', 'award', ?, 1)`, cer);
  x(`INSERT INTO profile_item (section, entity, entity_id, position) VALUES ('reviews', 'review', ?, 1)`, show.id);
  x(`INSERT INTO profile_link (token_hash, label, created_at) VALUES ('fixture-token-hash', 'For friends', ?)`, T);
  x(`INSERT INTO profile_link (token_hash, label, created_at, revoked_at) VALUES ('fixture-token-hash-2', 'Old', ?, ?)`, T, T);

  // Bridge reliability, offline sync, health
  x(`INSERT INTO bridge_change (seq, resource, resource_id, op, changed_at) VALUES (7, 'memory', 'me1', 'upsert', ?)`, T);
  x(`INSERT INTO bridge_change (seq, resource, resource_id, op, changed_at) VALUES (12, 'journal', 'je1', 'delete', ?)`, T);
  x(`UPDATE bridge_connection SET allowed_host = 'ash.example.invalid', retention = 'hide', last_sync_at = ?, last_error = 'timeout (fixture)'`, T);
  x(`UPDATE bridge_cursor SET snapshot_complete = 1`);
  x(`UPDATE bridge_event SET scope = 'entertainment.memories.read', ack = 'acknowledged', next_attempt_at = ?, status = 'pending', attempts = 2`, T);
  x(`UPDATE bridge_record SET scope = 'ash.leisure.read', authorized = 0`);
  x(`INSERT INTO sync_receipt (op_id, device_id, action, args_hash, status, result, received_at, media_id) VALUES ('op-applied', 'dev1', 'track.log', 'h1', 'applied', '{}', ?, ?)`, T, show.id);
  x(`INSERT INTO sync_receipt (op_id, device_id, action, args_hash, status, result, received_at, resolved_at, resolution, media_id) VALUES ('op-conflict', 'dev1', 'track.rate', 'h2', 'conflict', '{"server":4}', ?, ?, 'kept-server', ?)`, T, T, game.id);
  x(`INSERT INTO sync_receipt (op_id, device_id, action, args_hash, status, received_at) VALUES ('op-rejected', 'dev2', 'track.rate', 'h3', 'rejected', ?)`, T);
  x(`INSERT INTO health_dismissal (check_key, subject_id, dismissed_at, note) VALUES ('missing-artwork', ?, ?, 'no art exists')`, `media:${show.uid}`, T);

  // Time Machine (subjects of every kind, plus one whose subject was removed)
  const h = (uid: string, kind: string, subject: string, sid: number | null, mid: number | null) =>
    x(`INSERT INTO history_event (uid, occurred_at, recorded_at, kind, subject, subject_id, media_id, before_json, after_json) VALUES (?, ?, ?, ?, ?, ?, ?, '{"rating":3}', '{"rating":4}')`, uid, T, T, kind, subject, sid, mid);
  h("he1", "rating_changed", "media", show.id, show.id);
  h("he2", "character_rated", "character", hero.id, show.id);
  h("he3", "rank_changed", "board", board, null);
  h("he4", "award_finalized", "award", cer, null);
  h("he5", "journal_written", "journal", j1, null);
  h("he6", "moment_recorded", "moment", mo, show.id);
  h("he7", "challenge_completed", "challenge", goal, null);
  h("he8", "franchise_milestone", "franchise", fr.id, null);
  h("he9", "rating_changed", "media", 999999, 999999); // a title that no longer exists: the event is kept
  x(`INSERT INTO history_event (uid, occurred_at, recorded_at, kind, subject, source, note) VALUES ('he10', '2020-01-01', ?, 'completed', 'media', 'retrospective', 'added later')`, T);

  // A boss rating whose boss was removed (orphaned, must be preserved)
  const boss2 = x(`INSERT INTO game_item (uid, media_id, kind, title, created_at, updated_at) VALUES ('gi-orphan', ?, 'boss', 'Removed boss', ?, ?)`, game.id, T, T);
  x(`INSERT INTO subject_rating (subject, subject_id, rating, review, created_at, updated_at) VALUES ('game_item', ?, 4, 'Brutal', ?, ?)`, boss2, T, T);
  x(`INSERT INTO subject_score (subject, subject_id, criterion, score, updated_at) VALUES ('game_item', ?, 'design', 5, ?)`, boss2, T);
  x(`INSERT INTO rating_history (subject, subject_id, criterion, score, context, recorded_at) VALUES ('game_item', ?, NULL, 4, 'first', ?)`, boss2, T);
  x(`DELETE FROM game_item WHERE id = ?`, boss2); // the boss is removed; its rating, score and history stay (orphaned)
  void e3; void p2;
  return { ...base, d1, tn, j1, board };
}

export const S5_DOMAINS = [
  "historyEvents", "tasteSnapshots", "externalRatings", "ratingReflections", "drafts", "draftParticipants", "draftPicks", "tournaments", "tournamentEntrants",
  "tournamentMatches", "tournamentLog", "matchups", "journalEntries", "journalLinks", "journalRevisions", "journalAttachments", "journalPromptDismissals",
  "profile", "profileItems", "profileLinks", "bridgeChanges", "healthDismissals", "syncReceipts", "connectedAppsS5", "syncCursors", "syncDelivery", "importedAppRecordsS5",
];
