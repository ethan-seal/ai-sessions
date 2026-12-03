---
# claude-sessions-mnf1
title: OpenCode sessions have no stamp that tells search an index row is stale
status: completed
type: task
priority: normal
tags:
    - finding
created_at: 2026-12-01T20:48:26Z
updated_at: 2026-12-03T16:29:18Z
parent: claude-sessions-rcbm
---

**Claim: an OpenCode session's `time_updated` cannot stamp an index of its message text, because OpenCode changes a session's parts without moving the session's time [E3].**

**Found by:** the survey for epic claude-sessions-rcbm, 2026-12-01, which found that the Claude index's stamp rule (size and mtime of a file) has no counterpart for a database table. **If true:** an index of OpenCode text keyed by `session.time_updated` serves stale text; a sound index needs another signal, or none exists and search stays a query over `part` (213 to 345 ms here [E3]).

## Background

OpenCode `search` is one SQL query over `part`: it keeps text parts of sessions that are not archived, tests `json_extract(p.data, '$.text') LIKE`, and groups by session, computing the session's first message once per matched session; after the query a `\b` term is checked in JS against the one text SQLite picked per session. The database is opened read-only and is written by OpenCode, not by this tool [E1]. `part` and `message` carry their own `time_updated`, and rows are deleted with their session [E2]. The Claude and omp indexes (claude-sessions-6e2d) stamp a file by size and mtime and rebuild its rows when either moves; a database has no file stamp per session.

## Evidence

### Code

**E1.** `src/sources/opencode/index.ts` `searchOpencodeSessions` opens the database with `readonly: true`, joins `session`, `message` and `part`, keeps parts of sessions with `time_archived IS NULL` whose `$.type` is `text`, matches `$.text` with `LIKE`, groups by `s.id`, and for a `\b` term then calls `matchesTerm` on the one `match_text` per group.

### Outside

**E2.** OpenCode's database schema, read with `sqlite3 -readonly ~/.local/share/opencode/opencode.db .schema` on 2026-12-01: `part` and `message` each have `time_created` and `time_updated`, and a foreign key to their parent with `ON DELETE CASCADE`.

**E3.** Measured 2026-12-01 on this machine's OpenCode database (218 MB): 340 sessions, 8,200 messages, 34,007 parts of which 5,321 are text holding 4.7 MB; 0 archived sessions. `max(part.time_updated)` is later than `session.time_updated` for 69 sessions and `max(message.time_updated)` for 271. `search` end to end through the source: `functools` 213 ms, `e` 345 ms (339 hits), `zzzqq` 257 ms.

**E4.** 2026-12-03, OpenCode v2.4.1 opening a scratch copy: creates `session_v2`, `session_message`, `session_part`, fills the first two (`session_part` starts empty), sets `kv` `migration.v1-v2` completed; 229 → 434 MB. The real database is unmigrated (newest session 2026-04-30, v1.2.x).

**E5.** Operations through `opencode serve`'s API on the copy with a fake local model, each between two per-session snapshots of the answer's columns, the v1 rows and a text hash.

**E6.** A fake reply streamed over 5 s: its text row stays empty until it ends or is interrupted; `session_v2.time_updated` follows by 8 to 12 ms.

**E7.** Read-only open plus one query, median of 5 warm runs, ms:

| Query | `functools` | `e` (339 sessions) | `zzzqq` |
|---|---|---|---|
| Today's query on v1 tables, real database | 172 | 230 | 173 |
| v2, bare | 362 | 389 | 343 |
| v2, with the first-message subquery | 373 | 410 | 349 |
| v2, bare, `m.data LIKE $pattern` before `json_each` | 96 | 311 | 56 |
| `SELECT id, time_updated, time_archived FROM session_v2` | 0 | 0 | 0 |

## Question

Which signal says that a session's text rows were added, changed or deleted: one per-session value an index can compare, or none? Answer it against a scratch copy of OpenCode's data directory (`XDG_DATA_HOME=/tmp/oc-scratch`): add a message, edit a part by continuing a session, compact a session, archive a session, delete a message, delete a session. After each, record whether `session.time_updated`, `max(message.time_updated)`, `max(part.time_updated)` or `count(*)` per session moved, with the query. Then time a bare candidate query over the 4.7 MB of text, and the same with the first-message subquery, against the 213 to 345 ms above; an index must also hold or look up each session's archived state.

## Answer

**The claim holds for the tables `search` reads, but OpenCode 2 stops writing them. In the tables it writes, `session_v2.time_updated` is the stamp: it moved after every change to a session's text, and a deleted session loses its row [E4, E5, E6].**

OpenCode 2 migrates the database into `session_v2`, `session_message` and `session_part` on first open [E4]. Afterwards none of the six operations added or changed a row of `session`, `message` or `part`; archive left `session.time_archived` null; deleting a migrated session left its v1 row, 427 messages and 1,616 parts [E5]. The tool would list deleted and archived sessions and miss everything made after the migration: claude-sessions-xd0p.

Per session, in OpenCode 2's tables [E5]:

| Operation | `session_v2.time_updated` | `max(session_message.time_updated)` | `max(session_part.time_updated)` | `count(*)` messages | Text changed |
|---|---|---|---|---|---|
| Add a message, new session | moved | moved | moved | +3 | yes |
| Continue a migrated session | moved | moved | moved | +3 | yes |
| Compact | moved | moved | same | +2 | no; summary in a `compaction` row |
| Archive | moved, with `time_archived` | same | same | same | no |
| Delete a message (revert, commit) | moved at stage and at commit | moved back | moved back | −3 | yes |
| Delete a session | row gone, with 5 child sessions | rows gone | rows gone | rows gone | yes |

- No operation rewrote a message or part row made before it, so the text of old rows only changes with a new row or a delete.
- `max(…time_updated)` moves backwards on a delete, and `count(*)` moves on rows without text (`idle`, `model-switched`); neither is a stamp. `session_v2.time_updated` also moves without a text change (revert stage, archive, model switch): an extra re-index, not a stale one.
- A reply's text is written once, when it ends or is interrupted, and `session_v2.time_updated` is set after that write [E6].
- Archive state is on the same row, so the stamp query also answers it, in under 1 ms for 340 sessions [E7].
- Not tested: edits by tools other than OpenCode, and a revert left staged, whose messages stay in the tables until commit.

A scan of OpenCode 2's text costs 343 to 410 ms, slower than today's 172 to 230 ms over v1, because migrated assistant text sits inside 172 MB of assistant-message JSON [E7]. An index pays the stamp query, under 1 ms, plus a lookup not timed here; the second branch below applies: claude-sessions-20z7.

## Then

- If a signal exists and the candidate query is no faster than the current one: a task, "Search OpenCode text parts with a cheaper query", with the measured cost.
- If a signal exists and an index is faster: a task, "Search OpenCode sessions through an index in the cache", blocked by claude-sessions-6e2d and claude-sessions-oi4q.
- If no signal exists: scrap this bean, with the answer as the reason.

## Summary of Changes

Answered on a scratch copy: OpenCode 2 stops writing the v1 tables; `session_v2.time_updated` is the per-session stamp. Filed claude-sessions-xd0p (bug: read OpenCode 2's tables) and claude-sessions-20z7 (index task, blocked by it).
