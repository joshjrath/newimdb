/**
 * Backup v3: the multi-media ecosystem (games, books, manga and comics, sessions, characters,
 * franchises, queue, calendar, Together, services, preferences and history corrections).
 *
 * Rows are written with stable references instead of database ids: titles by uid, rows that
 * have a uid by uid, reading units by (title, kind, continuity, number), episodes by (title,
 * season position, number), boards by (name, created). A restore translates them back, so ids
 * can differ while every record keeps its identity.
 *
 * Restoring never silently overwrites: rows are inserted only when absent ("OR IGNORE" on each
 * table's natural key). The one place a backup's copy replaces yours is a title you chose to
 * restore (the title is rebuilt); the library's own records for it fill in anything the backup
 * lacks, afterwards.
 */
import { nowIso, type DB } from "../db";
import { matchupFactorsIn, matchupFactorsOut, tournamentDetailIn, tournamentDetailOut } from "../backup/jsonRefs";

type Row = Record<string, unknown>;
type Ref =
  | "media" | "edition" | "run" | "service" | "space" | "unit" | "character" | "franchise" | "board" | "person" | "episode" | "segment"
  // Sprint 04 (uid-identified rows, plus award categories by ceremony + name + position)
  | "story_part" | "viewing_order" | "lore" | "game_item" | "moment" | "moment_list" | "memory" | "wiki" | "award_ceremony" | "award_category"
  | "theme_song" | "import_batch" | "bridge_connection" | "plan" | "session" | "rating_template"
  // Sprint 05 (uid-identified rows; draft seats by draft + position; tournament entrants by
  // tournament + seed; matches by tournament + stage + round + slot; challenges by their natural key)
  | "draft" | "tournament" | "matchup" | "journal" | "draft_participant" | "entrant" | "tournament_match" | "goal" | "genre" | "list"
  // v36
  | "voice";
/** uid-identified refs → their table. */
const UID_TABLE: Partial<Record<Ref, string>> = {
  media: "media", edition: "edition", run: "run", service: "service", space: "space", character: "character", franchise: "franchise",
  story_part: "story_part", viewing_order: "viewing_order", lore: "lore_entity", game_item: "game_item", moment: "moment", moment_list: "moment_list",
  memory: "memory", wiki: "wiki_note", award_ceremony: "award_ceremony", theme_song: "theme_song", import_batch: "import_batch",
  bridge_connection: "bridge_connection", plan: "plan_event", session: "activity_session", rating_template: "rating_template",
  draft: "draft", tournament: "tournament", matchup: "matchup", journal: "journal_entry",
  voice: "voice_note",
};

