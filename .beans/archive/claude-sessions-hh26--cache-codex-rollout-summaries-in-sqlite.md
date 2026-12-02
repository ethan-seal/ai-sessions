---
# claude-sessions-hh26
title: Cache Codex rollout summaries in SQLite
status: completed
type: task
priority: normal
created_at: 2026-12-01T20:48:26Z
updated_at: 2026-12-02T22:04:58Z
parent: claude-sessions-rcbm
blocked_by:
    - claude-sessions-6e2d
    - claude-sessions-dq9u
    - claude-sessions-gk27
    - claude-sessions-n6z6
---

## Review

**Decision: Keep what `list` shows for each Codex rollout file in Codex's own cache file, so unchanged rollouts are not read again.**
- A rollout is read again only when its size or modification time changes, or after an ai-sessions update that changes what `list` shows; the same cache Claude Code sessions use
- It speeds up `list` when `~/.codex/state_5.sqlite` is absent, cannot be opened, or lists no unarchived threads, and `search` results for sessions that file does not list [E1]
- With the database in use `list` is unchanged; it takes about 2 ms here [E3]

| Situation | What you'll see |
|---|---|
| First `list` without the database, or after deleting the cache directory | The usual list, as slow as today; `~/.cache/ai-sessions/codex.sqlite` is created |
| Later `list` without the database | The same list, at least three times faster |
| A rollout that grew or was rewritten | It is read again on the next `list`, which shows its new contents |
| The cache file cannot be opened or written | The same list at today's speed, no error |

**Breaks or can't be undone:** nothing. A new cache file; deleting the cache directory is safe.

**Not in this bean:** Codex `search` through an index (claude-sessions-50oq); how `list` reads the state database, unchanged; omp (claude-sessions-f7tz).

**My choices, unconfirmed:** the file name `codex.sqlite`; "at least three times" as the bar; sessions that come from the state database are not cached; rows written by `search` for rollouts the database lacks stay until a `list` without the database prunes them, which costs disk and no wrong result.

**Background**: a failed read must not look like a file with no session [E2]. The summary store (claude-sessions-6e2d) takes a parser returning `unreadable`, `no-session` or `session`; claude-sessions-gk27 shares the loop that lists, prunes and adds project directories, and claude-sessions-dq9u makes the project directory a step after parsing. A session keeps its `cwd` and `backingRef`, so its project directory can be rebuilt on every read.

## The edit

### Commit 1: Tell an unreadable Codex rollout apart from one with no session

`parseCodexFile(path)` is `parseSessionFile` (claude-sessions-gk27) over Codex's record parser and `parseCodexSession`, giving `unreadable`, `no-session` or `session`. `readCodexRecords` stays for transcripts. Discovery and search keep only `session` results. Output is unchanged.

### Commit 2: Summarise Codex rollouts through the cache

`createCodexSource(sessionsDir, stateDb, cacheFile)` opens a summary store on `sourceCacheFile("codex")` when first needed, with `parseCodexFile` and a version constant. Its comment lists what a summary depends on and says to bump it when that changes: the Codex record parser, `parseCodexSession`, `codexSearchEntry`, `isMetaOrCommand`, `singleLine`, `readFileBytes` and `parseJsonlBytes`. The two places that parse a rollout ask the store; discovery without database rows calls `summarizeListed`. README's configuration section names the file.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/sources/codex` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) a missing file and a mode-000 file (skipped as root) are `unreadable`; an empty file and a file with records but no user text are `no-session`.
- [ ] (commit 2) cached equals fresh: after every step of claude-sessions-dq9u's generated histories, `list` and `search` through a cache file equal those through a new cache file. `SEED=<n>` replays one.
- [ ] (commit 2) a rollout appended after its row was written, and one rewritten at the same size, are read again; an unchanged one is not.
- [ ] (commit 2) a row from another version is read again; a deleted rollout's row is dropped by a `list` without the database; an unlistable top directory drops none.
- [ ] (commit 2) a cache path that is a directory gives the same list and no error.

### Manual

- Baseline, measured 2026-12-01 over a copy of `~/.codex/sessions` as `CODEX_HOME` with no database: discovery 358 and 216 ms for 91 sessions. After the change the second run is at least three times faster and prints the same sessions (`diff` of JSON prints nothing).
- Negative: delete the `prune` call locally; the deleted-rollout test fails. Restore it.

---

## Evidence

### Code

**E1.** `src/sources/codex/index.ts` `discoverCodexSessions` calls `parseCodexSession` for each rollout path when `getCodexSessionsFromDb` returns nothing, and `searchCodexSessions` calls it for a hit whose file is not among the discovered sessions.

**E2.** `src/sources/codex/index.ts` `readCodexRecords` is `readJsonlObjects`, which in `src/shared/jsonl.ts` returns `[]` when the file cannot be read.

### Outside

**E3.** Measured 2026-12-01 on this machine: with `~/.codex/state_5.sqlite`, discovery 3 and 1 ms for 94 sessions; with a copy of `~/.codex/sessions` as `CODEX_HOME` and no database, 358 and 216 ms for 91 sessions (55 MB, 93 rollout files).
