---
# claude-sessions-mnf1
title: OpenCode sessions have no stamp that tells search an index row is stale
status: draft
type: task
priority: normal
tags:
    - finding
created_at: 2026-12-01T20:48:26Z
updated_at: 2026-12-01T21:21:17Z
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

**E3.** Measured 2026-12-01 on this machine's OpenCode database (218 MB): 340 sessions, 8,200 messages, 34,007 parts of which 5,321 are text holding 4.7 MB; 0 archived sessions. `max(part.time_updated)` is later than `session.time_updated` for 69 sessions and `max(message.time_updated)` for 271. `search` through the source, which covers opening the database, the query with its first-message subquery per matched session, and the JS filter: `functools` 213 ms, `e` 345 ms (339 hits), `zzzqq` 257 ms.

## Question

Which signal says that a session's text rows were added, changed or deleted: one per-session value an index can compare, or none? Answer it against a scratch copy of OpenCode's data directory (`XDG_DATA_HOME=/tmp/oc-scratch`): add a message, edit a part by continuing a session, compact a session, archive a session, delete a message, delete a session. After each, record whether `session.time_updated`, `max(message.time_updated)`, `max(part.time_updated)` or `count(*)` per session moved, with the query. Then time a bare candidate query over the 4.7 MB of text, and the same with the first-message subquery, against the 213 to 345 ms above; an index must also hold or look up each session's archived state.

## Answer

## Then

- If a signal exists and the candidate query is no faster than the current one: a task, "Search OpenCode text parts with a cheaper query", with the measured cost.
- If a signal exists and an index is faster: a task, "Search OpenCode sessions through an index in the cache", blocked by claude-sessions-6e2d and claude-sessions-oi4q.
- If no signal exists: scrap this bean, with the answer as the reason.