interface Spec {
  table: string;
  cols: string[];
  refs?: Record<string, Ref>;
  /** Columns that identify a row when the table has no UNIQUE constraint covering them. */
  manualKey?: string[];
  where?: string;
  /** Links that are dropped (set to null) rather than dropping the row when their target isn't restored. */
  optional?: string[];
  /** Links filled in after every row exists (self/forward references), matched by uid, only where still empty. */
  deferred?: Record<string, Ref>;
  /** Links cleared (ON DELETE SET NULL) when a restore rebuilds the title they point at: refilled on a kept row, only where now empty. */
  relink?: string[];
  /**
   * Sprint 05: links that are kept as NULL (never dropping the row) when their target is gone, both
   * on export and on restore. For append-only history and logs, where losing the row would lose
   * personal history; the row keeps its meaning through its own text/JSON.
   */
  soft?: string[];
  /** Sprint 05: an entity (kind, id) that can't be resolved is stored as NULL instead of dropping the row. */
  softEntity?: boolean;
  /**
   * Sprint 05: rows that point at titles by plain id (no foreign key) and are identified by `key`.
   * A merge restore that rebuilds a title gives it a new id; afterwards these columns are re-resolved
   * in place from the library's own stable references (see repointEco).
   */
  repoint?: { key: string[]; cols: string[] };
  /**
   * Sprint 05: plain-id links (no foreign key) that may legitimately point at a row that no longer
   * exists (a tournament match deleted by a redraw). Unresolved, they are kept as an orphan marker and
   * restored with the old id when no row has it, else -old: never NULL (which would change their
   * meaning), never another row's id.
   */
  orphanKeep?: string[];
}
/** In dependency order: a row's references are always restored before it. */
export const ECO_TABLES: Spec[] = [
  { table: "media_external_id", cols: ["media_id", "provider", "external_id", "created_at"], refs: { media_id: "media" } },
  { table: "media_detail", cols: ["media_id", "subtitle", "series_name", "series_position", "publication_status", "total_chapters", "total_volumes", "page_count", "multiplayer", "coop", "completion_level", "completion_label", "order_note", "updated_at", "subtype", "track_template"], refs: { media_id: "media" } },
  { table: "media_creator", cols: ["media_id", "name", "role", "position"], refs: { media_id: "media" } },
  { table: "edition", cols: ["uid", "media_id", "label", "format", "platform", "publisher", "isbn", "released_on", "page_count", "duration_min", "note", "created_at"], refs: { media_id: "media" } },
  { table: "service", cols: ["uid", "name", "category", "cost_cents", "currency", "billing", "renews_on", "status", "access", "shared_with", "region", "color", "note", "created_at", "updated_at"] },
  { table: "media_access", cols: ["uid", "media_id", "edition_id", "service_id", "access", "platform", "since", "until", "note", "created_at", "condition", "price_cents", "currency", "acquired_on", "wishlist", "collector", "shelf"], refs: { media_id: "media", edition_id: "edition", service_id: "service" } },
  { table: "run", cols: ["uid", "media_id", "edition_id", "number", "label", "started_on", "finished_on", "outcome", "percent", "position", "position_unit", "note", "created_at", "updated_at"], refs: { media_id: "media", edition_id: "edition" } },
  { table: "space", cols: ["uid", "name", "color", "note", "archived", "created_at", "updated_at"] },
  { table: "space_member", cols: ["space_id", "person_id"], refs: { space_id: "space", person_id: "person" } },
  { table: "space_item", cols: ["space_id", "media_id", "list", "position", "added_at"], refs: { space_id: "space", media_id: "media" } },
  { table: "activity_session", cols: ["uid", "media_id", "run_id", "kind", "started_at", "ended_at", "duration_min", "from_pos", "to_pos", "unit", "note", "space_id", "also_personal", "source", "created_at", "updated_at"], refs: { media_id: "media", run_id: "run", space_id: "space" } },
  { table: "milestone", cols: ["uid", "media_id", "kind", "title", "position", "done_at", "percent", "spoiler", "note", "source", "created_at"], refs: { media_id: "media" } },
  { table: "reading_unit", cols: ["media_id", "kind", "parent_id", "number", "sort_key", "title", "released_on", "cover_url", "continuity", "pages", "order_certain", "created_at"], refs: { media_id: "media", parent_id: "unit" } },
  { table: "reading_mark", cols: ["unit_id", "state", "rating", "favorite", "read_at", "updated_at"], refs: { unit_id: "unit" } },
  { table: "collected_issue", cols: ["collected_id", "issue_id", "position"], refs: { collected_id: "unit", issue_id: "unit" } },
  { table: "rating_criterion", cols: ["key", "label", "kinds", "weight", "position", "hidden", "builtin", "created_at", "description"] },
  { table: "criterion_score", cols: ["media_id", "criterion", "score", "note", "updated_at"], refs: { media_id: "media" } },
  { table: "character", cols: ["uid", "name", "image_url", "description", "provider", "external_id", "rating", "favorite", "note", "created_at", "updated_at", "aliases", "version_label"], deferred: { version_of: "character", franchise_id: "franchise" } },
  { table: "character_role", cols: ["character_id", "media_id", "role", "first_appearance", "first_sort", "source", "first_segment_id", "first_episode_id", "first_unit_id", "first_certainty", "continuity"], refs: { character_id: "character", media_id: "media", first_segment_id: "segment", first_episode_id: "episode", first_unit_id: "unit" }, optional: ["first_segment_id", "first_episode_id", "first_unit_id"], relink: ["first_segment_id", "first_episode_id", "first_unit_id"], manualKey: ["character_id", "media_id"] },
  { table: "franchise", cols: ["uid", "name", "kind", "description", "poster_url", "rating", "note", "created_at", "updated_at"] },
  { table: "franchise_member", cols: ["franchise_id", "media_id", "order_position", "order_source", "continuity", "note", "source", "added_at"], refs: { franchise_id: "franchise", media_id: "media" } },
  { table: "media_relation", cols: ["from_media_id", "to_media_id", "relation", "source", "provider", "hidden", "note", "created_at"], refs: { from_media_id: "media", to_media_id: "media" } },
  { table: "queue_item", cols: ["uid", "media_id", "space_id", "lane", "position", "note", "added_at", "updated_at"], refs: { media_id: "media", space_id: "space" } },
  { table: "plan_event", cols: ["uid", "media_id", "title", "kind", "starts_on", "start_time", "duration_min", "target", "note", "space_id", "done_at", "created_at", "updated_at"], refs: { media_id: "media", space_id: "space" } },
  { table: "release_event", cols: ["uid", "media_id", "kind", "title", "date", "precision", "status", "previous_date", "source", "provider_ref", "note", "created_at", "updated_at"], refs: { media_id: "media" } },
  { table: "shared_episode", cols: ["space_id", "episode_id", "marked_at"], refs: { space_id: "space", episode_id: "episode" } },
  { table: "shared_unit", cols: ["space_id", "unit_id", "marked_at"], refs: { space_id: "space", unit_id: "unit" } },
  { table: "shared_rating", cols: ["space_id", "media_id", "rater", "rating", "note", "updated_at"], refs: { space_id: "space", media_id: "media" } },
  { table: "availability", cols: ["media_id", "source", "service_name", "offer", "region", "url", "verified_at"], refs: { media_id: "media" } },
  { table: "saved_filter", cols: ["name", "scope", "query", "position", "created_at"], manualKey: ["name", "scope", "created_at"] },
  { table: "goal", cols: ["metric", "period", "period_key", "target", "created_at", "title", "kind", "ref", "starts_on", "ends_on", "completed_at", "archived_at", "note"] },
  // Restore bookkeeping (backup.*) belongs to this library, never carried to another one.
  { table: "app_setting", cols: ["key", "value", "updated_at"], where: "WHERE key NOT LIKE 'backup.%'" },
  // Sprint 03
  { table: "rec_feedback", cols: ["uid", "subject_key", "title", "kind", "mode", "features", "created_at", "undone_at"] },
  { table: "taste_adjustment", cols: ["uid", "dimension", "value", "stance", "note", "created_at"] },
  { table: "duration_estimate", cols: ["media_id", "minutes", "scope", "note", "updated_at"], refs: { media_id: "media" } },
  { table: "currency_rate", cols: ["currency", "base", "rate", "updated_at"] },
  { table: "notification", cols: ["uid", "category", "dedup_key", "title", "body", "href", "sources", "created_at", "due_at", "read_at", "dismissed_at", "snoozed_until"] },
  { table: "together_slot", cols: ["space_id", "weekday", "start_min", "end_min", "note", "created_at"], refs: { space_id: "space" }, manualKey: ["space_id", "weekday", "start_min", "end_min"] },
  { table: "activity_edit", cols: ["at", "source", "source_id", "field", "before", "after", "reverted_at"], manualKey: ["at", "source", "source_id", "field"] },
  { table: "merge_log", cols: ["at", "kind", "kept_media_id", "kept_uid", "kept_title", "removed_uid", "removed_title", "snapshot", "conflicts", "resolved_at"], refs: { kept_media_id: "media" }, manualKey: ["at", "kept_uid", "removed_uid"] },
  // Sprint 04 — entertainment depth, memory, devices and connections (dependency order)
  { table: "story_part", cols: ["uid", "media_id", "franchise_id", "kind", "name", "position", "canon", "continuity", "source", "certainty", "note", "created_at", "updated_at"], refs: { media_id: "media", franchise_id: "franchise" }, deferred: { parent_id: "story_part" } },
  { table: "story_part_range", cols: ["part_id", "from_episode_id", "to_episode_id", "from_unit_id", "to_unit_id", "position"], refs: { part_id: "story_part", from_episode_id: "episode", to_episode_id: "episode", from_unit_id: "unit", to_unit_id: "unit" }, manualKey: ["part_id", "position", "from_episode_id", "from_unit_id"] },
  { table: "viewing_order", cols: ["uid", "media_id", "franchise_id", "name", "kind", "source", "certainty", "note", "created_at", "updated_at"], refs: { media_id: "media", franchise_id: "franchise" } },
  { table: "viewing_order_item", cols: ["order_id", "position", "media_id", "segment_id", "episode_id", "part_id", "unit_id", "note"], refs: { order_id: "viewing_order", media_id: "media", segment_id: "segment", episode_id: "episode", part_id: "story_part", unit_id: "unit" }, manualKey: ["order_id", "position"] },
  { table: "episode_meta", cols: ["episode_id", "canon", "source", "source_name", "certainty", "broadcast_on", "updated_at"], refs: { episode_id: "episode" } },
  { table: "episode_review", cols: ["episode_id", "body", "note", "spoiler", "created_at", "updated_at"], refs: { episode_id: "episode" } },
  { table: "episode_rewatch", cols: ["uid", "episode_id", "watched_on", "rating", "note", "created_at"], refs: { episode_id: "episode" } },
  { table: "adaptation_map", cols: ["uid", "media_id", "episode_id", "part_id", "source_media_id", "from_unit_id", "to_unit_id", "from_label", "to_label", "precision", "source", "anime_original", "note", "created_at", "updated_at"], refs: { media_id: "media", episode_id: "episode", part_id: "story_part", source_media_id: "media", from_unit_id: "unit", to_unit_id: "unit" }, optional: ["from_unit_id", "to_unit_id"], relink: ["from_unit_id", "to_unit_id"] },
  { table: "credit", cols: ["media_id", "character_id", "person", "role", "language", "source", "position", "favorite"], refs: { media_id: "media", character_id: "character" }, manualKey: ["media_id", "character_id", "person", "role", "language", "position"] },
  { table: "theme_song", cols: ["uid", "media_id", "segment_id", "kind", "number", "title", "artist", "episodes", "rating", "favorite", "note", "source", "created_at"], refs: { media_id: "media", segment_id: "segment" }, optional: ["segment_id"] },
  { table: "media_pref", cols: ["media_id", "audio", "languages", "note", "updated_at"], refs: { media_id: "media" } },
  { table: "character_relation", cols: ["character_id", "other_id", "relation", "media_id", "reveal_episode_id", "reveal_unit_id", "note", "created_at"], refs: { character_id: "character", other_id: "character", media_id: "media", reveal_episode_id: "episode", reveal_unit_id: "unit" }, optional: ["media_id", "reveal_episode_id", "reveal_unit_id"], relink: ["media_id", "reveal_episode_id", "reveal_unit_id"], manualKey: ["character_id", "other_id", "relation", "created_at"] },
  { table: "lore_entity", cols: ["uid", "franchise_id", "kind", "name", "aliases", "description", "image_url", "reveal_media_id", "reveal_episode_id", "reveal_unit_id", "note", "created_at", "updated_at"], refs: { franchise_id: "franchise", reveal_media_id: "media", reveal_episode_id: "episode", reveal_unit_id: "unit" }, optional: ["franchise_id", "reveal_media_id", "reveal_episode_id", "reveal_unit_id"], relink: ["reveal_media_id", "reveal_episode_id", "reveal_unit_id"] },
  { table: "rating_template", cols: ["uid", "name", "subject", "kinds", "criteria", "is_default", "created_at", "updated_at"] },
  { table: "game_item", cols: ["uid", "media_id", "run_id", "kind", "title", "position", "optional", "state", "done_at", "spoiler", "note", "source", "created_at", "updated_at"], refs: { media_id: "media", run_id: "run" }, deferred: { parent_id: "game_item" } },
  { table: "run_detail", cols: ["run_id", "difficulty", "mode", "main_status", "optional_percent", "achievements_done", "achievements_total", "ending", "platform", "mods", "updated_at"], refs: { run_id: "run" } },
  { table: "moment", cols: ["uid", "media_id", "segment_id", "episode_id", "unit_id", "part_id", "game_item_id", "position_label", "timestamp_sec", "kind", "title", "description", "quote", "rating", "favorite", "spoiler", "tags", "link_url", "note", "created_at", "updated_at"], refs: { media_id: "media", segment_id: "segment", episode_id: "episode", unit_id: "unit", part_id: "story_part", game_item_id: "game_item" }, optional: ["segment_id", "episode_id", "unit_id", "part_id", "game_item_id"], relink: ["segment_id", "episode_id", "unit_id", "part_id", "game_item_id"] },
  { table: "moment_character", cols: ["moment_id", "character_id"], refs: { moment_id: "moment", character_id: "character" } },
  { table: "moment_list", cols: ["uid", "name", "note", "created_at", "updated_at"] },
  { table: "moment_list_item", cols: ["list_id", "moment_id", "position"], refs: { list_id: "moment_list", moment_id: "moment" } },
  { table: "memory", cols: ["uid", "title", "body", "kind", "date_precision", "on_day", "to_day", "place", "favorite", "share_ash", "created_at", "updated_at"] },
  { table: "wiki_note", cols: ["uid", "slug", "title", "body", "kind", "verification", "subject", "subject_id", "reveal_media_id", "reveal_episode_id", "reveal_unit_id", "tags", "business_relevant", "created_at", "updated_at"], refs: { reveal_media_id: "media", reveal_episode_id: "episode", reveal_unit_id: "unit" }, optional: ["reveal_media_id", "reveal_episode_id", "reveal_unit_id"], relink: ["reveal_media_id", "reveal_episode_id", "reveal_unit_id"] },
  { table: "wiki_revision", cols: ["note_id", "title", "body", "saved_at"], refs: { note_id: "wiki" }, manualKey: ["note_id", "saved_at"] },
  { table: "hall_of_fame", cols: ["uid", "category", "subject", "subject_id", "position", "note", "inducted_on", "created_at"] },
  { table: "award_ceremony", cols: ["uid", "name", "year", "from_day", "to_day", "status", "note", "finalized_at", "created_at", "updated_at"] },
  { table: "award_category", cols: ["ceremony_id", "name", "subject", "kinds", "position", "note"], refs: { ceremony_id: "award_ceremony" }, manualKey: ["ceremony_id", "name", "position"] },
  { table: "award_nominee", cols: ["category_id", "subject", "subject_id", "status", "position", "note", "created_at"], refs: { category_id: "award_category" } },
  // Polymorphic rows last: whatever they point at (moments, memories, wiki notes, lore…) exists by now.
  { table: "arena_match", cols: ["uid", "subject", "scope", "left_id", "right_id", "result", "created_at", "undone_at"] },
  { table: "board_entry", cols: ["board_id", "entity", "entity_id", "tier", "position", "added_at"], refs: { board_id: "board" } },
  { table: "memory_link", cols: ["memory_id", "subject", "subject_id"], refs: { memory_id: "memory" } },
  { table: "wiki_link", cols: ["note_id", "subject", "subject_id"], refs: { note_id: "wiki" } },
  { table: "lore_link", cols: ["entity_id", "subject", "subject_id", "relation", "reveal_episode_id", "reveal_unit_id", "note", "created_at"], refs: { entity_id: "lore", reveal_episode_id: "episode", reveal_unit_id: "unit" } },
  { table: "subject_rating", cols: ["subject", "subject_id", "rating", "review", "favorite", "created_at", "updated_at"] },
  { table: "subject_score", cols: ["subject", "subject_id", "criterion", "score", "note", "updated_at"] },
  { table: "rating_history", cols: ["subject", "subject_id", "criterion", "score", "context", "recorded_at", "note"], manualKey: ["subject", "subject_id", "criterion", "recorded_at"] },
  { table: "review_dismissal", cols: ["key", "dismissed_at"] },
  { table: "import_batch", cols: ["uid", "source", "label", "status", "summary", "undo_token", "created_at", "applied_at", "rolled_back_at"] },
  // Devices: passkey PUBLIC keys (so a restore doesn't lock you out of a passkey sign-in). Push
  // subscriptions are NOT backed up: they hold per-device encryption secrets, and each device
  // re-subscribes when notifications are turned on again (see VOLATILE_TABLES).
  { table: "passkey", cols: ["credential_id", "public_key", "counter", "transports", "name", "created_at", "last_used_at", "revoked_at"] },
  // Connections WITHOUT their tokens: a restored connection must be paired again before it can sync.
  { table: "bridge_connection", cols: ["uid", "app", "label", "base_url", "status", "protocol_version", "created_at", "updated_at", "revoked_at", "allowed_host", "retention", "last_sync_at", "last_error"] },
  { table: "bridge_scope", cols: ["connection_id", "scope", "direction", "granted_at", "revoked_at"], refs: { connection_id: "bridge_connection" } },
  // Durable cursors and undelivered outgoing events are sync state: losing them means duplicate or lost syncs.
  { table: "bridge_cursor", cols: ["connection_id", "stream", "cursor", "updated_at", "snapshot_complete"], refs: { connection_id: "bridge_connection" } },
  { table: "bridge_event", cols: ["event_id", "connection_id", "direction", "type", "resource", "resource_id", "origin_app", "lineage", "payload", "payload_hash", "status", "error", "attempts", "created_at", "processed_at", "scope", "ack", "next_attempt_at"], refs: { connection_id: "bridge_connection" }, optional: ["connection_id"] },
  { table: "bridge_record", cols: ["connection_id", "origin_app", "origin_id", "kind", "data", "version", "received_at", "updated_at", "deleted_at", "scope", "authorized"], refs: { connection_id: "bridge_connection" }, optional: ["connection_id"] },
  // ---- Sprint 05 (dependency order: drafts before tournaments, entrants before matches and logs,
  // journal entries and everything they can link to before links and history) ----
  { table: "external_rating", cols: ["media_id", "provider", "value", "scale_max", "votes", "retrieved_at", "provenance"], refs: { media_id: "media" } },
  { table: "rating_reflection", cols: ["uid", "media_id", "body", "tags", "created_at", "updated_at", "deleted_at"], refs: { media_id: "media" } },
  { table: "taste_snapshot", cols: ["period_key", "taken_at", "data"] },
  { table: "draft", cols: ["uid", "name", "pool", "rules", "rounds", "order_mode", "budget", "status", "created_at", "updated_at", "deleted_at"], deferred: { copied_from: "draft" } },
  { table: "draft_participant", cols: ["draft_id", "name", "position", "is_owner"], refs: { draft_id: "draft" }, manualKey: ["draft_id", "position"] },
  { table: "draft_pick", cols: ["draft_id", "participant_id", "pick_no", "entity", "entity_id", "custom_label", "slot", "cost", "created_at"], refs: { draft_id: "draft", participant_id: "draft_participant" }, repoint: { key: ["draft_id", "pick_no"], cols: ["entity_id"] } },
  { table: "tournament", cols: ["uid", "name", "entrant_kind", "format", "seeding", "status", "draft_id", "rules", "created_at", "updated_at", "completed_at", "deleted_at"], refs: { draft_id: "draft" }, optional: ["draft_id"], deferred: { champion_id: "entrant" } },
  { table: "tournament_entrant", cols: ["tournament_id", "seed", "entity", "entity_id", "custom_label", "group_label"], refs: { tournament_id: "tournament" }, manualKey: ["tournament_id", "seed"], repoint: { key: ["tournament_id", "seed"], cols: ["entity_id"] } },
  { table: "tournament_match", cols: ["tournament_id", "stage", "round", "slot", "a_id", "b_id", "winner_id", "tiebreak", "note", "decided_at"], refs: { tournament_id: "tournament", a_id: "entrant", b_id: "entrant", winner_id: "entrant" }, optional: ["a_id", "b_id", "winner_id"], relink: ["a_id", "b_id", "winner_id"], manualKey: ["tournament_id", "stage", "round", "slot"] },
  { table: "tournament_log", cols: ["tournament_id", "match_id", "action", "winner_id", "detail", "at"], refs: { tournament_id: "tournament", match_id: "tournament_match", winner_id: "entrant" }, optional: ["match_id", "winner_id"], orphanKeep: ["match_id", "winner_id"], manualKey: ["tournament_id", "at", "action", "match_id", "winner_id", "detail"] },
  { table: "matchup", cols: ["uid", "title", "a_character_id", "b_character_id", "a_version", "b_version", "conditions", "factors", "conclusion", "winner", "created_at", "updated_at", "deleted_at"], refs: { a_character_id: "character", b_character_id: "character" }, optional: ["a_character_id", "b_character_id"], soft: ["a_character_id", "b_character_id"], relink: ["a_character_id", "b_character_id"] },
  { table: "journal_entry", cols: ["uid", "title", "body", "entry_date", "date_precision", "moods", "favourite", "share_excerpt", "share_approved_at", "prompt_key", "created_at", "updated_at", "deleted_at"] },
  { table: "journal_revision", cols: ["entry_id", "title", "body", "saved_at"], refs: { entry_id: "journal" }, manualKey: ["entry_id", "saved_at", "title", "body"] },
  { table: "journal_attachment", cols: ["entry_id", "url", "caption", "created_at"], refs: { entry_id: "journal" }, manualKey: ["entry_id", "url", "created_at"] },
  { table: "journal_prompt_dismissal", cols: ["prompt_key", "dismissed_at"] },
  // v36: voice notes keep working without the title they were recorded on (it's optional).
  { table: "voice_note", cols: ["uid", "mode", "transcript", "transcript_source", "summary", "duration_ms", "language", "context_path", "media_id", "spoiler", "audio_url", "audio_mime", "audio_bytes", "analysis", "decisions", "recorded_at", "created_at", "updated_at"], refs: { media_id: "media" }, optional: ["media_id"] },
  { table: "voice_note_link", cols: ["note_id", "media_id"], refs: { note_id: "voice", media_id: "media" } },
  // The profile is a single row (id 1). Unlisted links are kept by the HASH of their token (the token
  // itself is never stored), so a restored library keeps every shared link working, and revoked ones revoked.
  { table: "profile", cols: ["id", "display_name", "bio", "avatar_url", "banner_url", "accent", "sections", "visibility", "allow_index", "updated_at"] },
  { table: "profile_link", cols: ["token_hash", "label", "created_at", "revoked_at", "last_viewed_at"] },
  // The bridge change log keeps its sequence numbers: a counterpart's checkpoint is a sequence number.
  { table: "bridge_change", cols: ["seq", "resource", "resource_id", "op", "changed_at"] },
  { table: "health_dismissal", cols: ["check_key", "subject_id", "dismissed_at", "note"] },
  // Offline replay receipts: restoring them means a device can never re-apply an op it already sent.
  { table: "sync_receipt", cols: ["op_id", "device_id", "action", "args_hash", "status", "result", "received_at", "resolved_at", "resolution", "media_id"], refs: { media_id: "media" }, optional: ["media_id"], soft: ["media_id"], repoint: { key: ["op_id"], cols: ["media_id"] } },
  // Polymorphic Sprint 05 rows last: whatever they point at exists by now.
  { table: "journal_link", cols: ["entry_id", "subject", "subject_id"], refs: { entry_id: "journal" } },
  { table: "profile_item", cols: ["section", "entity", "entity_id", "position"] },
  { table: "history_event", cols: ["uid", "occurred_at", "recorded_at", "kind", "subject", "subject_id", "media_id", "before_json", "after_json", "source", "note"], refs: { media_id: "media" }, optional: ["media_id"], soft: ["media_id"], softEntity: true, repoint: { key: ["uid"], cols: ["media_id", "subject_id"] } },
];
const ENTITY_REF: Record<string, Ref> = {
  media: "media", character: "character", franchise: "franchise", run: "run", unit: "unit", segment: "segment", episode: "episode",
  story_part: "story_part", lore: "lore", moment: "moment", game_item: "game_item", theme_song: "theme_song", memory: "memory", wiki: "wiki",
  person: "person", plan: "plan", session: "session", space: "space",
  // Sprint 05 subjects (journal links, history, drafts, tournaments, profile items)
  journal: "journal", draft: "draft", tournament: "tournament", matchup: "matchup", faction: "lore", board: "board", ranking: "board",
  award: "award_ceremony", challenge: "goal", goal: "goal", review: "media", genre: "genre", list: "list",
};
/** Tables whose rows point at an entity chosen by another column (board entries, arena matches, Sprint 04 subjects). */
const SUBJ = { kind: "subject", ids: ["subject_id"] };
const ENTITY_COLS: Record<string, { kind: string; ids: string[] }> = {
  board_entry: { kind: "entity", ids: ["entity_id"] }, arena_match: { kind: "subject", ids: ["left_id", "right_id"] },
  subject_rating: SUBJ, subject_score: SUBJ, rating_history: SUBJ, hall_of_fame: SUBJ, award_nominee: SUBJ, memory_link: SUBJ, wiki_link: SUBJ, lore_link: SUBJ, wiki_note: SUBJ,
  history_event: SUBJ, journal_link: SUBJ, draft_pick: { kind: "entity", ids: ["entity_id"] }, tournament_entrant: { kind: "entity", ids: ["entity_id"] }, profile_item: { kind: "entity", ids: ["entity_id"] },
};
/**
 * Tables whose rows point at an entity by (kind, id) without a foreign key. A merge restore that rebuilds
 * titles gives them new ids, so these rows are cleared and re-created from stable references (the
 * library's own rows first, so your values win; then anything only the backup has).
 */
