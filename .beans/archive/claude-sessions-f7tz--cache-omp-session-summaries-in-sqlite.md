---
# claude-sessions-f7tz
title: Cache omp session summaries in SQLite
status: completed
type: task
priority: normal
created_at: 2026-12-01T20:48:26Z
updated_at: 2026-12-02T21:51:38Z
parent: claude-sessions-rcbm
blocked_by:
    - claude-sessions-6e2d
    - claude-sessions-255e
    - claude-sessions-gk27
    - claude-sessions-n6z6
---

## Review

**Decision: Keep what `list` shows for each omp session in omp's own cache file, so omp session files that have not changed are not read again.**
- A session's saved entry is reused only while its file's size and modification time are unchanged and ai-sessions has not been upgraded to read sessions differently; the same cache Claude Code sessions use
- omp's part of `list` takes about 0.9 s today [E3]; from the second run it only checks each file's size and time. `list` runs every source at once, so it is as fast as the slowest source
- `show` and `resume` find their session through the same listing and use the cache too; `search` and transcripts read omp files as today

| Situation | What you'll see |
|---|---|
| First `list`, `show` or `resume` after upgrading, or after deleting the cache directory | The usual result, as slow as today; `~/.cache/ai-sessions/omp.sqlite` is created |
| Later runs | The same sessions; omp's part at least three times faster on this machine |
| A session file that grew or was rewritten | It is read again on the next run and shows its new contents |
| The cache file cannot be opened or written | The same list at today's speed, no error |

**Breaks or can't be undone:** nothing. A new cache file; deleting the cache directory is safe.

**Not in this bean:** omp `search` through the cache (claude-sessions-3zbg); the Codex cache (claude-sessions-hh26); Claude's cache, unchanged.

**My choices, unconfirmed:** the file name `omp.sqlite`, beside Claude's `sessions.sqlite`; "at least three times" for omp's discovery time as the bar.

**Background**: omp discovery reads and parses every session file on each run [E1]. A failed read must not look like a file with no session [E2]. The summary store (claude-sessions-6e2d) takes a parser returning `unreadable`, `no-session` or `session`; claude-sessions-gk27 shares the loop that lists, prunes and adds project directories.

## The edit

### Commit 1: Tell an unreadable omp session file apart from one with no session

`parseOmpFile(path)` is `parseSessionFile` (claude-sessions-gk27) over omp's record parser and `summarizeOmpSession`, giving `unreadable`, `no-session` or the session without its project directory (claude-sessions-255e). Discovery keeps only `session` results. Output is unchanged.

### Commit 2: Summarise omp sessions through the cache

`createOmpSource(sessionsDir, cacheFile)` opens a summary store on `sourceCacheFile("omp")` when first needed, with `parseOmpFile` and a version constant. Its comment lists what a summary depends on and says to bump it when that changes: the omp record parser, `summarizeOmpSession`, `ompEntries`, `singleLine`, `readFileBytes` and `parseJsonlBytes`. Discovery calls `summarizeListed` with an omp project-directory function. Every caller of `createOmpSource`, `ompSource` and the tests, passes a cache file; tests pass a scratch one. README's configuration section names the file.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/sources/omp` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) a missing file and a mode-000 file (skipped as root) are `unreadable`; an empty file and a file with records but no user text are `no-session`.
- [ ] (commit 2) cached equals fresh: after every step of claude-sessions-255e's generated histories, `list` through a cache file equals `list` through a new cache file. `SEED=<n>` replays one.
- [ ] (commit 2) a file appended after its row was written, and one rewritten at the same size (omp rewrites its leading title record), are read again; an unchanged file is not.
- [ ] (commit 2) a row from another version is read again; a deleted file's row is dropped; an unlistable top directory drops none.
- [ ] (commit 2) a cache path that is a directory gives the same list and no error.

### Manual

- Baseline, measured 2026-12-01: omp discovery took 851 ms and 1,000 ms over 96 session files. After the change the second run is at least three times faster and prints the same sessions (`diff` of JSON prints nothing).
- Negative: delete the `prune` call locally; the deleted-file test fails. Restore it.

---

## Evidence

### Code

**E1.** `src/sources/omp/index.ts` `discoverSessions` calls `readJsonlObjects` and `summarizeOmpSession` on every file at every call.

**E2.** `src/shared/jsonl.ts` `readJsonlObjects` returns `[]` when the file cannot be read.

### Outside

**E3.** Measured 2026-12-01 on this machine: omp discovery 851 and 1,000 ms for 96 session files under `~/.omp/agent/sessions` (972 MB with nested subagent runs).
