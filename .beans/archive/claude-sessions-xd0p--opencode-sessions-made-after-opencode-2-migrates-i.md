---
# claude-sessions-xd0p
title: OpenCode sessions made after OpenCode 2 migrates its database are missing from list and search
status: completed
type: bug
priority: high
created_at: 2026-12-03T16:28:01Z
updated_at: 2026-12-03T17:02:29Z
---

## Review

**Symptom**: once OpenCode 2 has opened `~/.local/share/opencode/opencode.db`, `ai-sessions list` misses sessions made afterwards, `search` misses their text, and a session deleted in OpenCode is still listed and shown [E6]. Messages added to old sessions and later archives never reach the tables the tool reads either [E4]. This machine runs OpenCode v2.4.1; the real database is not migrated yet, so this starts the next time OpenCode runs.

**Decision: once OpenCode 2 has opened your OpenCode database, `list`, `search` and `show` read sessions from where OpenCode 2 keeps them.**
- Before that, they read them as they do today.

| Situation | What you'll see |
|---|---|
| Database not yet opened by OpenCode 2 | Same as today |
| Database OpenCode 2 has opened | Sessions, messages, tool calls, archive state and deletions as OpenCode 2 shows them |

**Breaks or can't be undone:** nothing; the database is still opened read-only.

**Not in this bean:** an index of OpenCode text (claude-sessions-20z7).

**Root cause**:
1. `discoverOpencodeSessions`, `searchOpencodeSessions` and `loadOpencodeTranscript` query only `session`, `message` and `part` [E1].
2. OpenCode 2 copies those rows into `session_v2` and `session_message`, records `kv` `migration.v1-v2` as `{"phase":"completed"}`, and from then on writes only its own tables [E4].

**Reproduction**: copy the database to `/tmp/oc-scratch/opencode/opencode.db` with `sqlite3 -readonly … ".backup …"`, run any `opencode` command with `XDG_DATA_HOME=/tmp/oc-scratch`, create a session in it, link the copy at `/tmp/oc-home/.local/share/opencode/opencode.db`, and run the tool with `HOME=/tmp/oc-home XDG_CACHE_HOME=/tmp/oc-home/.cache` so the other sources' real caches are not pruned.

## The edit

### Commit 1: Read OpenCode message text from one SQL source

Behaviour-preserving, `src/sources/opencode/index.ts`. `FIRST_MESSAGE_SQL` and `searchOpencodeSessions` each spell out where v1 text lives (`message` JOIN `part`, `$.type = 'text'`, role from `m.data`). Pull those rows (`session_id`, `role`, message order, part order, `text`) into one SQL fragment; the first message takes its earliest `user` row, search filters it by `text LIKE $pattern` and groups by session.

### Commit 2: Read OpenCode 2's tables once it has migrated

Inside the `readOpencodeRows` callback, so a locked database is still reported [E3], pick the variant by `kv` `migration.v1-v2` having `$.phase = 'completed'`; otherwise read v1, whose rows are complete until then. `loadOpencodeTranscript` uses the same helper.

OpenCode 2's layout [E5]:
- user text: `session_message` `type = 'user'`, `$.text`;
- assistant text and tool calls: items of `$.content[]` (copied from v1), or `session_part` rows by `ordinal` (written by OpenCode 2, `$.content` then `[]`);
- a tool item is `{type: "tool", id, name, state: {status, input, content[] | error}}`;
- sessions in `session_v2`, archived when `time_archived` is set, `title` nullable; messages ordered by `seq`.

The v2 text fragment unions the three text places, with `m.data LIKE $pattern` before `json_each`: 56 to 311 ms, against 343 to 389 ms without it and 172 to 230 ms today [E7]. `show` and `resume` look sessions up in `discoverSessions` [E2], so archived ones stay unshowable, as today.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/sources/opencode` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) A new `src/sources/opencode/index.test.ts` over a generated v1 database pins `list`'s first messages, `search` hits with their role and text, and `show`'s entries; it passes before and after the commit.
- [ ] (commit 2) Over a generated migrated database: a session with user text, `$.content[]` text and a tool item, and `session_part` text and a tool row, is listed, found by each text, and shown in order with both tool calls; an archived session and a session only in the v1 tables are not listed.
- [ ] (commit 2) A database with v2 tables whose `migration.v1-v2` phase is not `completed` reads the v1 tables.

### Manual

- The reproduction lists and finds the new session; a session archived in OpenCode is not listed; `show` of a session deleted in OpenCode prints `Session not found`.

## Do not

- Do not merge rows from the v1 and v2 tables: after the migration every v1 session is also in `session_v2`, and the v1 copy is stale.
- Do not open the real database with OpenCode 2 to test; use a scratch copy.

---
## Evidence

### Code

**E1.** `src/sources/opencode/index.ts`: `FIRST_MESSAGE_SQL`, `discoverOpencodeSessions` and `searchOpencodeSessions` read `session`, `message` and `part`; `loadOpencodeTranscript` reads `message` and `part`.

**E2.** `src/commands/show.ts` and `src/commands/resume.ts` look the id up in `discoverSessions`; `show.ts` prints `Session not found: <id>`.

**E3.** `src/foreign-database.test.ts` builds an OpenCode database with only `session(id TEXT)`, locks it, and expects "database is locked" on stderr. `readOpencodeRows` (`src/sources/opencode/index.ts`) runs its callback in one read-only transaction (`src/shared/sqlite.ts`).

### Outside

**E4.** claude-sessions-mnf1's answer, 2026-12-03: OpenCode v2.4.1 migrated a scratch copy, filling `session_v2` (345 rows) and `session_message` (8,502) and leaving `session_part` empty. Over six operations no v1 row was added or changed; archiving left `session.time_archived` null; deleting a migrated session left its v1 rows.

**E5.** Same copy, `sqlite3 -readonly`: `.schema session_v2`, `.schema kv`, and `type`, `data` of `session_message` and `session_part` rows, including a `read` call made by a fake local model (`session_part` `type = 'tool'`, `call_id` = the item's `id`) and a migrated `$.content[]` tool item.

**E6.** Against that copy, `HOME=/tmp/oc-home bun src/index.ts list` listed `ses_344ef4d68ffef4GHGx8z4ksdhi`, deleted in OpenCode, and not the new `ses_dc34a5a93ffeLpUILHU8J61uXf`; `search pineapple` missed the new session's reply; `show ses_344ef4d68ffef4GHGx8z4ksdhi` printed the deleted session.

**E7.** Timings in claude-sessions-mnf1's answer.