/**
 * Sprint 05: an entity reference whose target no longer exists (an orphaned personal record, e.g. a
 * boss rating whose boss was removed). Such rows are kept, never dropped: exported as ORPHAN + the old
 * id, and restored with that id when no other record has taken it, otherwise with the id negated (so
 * it can never attach to the wrong record). Library health lists them to reattach or keep.
 */
export const ORPHAN = String.fromCharCode(31) + "orphan" + String.fromCharCode(31);
const REF_TABLE: Partial<Record<Ref, string>> = { ...UID_TABLE, genre: "genre", list: "list", unit: "reading_unit", segment: "segment", episode: "episode", person: "person", board: "ranking_board", goal: "goal", award_category: "award_category", draft_participant: "draft_participant", entrant: "tournament_entrant", tournament_match: "tournament_match" };
/** The table an entity kind lives in (for orphan checks), or null for kinds without one. */
export function tableForKind(kind: string): string | null {
  if (kind === "arc") return "arc";
  const r = ENTITY_REF[kind];
  return r ? REF_TABLE[r] ?? null : null;
}

export const POLYMORPHIC_TABLES = ["arena_match", "board_entry", "subject_rating", "subject_score", "rating_history", "hall_of_fame", "award_nominee", "memory_link", "wiki_link", "lore_link", "journal_link", "profile_item"] as const;

