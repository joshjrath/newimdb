# Sprint 04 data model (schema v30–v33)

Every change is additive except migration 30, a **verified rebuild** that widens three CHECK
lists. Existing ids, timestamps, relationships and values are never rewritten: new columns have
defaults, and nothing back-fills or normalises old rows. Generated from a migrated fictional copy.

## Migrations

| # | Kind | Summary |
|---|---|---|
| 30 | verified rebuild | `arena_match.subject` and `board_entry.entity` accept `story_part`, `moment`, `game_item`, `lore`; `media_relation.relation` accepts `companion`, `alternate_timeline`, `user_defined`. Rows are copied, digested table-by-table and compared before the swap; any mismatch rolls back. |
| 31 | additive | Anime hierarchy, viewing orders, episode intelligence, adaptation mapping, credits, themes, language prefs; character versions/aliases/first appearances; lore; Rating Lab; games; collection and challenge columns. |
| 32 | additive | Moments, memories, wiki, Hall of Fame, Specular Awards; recently-deleted columns on `undo_entry`; FTS5 `search_index`; metadata-review dismissals. |
| 33 | additive | Offline sync receipts, passkeys, WebAuthn challenges, push subscriptions, import batches, Ecosystem Bridge tables. |

Before the first pending migration the app writes `backups/…auto-before-schema-N.db` and verifies
it is an exact copy (opened read-only: integrity, foreign keys, contents); without a verified
copy it refuses to migrate.

## New tables

| Table | Columns |
|---|---|
| `story_part` | id, uid, media_id, franchise_id, parent_id, kind, name, position, canon, continuity, source, certainty, note, created_at, updated_at |
| `story_part_range` | id, part_id, from_episode_id, to_episode_id, from_unit_id, to_unit_id, position |
| `viewing_order` | id, uid, media_id, franchise_id, name, kind, source, certainty, note, created_at, updated_at |
| `viewing_order_item` | id, order_id, position, media_id, segment_id, episode_id, part_id, unit_id, note |
| `episode_meta` | episode_id, canon, source, source_name, certainty, broadcast_on, updated_at |
| `episode_review` | episode_id, body, note, spoiler, created_at, updated_at |
| `episode_rewatch` | id, uid, episode_id, watched_on, rating, note, created_at |
| `adaptation_map` | id, uid, media_id, episode_id, part_id, source_media_id, from_unit_id, to_unit_id, from_label, to_label, precision, source, anime_original, note, created_at, updated_at |
| `credit` | id, media_id, character_id, person, role, language, source, position, favorite |
| `theme_song` | id, uid, media_id, segment_id, kind, number, title, artist, episodes, rating, favorite, note, source, created_at |
| `media_pref` | media_id, audio, languages, note, updated_at |
| `character_relation` | id, character_id, other_id, relation, media_id, reveal_episode_id, reveal_unit_id, note, created_at |
| `lore_entity` | id, uid, franchise_id, kind, name, aliases, description, image_url, reveal_media_id, reveal_episode_id, reveal_unit_id, note, created_at, updated_at |
| `lore_link` | id, entity_id, subject, subject_id, relation, reveal_episode_id, reveal_unit_id, note, created_at |
| `subject_rating` | subject, subject_id, rating, review, favorite, created_at, updated_at |
| `subject_score` | subject, subject_id, criterion, score, note, updated_at |
| `rating_template` | id, uid, name, subject, kinds, criteria, is_default, created_at, updated_at |
| `rating_history` | id, subject, subject_id, criterion, score, context, recorded_at, note |
| `game_item` | id, uid, media_id, run_id, parent_id, kind, title, position, optional, state, done_at, spoiler, note, source, created_at, updated_at |
| `run_detail` | run_id, difficulty, mode, main_status, optional_percent, achievements_done, achievements_total, ending, platform, mods, updated_at |
| `moment` | id, uid, media_id, segment_id, episode_id, unit_id, part_id, game_item_id, position_label, timestamp_sec, kind, title, description, quote, rating, favorite, spoiler, tags, link_url, note, created_at, updated_at |
| `moment_character` | moment_id, character_id |
| `moment_list` | id, uid, name, note, created_at, updated_at |
| `moment_list_item` | list_id, moment_id, position |
| `memory` | id, uid, title, body, kind, date_precision, on_day, to_day, place, favorite, share_ash, created_at, updated_at |
| `memory_link` | memory_id, subject, subject_id |
| `wiki_note` | id, uid, slug, title, body, kind, verification, subject, subject_id, reveal_media_id, reveal_episode_id, reveal_unit_id, tags, business_relevant, created_at, updated_at |
| `wiki_link` | note_id, subject, subject_id |
| `wiki_revision` | id, note_id, title, body, saved_at |
| `hall_of_fame` | id, uid, category, subject, subject_id, position, note, inducted_on, created_at |
| `award_ceremony` | id, uid, name, year, from_day, to_day, status, note, finalized_at, created_at, updated_at |
| `award_category` | id, ceremony_id, name, subject, kinds, position, note |
| `award_nominee` | id, category_id, subject, subject_id, status, position, note, created_at |
| `search_index` | kind, ref, title, body |
| `review_dismissal` | key, dismissed_at |
| `sync_receipt` | op_id, device_id, action, args_hash, status, result, received_at |
| `passkey` | id, credential_id, public_key, counter, transports, name, created_at, last_used_at, revoked_at |
| `webauthn_challenge` | id, challenge, kind, created_at, expires_at |
| `push_subscription` | id, endpoint, keys, label, created_at, revoked_at |
| `import_batch` | id, uid, source, label, status, summary, undo_token, created_at, applied_at, rolled_back_at |
| `bridge_connection` | id, uid, app, label, base_url, status, protocol_version, inbound_token_hash, outbound_token_enc, token_expires_at, created_at, updated_at, revoked_at |
| `bridge_scope` | connection_id, scope, direction, granted_at, revoked_at |
| `bridge_event` | id, event_id, connection_id, direction, type, resource, resource_id, origin_app, lineage, payload, payload_hash, status, error, attempts, created_at, processed_at |
| `bridge_cursor` | connection_id, stream, cursor, updated_at |
| `bridge_record` | id, connection_id, origin_app, origin_id, kind, data, version, received_at, updated_at, deleted_at |
| `bridge_nonce` | nonce, seen_at |