export type EcoBackup = {
  tables: Record<string, Row[]>;
  /** Tables this backup describes (present even when empty). Absent in older backups. */
  covers?: string[];
  /** Sprint 04: import records' batch links and field decisions (import_record is in the v2 part of the backup). */
  importRecordLinks?: { source: string; externalId: string; batch: string | null; fields: string | null }[];
  /** Extras on v2 structures: collection kind/rules/cover/favourite/note, list item notes, board subject, arc scope. */
  listExtras: { name: string; createdAt: string; kind: string; rules: string | null; coverUrl: string | null; favorite: boolean; note: string; itemNotes: { uid: string; note: string }[] }[];
  boardSubjects: { name: string; createdAt: string; subject: string }[];
  arcScopes: { uid: string; name: string; firstEp: number; scope: string }[];
};

const hasTable = (db: DB, t: string) => Boolean(db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(t));

// ---- stable reference encoding ------------------------------------------------------------

function encoders(db: DB) {
  const memo = new Map<string, Map<number, string>>();
  const map = (k: string, sql: string) => {
    if (!memo.has(k)) memo.set(k, new Map((db.prepare(sql).all() as { id: number; ref: string }[]).map((r) => [r.id, r.ref])));
    return memo.get(k)!;
  };
  const uidSql = (t: string) => `SELECT id, uid AS ref FROM ${t}`;
  const byUid = (r: Ref) => () => (hasTable(db, UID_TABLE[r]!) ? map(r, uidSql(UID_TABLE[r]!)) : new Map<number, string>());
  const enc: Record<Ref, () => Map<number, string>> = {
    media: byUid("media"), edition: byUid("edition"), run: byUid("run"), service: byUid("service"), space: byUid("space"),
    character: byUid("character"), franchise: byUid("franchise"),
    story_part: byUid("story_part"), viewing_order: byUid("viewing_order"), lore: byUid("lore"), game_item: byUid("game_item"), moment: byUid("moment"),
    moment_list: byUid("moment_list"), memory: byUid("memory"), wiki: byUid("wiki"), award_ceremony: byUid("award_ceremony"), theme_song: byUid("theme_song"),
    import_batch: byUid("import_batch"), bridge_connection: byUid("bridge_connection"), plan: byUid("plan"), session: byUid("session"), rating_template: byUid("rating_template"),
    draft: byUid("draft"), tournament: byUid("tournament"), matchup: byUid("matchup"), journal: byUid("journal"), voice: byUid("voice"),
    draft_participant: () => (hasTable(db, "draft_participant") ? map("draft_participant", `SELECT p.id, d.uid || char(31) || p.position AS ref FROM draft_participant p JOIN draft d ON d.id = p.draft_id`) : new Map()),
    entrant: () => (hasTable(db, "tournament_entrant") ? map("entrant", `SELECT e.id, t.uid || char(31) || e.seed AS ref FROM tournament_entrant e JOIN tournament t ON t.id = e.tournament_id`) : new Map()),
    tournament_match: () => (hasTable(db, "tournament_match") ? map("tournament_match", `SELECT x.id, t.uid || char(31) || x.stage || char(31) || x.round || char(31) || x.slot AS ref FROM tournament_match x JOIN tournament t ON t.id = x.tournament_id`) : new Map()),
    goal: () => map("goal", `SELECT id, metric || char(31) || period || char(31) || period_key AS ref FROM goal`),
    genre: () => map("genre", `SELECT id, name AS ref FROM genre`),
    list: () => map("list", `SELECT id, name || char(31) || created_at AS ref FROM list`),
    award_category: () => (hasTable(db, "award_category") ? map("award_category", `SELECT c.id, w.uid || char(31) || c.name || char(31) || c.position AS ref FROM award_category c JOIN award_ceremony w ON w.id = c.ceremony_id`) : new Map()),
    person: () => map("person", `SELECT id, name AS ref FROM person`),
    board: () => map("board", `SELECT id, name || char(31) || created_at AS ref FROM ranking_board`),
    unit: () => map("unit", `SELECT u.id, m.uid || char(31) || u.kind || char(31) || COALESCE(u.continuity, '') || char(31) || u.number AS ref FROM reading_unit u JOIN media m ON m.id = u.media_id`),
    segment: () => map("segment", `SELECT s.id, m.uid || char(31) || s.position AS ref FROM segment s JOIN media m ON m.id = s.media_id`),
    episode: () => map("episode", `SELECT e.id, m.uid || char(31) || s.position || char(31) || e.number AS ref FROM episode e JOIN segment s ON s.id = e.segment_id JOIN media m ON m.id = s.media_id`),
  };
  return (r: Ref, id: unknown) => (id == null ? null : (enc[r]().get(Number(id)) ?? undefined));
}
function decoders(db: DB) {
  // Only hits are cached: a row inserted later in the same restore must still resolve.
  const cache = new Map<string, number>();
  const stmts = new Map<string, { get: (...a: unknown[]) => unknown }>();
  const q = (k: string, sql: string, ...a: unknown[]) => {
    const hit = cache.get(k);
    if (hit != null) return hit;
    if (!stmts.has(sql)) stmts.set(sql, db.prepare(sql) as unknown as { get: (...a: unknown[]) => unknown });
    const id = (stmts.get(sql)!.get(...a) as { id: number } | undefined)?.id ?? null;
    if (id != null) cache.set(k, id);
    return id;
  };
  const S = String.fromCharCode(31);
  return (r: Ref, ref: unknown): number | null => {
    if (ref == null) return null;
    const s = String(ref);
    const k = `${r}:${s}`;
    switch (r) {
      case "person": return q(k, `SELECT id FROM person WHERE name = ? COLLATE NOCASE`, s);
      case "board": { const [n, c] = s.split(S); return q(k, `SELECT id FROM ranking_board WHERE name = ? AND created_at = ?`, n, c); }
      case "unit": { const [m, kind, cont, num] = s.split(S); return q(k, `SELECT u.id FROM reading_unit u JOIN media m ON m.id = u.media_id WHERE m.uid = ? AND u.kind = ? AND COALESCE(u.continuity, '') = ? AND u.number = ?`, m, kind, cont, num); }
      case "segment": { const [m, pos] = s.split(S); return q(k, `SELECT s.id FROM segment s JOIN media m ON m.id = s.media_id WHERE m.uid = ? AND s.position = ?`, m, Number(pos)); }
      case "episode": { const [m, pos, num] = s.split(S); return q(k, `SELECT e.id FROM episode e JOIN segment s ON s.id = e.segment_id JOIN media m ON m.id = s.media_id WHERE m.uid = ? AND s.position = ? AND e.number = ?`, m, Number(pos), Number(num)); }
      case "award_category": { const [w, n, pos] = s.split(S); return q(k, `SELECT c.id FROM award_category c JOIN award_ceremony w ON w.id = c.ceremony_id WHERE w.uid = ? AND c.name = ? AND c.position = ?`, w, n, Number(pos)); }
      case "draft_participant": { const [d, pos] = s.split(S); return q(k, `SELECT p.id FROM draft_participant p JOIN draft d ON d.id = p.draft_id WHERE d.uid = ? AND p.position = ?`, d, Number(pos)); }
      case "entrant": { const [t, seed] = s.split(S); return q(k, `SELECT e.id FROM tournament_entrant e JOIN tournament t ON t.id = e.tournament_id WHERE t.uid = ? AND e.seed = ? ORDER BY e.id LIMIT 1`, t, Number(seed)); }
      case "tournament_match": { const [t, stage, round, slot] = s.split(S); return q(k, `SELECT x.id FROM tournament_match x JOIN tournament t ON t.id = x.tournament_id WHERE t.uid = ? AND x.stage = ? AND x.round = ? AND x.slot = ?`, t, stage, Number(round), Number(slot)); }
      case "goal": { const [m, p, pk] = s.split(S); return q(k, `SELECT id FROM goal WHERE metric = ? AND period = ? AND period_key = ?`, m, p, pk); }
      case "genre": return q(k, `SELECT id FROM genre WHERE name = ? COLLATE NOCASE`, s);
      case "list": { const [n, c] = s.split(S); return q(k, `SELECT id FROM list WHERE name = ? AND created_at = ?`, n, c); }
      default: return q(k, `SELECT id FROM ${UID_TABLE[r] ?? r} WHERE uid = ?`, s);
    }
  };
}