## New columns on existing tables (all with defaults; old rows unchanged)

| Table | Columns |
|---|---|
| `import_record` | batch_id, fields |
| `media_detail` | subtype, track_template |
| `media_access` | condition, price_cents, currency, acquired_on, wishlist, collector, shelf |
| `rating_criterion` | description |
| `character` | aliases, version_label, version_of, franchise_id |
| `character_role` | first_segment_id, first_episode_id, first_unit_id, first_certainty, continuity |
| `goal` | title, kind, ref, starts_on, ends_on, completed_at, archived_at, note |
| `undo_entry` | entity, entity_id, expires_at |

## How each new record type is protected

| Concern | Where |
|---|---|
| JSON backup (v3) | `src/lib/repo/ecoBackup.ts` `ECO_TABLES`: every personal table above, with stable references (uids, or natural keys) instead of raw ids, so a backup restores into a different library. Polymorphic tables (arena, boards, subject ratings/scores, links) are re-created library-first on merge so newer values are never overwritten. |
| Full backup | `scripts/full-backup.ts`: SQLite online backup of the whole file + uploads. |
| Inventory / fingerprints | `src/lib/backup/inventory.ts`: 48 Sprint 04 domains, each fingerprinted by stable references. |
| Not personal (excluded from fingerprints, rebuilt or short-lived) | `search_index*` (derived), `webauthn_challenge` (5-minute one-time), `bridge_nonce` (replay window), `sync_receipt` (idempotency receipts), `push_subscription` (per-device secrets; not backed up). |
| Never exported | Bridge tokens: inbound tokens are stored only as hashes; outbound tokens are AES-256-GCM encrypted with `BRIDGE_SECRET_KEY` and left out of every backup. |
| Tests | `tests/sprint04Records.test.ts`: one of every record type; every table is covered by a backup spec or explicitly volatile; exact replace round-trip, idempotent merge, Sprint 03 backup compatibility, newer polymorphic value kept on merge. |

## Conventions kept from earlier sprints
- Ratings are 0.5–5 in half steps everywhere (titles, arcs, episodes, characters, themes, bosses).
- The overall title rating lives only on `review`; Rating Lab, arc, episode and character ratings
  never change it.
- `continuity` NULL, `''` and `'main'` all mean the main continuity.
- `provenance`/`source` + `certainty` on anything that came from a provider or a guess
  (`exact` / `approximate` / `user` / `unknown`); nothing is invented to fill a gap.