// ---- export -------------------------------------------------------------------------------

export function exportEco(db: DB): EcoBackup {
  const enc = encoders(db);
  const tables: Record<string, Row[]> = {};
  for (const t of ECO_TABLES) {
    if (!hasTable(db, t.table)) continue;
    const rows = db.prepare(`SELECT ${[...t.cols, ...Object.keys(t.deferred ?? {})].join(", ")} FROM ${t.table} ${t.where ?? ""}`).all() as Row[];
    const out: Row[] = [];
    rows: for (const r of rows) {
      const o: Row = { ...r };
      for (const [c, ref] of Object.entries(t.refs ?? {})) {
        const v = enc(ref, r[c]);
        if (v === undefined) {
          if (t.orphanKeep?.includes(c)) { o[c] = `${ORPHAN}${Math.abs(Number(r[c]))}`; continue; }
          if (t.soft?.includes(c)) { o[c] = null; continue; } // history keeps the row, without the dead link
          continue rows; // dangling reference: nothing to keep
        }
        o[c] = v;
      }
      for (const [c, ref] of Object.entries(t.deferred ?? {})) o[c] = enc(ref, r[c]) ?? null;
      const ec = ENTITY_COLS[t.table];
      if (ec && r[ec.kind] != null) {
        const kind = String(r[ec.kind]);
        const ref = ENTITY_REF[kind];
        for (const col of ec.ids) {
          if (ref) {
            const v = enc(ref, r[col]);
            if (v == null) {
              if (r[col] == null) continue; // no link at all (allowed where the column is nullable)
              if (t.softEntity) { o[col] = null; continue; }
              o[col] = `${ORPHAN}${r[col]}`; // orphaned: kept, never dropped
              continue;
            }
            o[col] = v;
          } else if (kind === "arc") {
            const a = db.prepare(`SELECT m.uid, a.name, a.first_ep FROM arc a JOIN media m ON m.id = a.media_id WHERE a.id = ?`).get(r[col]) as { uid: string; name: string; first_ep: number } | undefined;
            if (!a) { o[col] = `${ORPHAN}${r[col]}`; continue; }
            o[col] = [a.uid, a.name, a.first_ep].join(String.fromCharCode(31));
          }
        }
      }
      // Ids inside JSON columns, by stable reference (src/lib/backup/jsonRefs.ts).
      if (t.table === "tournament_log") o.detail = tournamentDetailOut(db, Number(r.tournament_id), r.detail);
      if (t.table === "matchup") o.factors = matchupFactorsOut(db, r.factors);
      out.push(o);
    }
    if (t.table === "app_setting")
      // Saved comparisons list subjects by id ("media:12,character:3"): keep them by stable reference.
      for (const o of out) {
        if (o.key !== "compare.saved") continue;
        try {
          const list = JSON.parse(String(o.value)) as { subjects: string }[];
          for (const c of list)
            c.subjects = c.subjects.split(",").map((p) => {
              const [k, id] = p.split(":");
              const ref = ENTITY_REF[k] ? enc(ENTITY_REF[k], Number(id)) : null;
              return ref ? `${k}~${ref}` : p;
            }).join(",");
          o.value = JSON.stringify(list);
        } catch { /* leave as is */ }
      }
    if (t.table === "goal")
      // A challenge that follows a collection stores the list's id, which a restore can change: keep it by identity.
      for (const o of out) {
        const m = /^list:(\d+)(:all)?$/.exec(String(o.ref ?? ""));
        const l = m ? (db.prepare(`SELECT name, created_at FROM list WHERE id = ?`).get(Number(m[1])) as { name: string; created_at: string } | undefined) : undefined;
        if (m && l) o.ref = `listref:${l.name}${String.fromCharCode(31)}${l.created_at}${m[2] ?? ""}`;
      }
    if (out.length) tables[t.table] = out;
  }
  const uidOf = enc;
  const lists = hasTable(db, "list") && (db.prepare(`SELECT 1 FROM pragma_table_info('list') WHERE name = 'kind'`).get() ? true : false);
  return {
    tables,
    covers: ECO_TABLES.map((t) => t.table).filter((t) => hasTable(db, t)),
    importRecordLinks: db.prepare(`SELECT 1 FROM pragma_table_info('import_record') WHERE name = 'batch_id'`).get()
      ? (db.prepare(`SELECT source, external_id, (SELECT uid FROM import_batch WHERE id = i.batch_id) AS batch, fields FROM import_record i WHERE batch_id IS NOT NULL OR fields IS NOT NULL`).all() as Row[]).map((r) => ({
          source: String(r.source), externalId: String(r.external_id), batch: (r.batch as string) ?? null, fields: (r.fields as string) ?? null,
        }))
      : [],
    listExtras: lists
      ? (db.prepare(`SELECT id, name, created_at, kind, rules, cover_url, favorite, note FROM list`).all() as Row[]).map((l) => ({
          name: String(l.name), createdAt: String(l.created_at), kind: String(l.kind), rules: (l.rules as string) ?? null, coverUrl: (l.cover_url as string) ?? null, favorite: Boolean(l.favorite), note: String(l.note ?? ""),
          itemNotes: (db.prepare(`SELECT media_id, note FROM list_item WHERE list_id = ? AND note <> ''`).all(l.id) as { media_id: number; note: string }[]).flatMap((i) => (uidOf("media", i.media_id) ? [{ uid: uidOf("media", i.media_id)!, note: i.note }] : [])),
        }))
      : [],
    boardSubjects: db.prepare(`SELECT 1 FROM pragma_table_info('ranking_board') WHERE name = 'subject'`).get()
      ? (db.prepare(`SELECT name, created_at, subject FROM ranking_board WHERE subject <> 'media'`).all() as { name: string; created_at: string; subject: string }[]).map((b) => ({ name: b.name, createdAt: b.created_at, subject: b.subject }))
      : [],
    arcScopes: db.prepare(`SELECT 1 FROM pragma_table_info('arc') WHERE name = 'scope'`).get()
      ? (db.prepare(`SELECT m.uid, a.name, a.first_ep, a.scope FROM arc a JOIN media m ON m.id = a.media_id WHERE a.scope <> 'episode'`).all() as { uid: string; name: string; first_ep: number; scope: string }[]).map((a) => ({ uid: a.uid, name: a.name, firstEp: a.first_ep, scope: a.scope }))
      : [],
  };
}

// ---- import -------------------------------------------------------------------------------

export interface EcoImportResult {
  inserted: Record<string, number>;
  kept: Record<string, number>;
  /** Rows whose title/parent isn't in this library (e.g. a title you didn't restore). */
  unresolved: Record<string, number>;
}

/** Insert rows that aren't there yet. Never updates an existing row. */
export function importEco(db: DB, eco: EcoBackup, result: EcoImportResult = { inserted: {}, kept: {}, unresolved: {} }, only?: "plain" | "polymorphic"): EcoImportResult {
  const bump = (m: Record<string, number>, k: string, n = 1) => (m[k] = (m[k] ?? 0) + n);
  const S = String.fromCharCode(31);
  const poly = new Set<string>(POLYMORPHIC_TABLES);
  for (const t of ECO_TABLES) {
    if (only === "plain" && poly.has(t.table)) continue;
    if (only === "polymorphic" && !poly.has(t.table)) continue;
    const rows = eco.tables[t.table];
    if (!rows?.length || !hasTable(db, t.table)) continue;
    const allCols = t.table === "reading_unit" ? t.cols.filter((c) => c !== "parent_id") : t.cols;
    // Columns an older backup doesn't have are left out, so the table's default applies (never NULL into NOT NULL).
    const stmts = new Map<string, { run: (...a: unknown[]) => { changes: number } }>();
    const insFor = (r: Row) => {
      const cols = allCols.filter((c) => c in r);
      const k = cols.join(",");
      if (!stmts.has(k)) stmts.set(k, db.prepare(`INSERT OR IGNORE INTO ${t.table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`) as unknown as { run: (...a: unknown[]) => { changes: number } });
      return { cols, ins: stmts.get(k)! };
    };
    const dec = decoders(db);
    for (const r of rows) {
      const o: Row = { ...r };
      let bad = false;
      for (const [c, ref] of Object.entries(t.refs ?? {})) {
        if (t.table === "reading_unit" && c === "parent_id") continue;
        if (r[c] == null) continue;
        if (t.orphanKeep?.includes(c) && typeof r[c] === "string" && (r[c] as string).startsWith(ORPHAN)) {
          const old = Number((r[c] as string).slice(ORPHAN.length));
          const target = REF_TABLE[ref];
          o[c] = target && db.prepare(`SELECT 1 FROM ${target} WHERE id = ?`).get(old) ? -old : old; // never another row's id
          continue;
        }
        const id = dec(ref, r[c]);
        if (id == null) {
          // A missing optional link (edition, run, space on a session…) is dropped, not the row.
          if (t.optional?.includes(c) || ["edition_id", "service_id", "run_id"].includes(c) || (c === "space_id" && ["activity_session", "plan_event"].includes(t.table)) || (c === "media_id" && t.table === "plan_event") || (c === "kept_media_id")) o[c] = null;
          else bad = true;
        } else o[c] = id;
      }
      const ec = ENTITY_COLS[t.table];
      if (ec && !bad && r[ec.kind] != null) {
        const kind = String(r[ec.kind]);
        const ref = ENTITY_REF[kind];
        for (const col of ec.ids) {
          let id: number | null = null;
          if (r[col] == null) continue;
          if (typeof r[col] === "string" && (r[col] as string).startsWith(ORPHAN)) {
            // An orphaned record: keep it, with its old id when free, else negated (never attached to the wrong record).
            const old = Number((r[col] as string).slice(ORPHAN.length));
            const target = tableForKind(kind);
            const taken = target && hasTable(db, target) ? db.prepare(`SELECT 1 FROM ${target} WHERE id = ?`).get(old) : null;
            o[col] = taken ? -Math.abs(old) : old;
            continue;
          }
          if (ref) id = dec(ref, r[col]);
          else if (kind === "arc") {
            const [uid, name, first] = String(r[col]).split(S);
            id = (db.prepare(`SELECT a.id FROM arc a JOIN media m ON m.id = a.media_id WHERE m.uid = ? AND a.name = ? AND a.first_ep = ?`).get(uid, name, Number(first)) as { id: number } | undefined)?.id ?? null;
          }
          if (id == null) {
            if (t.softEntity) o[col] = null;
            else bad = true;
          } else o[col] = id;
        }
      }
      if (bad) {
        bump(result.unresolved, t.table);
        continue;
      }
      if (t.table === "tournament_log" && o.tournament_id != null) o.detail = tournamentDetailIn(db, Number(o.tournament_id), o.detail);
      if (t.table === "matchup") o.factors = matchupFactorsIn(db, o.factors);
      const relink = () => {
        const key = t.cols.includes("uid") ? ["uid"] : t.manualKey;
        if (key && t.relink) for (const c of t.relink) if (o[c] != null) db.prepare(`UPDATE ${t.table} SET ${c} = ? WHERE ${key.map((k) => `${k} IS ?`).join(" AND ")} AND ${c} IS NULL`).run(o[c], ...key.map((k) => o[k]));
      };
      if (t.manualKey && db.prepare(`SELECT 1 FROM ${t.table} WHERE ${t.manualKey.map((k) => `${k} IS ?`).join(" AND ")}`).get(...t.manualKey.map((k) => o[k]))) {
        bump(result.kept, t.table);
        relink();
        continue;
      }
      if (t.table === "run" && !db.prepare(`SELECT 1 FROM run WHERE uid = ?`).get(o.uid) && db.prepare(`SELECT 1 FROM run WHERE media_id = ? AND number = ?`).get(o.media_id, o.number))
        o.number = Number((db.prepare(`SELECT MAX(number) + 1 n FROM run WHERE media_id = ?`).get(o.media_id) as { n: number }).n); // keep both playthroughs, renumbered
      if (t.table === "app_setting" && o.key === "compare.saved") {
        try {
          const list = JSON.parse(String(o.value)) as { subjects: string }[];
          for (const c of list)
            c.subjects = c.subjects.split(",").map((p) => {
              const i = p.indexOf("~");
              if (i < 0) return p;
              const k = p.slice(0, i);
              const id = ENTITY_REF[k] ? dec(ENTITY_REF[k], p.slice(i + 1)) : null;
              return id != null ? `${k}:${id}` : ""; // a subject that wasn't restored is dropped from the comparison
            }).filter(Boolean).join(",");
          o.value = JSON.stringify(list);
        } catch { /* leave as is */ }
      }
      if (t.table === "goal" && typeof o.ref === "string" && o.ref.startsWith("listref:")) {
        const all = o.ref.endsWith(":all");
        const [name, created] = o.ref.slice(8, all ? -4 : undefined).split(S);
        const l = db.prepare(`SELECT id FROM list WHERE name = ? AND created_at = ?`).get(name, created) as { id: number } | undefined;
        o.ref = l ? `list:${l.id}${all ? ":all" : ""}` : o.ref; // unresolved: kept as written, shown as a missing collection
      }
      const { cols, ins } = insFor(o);
      const changes = ins.run(...cols.map((c) => o[c] ?? (c === "note" ? "" : null))).changes;
      bump(changes ? result.inserted : result.kept, t.table);
      if (!changes) relink();
    }
    if (t.table === "reading_unit") {
      // Second pass: parents, now that every unit exists.
      const dec = decoders(db);
      for (const r of rows) {
        if (r.parent_id == null) continue;
        const self = dec("unit", [r.media_id, r.kind, r.continuity ?? "", r.number].join(S));
        const parent = dec("unit", r.parent_id);
        if (self && parent) db.prepare(`UPDATE reading_unit SET parent_id = ? WHERE id = ? AND parent_id IS NULL`).run(parent, self);
      }
    }
  }
  // Self/forward links (a character's other version or franchise, an arc's saga…), now that every row
  // exists: filled in only where still empty.
  {
    const dec2 = decoders(db);
    for (const t of ECO_TABLES) {
      if (!t.deferred || !hasTable(db, t.table) || only === "polymorphic") continue;
      for (const r of eco.tables[t.table] ?? [])
        for (const [c, ref] of Object.entries(t.deferred)) {
          if (r[c] == null) continue;
          const target = dec2(ref, r[c]);
          if (target != null) db.prepare(`UPDATE ${t.table} SET ${c} = ? WHERE uid = ? AND ${c} IS NULL`).run(target, r.uid);
        }
    }
  }
  // A plan's title link is cleared (not deleted) when its title is rebuilt by a restore; put it back.
  for (const r of eco.tables.plan_event ?? []) {
    if (r.media_id == null) continue;
    const mid = (db.prepare(`SELECT id FROM media WHERE uid = ?`).get(r.media_id) as { id: number } | undefined)?.id;
    if (mid) db.prepare(`UPDATE plan_event SET media_id = ? WHERE uid = ? AND media_id IS NULL`).run(mid, r.uid);
  }
  if (hasTable(db, "import_batch"))
    for (const l of eco.importRecordLinks ?? [])
      db.prepare(`UPDATE import_record SET batch_id = COALESCE(batch_id, (SELECT id FROM import_batch WHERE uid = ?)), fields = COALESCE(fields, ?) WHERE source = ? AND external_id = ?`).run(l.batch, l.fields, l.source, l.externalId);
  for (const l of eco.listExtras ?? []) {
    const row = db.prepare(`SELECT id, kind FROM list WHERE name = ? AND created_at = ?`).get(l.name, l.createdAt) as { id: number; kind: string } | undefined;
    if (!row) continue;
    // Only fill in extras on a collection that doesn't have them (never overwrite yours).
    db.prepare(`UPDATE list SET kind = CASE WHEN kind = 'manual' THEN ? ELSE kind END, rules = COALESCE(rules, ?), cover_url = COALESCE(cover_url, ?), favorite = MAX(favorite, ?), note = CASE WHEN note = '' THEN ? ELSE note END WHERE id = ?`).run(
      l.kind, l.rules, l.coverUrl, l.favorite ? 1 : 0, l.note, row.id,
    );
    for (const n of l.itemNotes) db.prepare(`UPDATE list_item SET note = ? WHERE list_id = ? AND note = '' AND media_id = (SELECT id FROM media WHERE uid = ?)`).run(n.note, row.id, n.uid);
  }
  for (const b of eco.boardSubjects ?? []) db.prepare(`UPDATE ranking_board SET subject = ? WHERE name = ? AND created_at = ? AND subject = 'media' AND NOT EXISTS (SELECT 1 FROM board_top WHERE board_id = ranking_board.id) AND NOT EXISTS (SELECT 1 FROM board_tier WHERE board_id = ranking_board.id)`).run(b.subject, b.name, b.createdAt);
  for (const a of eco.arcScopes ?? []) db.prepare(`UPDATE arc SET scope = ? WHERE scope = 'episode' AND name = ? AND first_ep = ? AND media_id = (SELECT id FROM media WHERE uid = ?)`).run(a.scope, a.name, a.firstEp, a.uid);
  return result;
}

/**
 * Sprint 05: after a merge restore rebuilt titles (new ids), re-resolve the plain-id title links of
 * rows that stayed in place (history events, offline receipts, draft picks, tournament entrants)
 * from the library's own stable references, exported before the rebuild. Only a link that resolves
 * is written; nothing else in the row changes.
 */
export function repointEco(db: DB, libraryEco: EcoBackup): number {
  let changed = 0;
  const S = String.fromCharCode(31);
  for (const t of ECO_TABLES) {
    if (!t.repoint || !hasTable(db, t.table)) continue;
    const dec = decoders(db);
    const ec = ENTITY_COLS[t.table];
    for (const r of libraryEco.tables[t.table] ?? []) {
      const key: unknown[] = [];
      let ok = true;
      for (const k of t.repoint.key) {
        const ref = t.refs?.[k];
        const v = ref ? dec(ref, r[k]) : r[k];
        if (v == null) ok = false;
        key.push(v);
      }
      if (!ok) continue;
      for (const c of t.repoint.cols) {
        let id: number | null = null;
        if (r[c] == null) continue;
        if (t.refs?.[c]) id = dec(t.refs[c], r[c]);
        else if (ec && ec.ids.includes(c) && r[ec.kind] != null) {
          const kind = String(r[ec.kind]);
          if (ENTITY_REF[kind]) id = dec(ENTITY_REF[kind], r[c]);
          else if (kind === "arc") {
            const [uid, name, first] = String(r[c]).split(S);
            id = (db.prepare(`SELECT a.id FROM arc a JOIN media m ON m.id = a.media_id WHERE m.uid = ? AND a.name = ? AND a.first_ep = ?`).get(uid, name, Number(first)) as { id: number } | undefined)?.id ?? null;
          }
        }
        if (id == null) continue;
        changed += db.prepare(`UPDATE ${t.table} SET ${c} = ? WHERE ${t.repoint.key.map((k) => `${k} = ?`).join(" AND ")} AND ${c} IS NOT ?`).run(id, ...key, id).changes;
      }
    }
  }
  // Matchup story positions (ids inside JSON): re-resolved only when every position still resolves.
  if (hasTable(db, "matchup"))
    for (const r of libraryEco.tables.matchup ?? []) {
      const next = matchupFactorsIn(db, r.factors);
      if (typeof next !== "string" || typeof r.factors !== "string" || positionCount(next) !== positionCount(r.factors)) continue;
      changed += db.prepare(`UPDATE matchup SET factors = ? WHERE uid = ? AND factors IS NOT ?`).run(next, r.uid, next).changes;
    }
  return changed;
}

/** Positions in a matchup's factors JSON that are set (either form). */
function positionCount(json: string): number {
  try {
    const d = JSON.parse(json) as { aPos?: unknown; bPos?: unknown; factors?: { position?: unknown }[] };
    const set = (p: unknown) => (p && typeof p === "object" && ((p as { mediaId?: unknown }).mediaId != null || (p as { media?: unknown }).media != null) ? 1 : 0);
    return set(d.aPos) + set(d.bPos) + (Array.isArray(d.factors) ? d.factors.reduce((n, f) => n + set(f?.position), 0) : 0);
  } catch { return -1; }
}

/** Only the given tables of an ecosystem export (the other parts are left empty). */
export function onlyTables(eco: EcoBackup, tables: Set<string>): EcoBackup {
  return { tables: Object.fromEntries(Object.entries(eco.tables).filter(([t]) => tables.has(t))), covers: (eco.covers ?? []).filter((t) => tables.has(t)), importRecordLinks: [], listExtras: [], boardSubjects: [], arcScopes: [] };
}

/** Tables a "replace" restore empties (the rest go with their titles). */
/** Tables a "replace" restore empties first, when the backup covers them. */
export const ECO_STANDALONE = ["service", "space", "rating_criterion", "character", "franchise", "plan_event", "saved_filter", "goal", "app_setting", "activity_edit", "arena_match", "rec_feedback", "taste_adjustment", "currency_rate", "notification",
  // Sprint 05 (only when the backup covers them; drafts and tournaments take their seats, picks, matches and logs with them,
  // journal entries their links, revisions and attachments)
  "history_event", "taste_snapshot", "draft", "tournament", "matchup", "journal_entry", "journal_prompt_dismissal", "profile", "profile_item", "profile_link", "bridge_change", "health_dismissal", "sync_receipt",
  // v36 (voice notes take their title links with them)
  "voice_note"];
/** What backups made before `covers` existed (Sprint 02) carried. */
export const LEGACY_STANDALONE = ["service", "space", "rating_criterion", "character", "franchise", "plan_event", "saved_filter", "goal", "app_setting", "activity_edit"];
export const ecoStamp = nowIso;
