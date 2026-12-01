---
# claude-sessions-xm7f
title: Cache Claude session summaries in SQLite
status: completed
type: task
priority: normal
created_at: 2026-11-22T16:05:10Z
updated_at: 2026-12-01T19:38:26Z
blocked_by:
    - claude-sessions-jkd0
---

## Review

**Decision: Save what `list` shows for each Claude Code session in a SQLite file and re-read only session files that changed.**
- those details stay saved between runs; a session file is read again only when its size or modification time has changed
- `list`, `show`, `resume` and `search` print the same output; `list` drops from about 3.5 s to well under a second once the cache is filled
- Claude Code sessions only; OpenCode and Codex are read as today

| Situation | What you'll see |
|---|---|
| First run, or after deleting the cache directory | Same output, about as slow as today, while every session is read and saved |
| Later runs | Same output; `list` in under 0.5 s |
| A session was added, grew or was deleted since the last run | That session shows up updated |
| The cache file cannot be opened or written | Same output at today's speed, no error |

**Breaks or can't be undone:** nothing. One new directory, safe to delete at any time.

**Not in this bean:** making the Claude source testable (claude-sessions-jkd0, a blocker); telling an unreadable session file apart from one with no session (claude-sessions-psrs, a blocker); the search index (claude-sessions-vdwg); caching OpenCode or Codex (not planned); parsing only the appended part of a grown file (not planned).

**My choices, unconfirmed:** the cache file is `$XDG_CACHE_HOME/ai-sessions/sessions.sqlite`, defaulting to `~/.cache/ai-sessions/sessions.sqlite`; no option to bypass or rebuild the cache, deleting the `ai-sessions` cache directory does that; a cache that cannot be used is skipped silently.

**Background**: `discoverClaudeSessions` in `src/sources/claude/index.ts` fully parses every session file on every run, keeping nothing between runs [E1], and `searchClaudeFile` fully parses each file that has a match, for its summary [E2]. `list`, `show` and `resume` get their sessions from discovery [E3]. A session's project directory comes from its `cwd`, or, without one, from its directory name checked against the filesystem [E4]. Two other sources already use `bun:sqlite` [E5].

## The edit

### Commit 1: Cache Claude session summaries in SQLite

A summary store: one row per session file, holding what parsing gave without `projectDir` (or no session), the file's size and mtime from just before the read, and the cache version.

- `openSummaryStore(file)` returns a store that parses every file, as today, when the database is unusable. Its methods never throw, so a database error never drops the Claude source.
- `store.summary(path)` parses the file only when its row is missing or its size, mtime or version differ (rules 2, 3).
- `store.prune(paths)` deletes rows for paths not given; discovery calls it with every path found, unless the projects directory could not be listed.
- Discovery maps each path through `summary`; search calls it instead of `parseClaudeSession` [E2].

Rules: store a no-session result, so it is not re-parsed every run, never an unreadable one; WAL mode with a busy timeout.

## Why it holds

**Property:** a summary served from a row is the summary of the file as it is now, whenever the file's size and mtime and the code's version equal the row's.

**Worked case:**
```
run A: stat file → 100 bytes
       Claude Code appends → 150 bytes
run A: parse (sees 150 bytes), store with size 100
run B: stat → 150 ≠ 100 → parse again
```
Stat after reading would store 150 against content that may predate the append, and the row would never be refreshed.

1. **File only**: a row holds only what comes from the file's bytes; the project directory, which depends on `HOME` and on which directories exist, is computed when the row is read [E4].
2. **Stamp before a successful read**: a row is written only from a read that succeeded after its size and mtime were taken, with mtime in nanoseconds (`stat(path, { bigint: true })`; a millisecond double cannot tell writes ~244 ns apart). So the stamp is never newer than the content parsed, and any later change moves it: Claude Code only appends, and a rewrite updates mtime.
3. **Version per row**: each row carries the cache version, a constant bumped whenever what parsing gives changes, so a row written under another version, even by a run at the same time, is parsed again.

**Not covered:** a change that leaves both size and nanosecond mtime as they were (`touch -r`, or a filesystem with coarse timestamps); the row stays stale until the cache directory is deleted.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/sources/claude` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) cached discovery equals the generator's expected sessions after every step of histories from claude-sessions-jkd0's generator, one store kept across the steps. `SEED=<n>` replays one history.
- [ ] (commit 1) a file appended while it is being parsed is parsed again on the next run.
- [ ] (commit 1) a row written by another version, including one written after this run opened the cache, is parsed again.
- [ ] (commit 1) a file that cannot be read (mode 000) gets its summary once it becomes readable.
- [ ] (commit 1) a cache path that is a directory, or a file that is not a database → discovery returns the full-parse result.

### Manual

- Baseline, measured 2026-11-21 on 6,417 session files (1.6 GB): `time bun src/index.ts list` takes 3.5 s; a stat of every file took 6 ms and listing the directories 66 ms. After the change, the second run takes under 0.5 s, and `bun src/index.ts list` prints the same output as `XDG_CACHE_HOME=$(mktemp -d) bun src/index.ts list`.
- Negative: move the stat after the read; the append test fails.

### Code review

- Each rule in Why it holds holds in the finished code.

## Other steps

- [ ] (commit 1) A comment by the store code states the property and the three rules.
- [ ] (commit 1) README "Configuration" names the cache directory and says deleting it is safe.

## Do not

- Change what parsing a file gives (`parseClaudeRecords`, `readJsonlObjects`, `parseJsonLine` or anything they call) without bumping the cache version: old rows are served silently (rule 3).
- Pass bytes search already read into the store: their stat would come after the read (rule 2).
- Put anything looked up outside the file into a row (rule 1).
- Store mtime as `mtimeMs` (rule 2).

---

## Evidence

### Code

**E1.** `src/sources/claude/index.ts` `discoverClaudeSessions` keeps no state and runs `parseClaudeSession` on every path from `getClaudeJsonlPaths`, and `parseClaudeSession` parses every line through `readJsonlObjects`.

**E2.** `src/sources/claude/index.ts` `searchClaudeFile` calls `parseClaudeSession` on each file that has a match.

**E3.** `src/commands/list.ts`, `src/commands/show.ts` and `src/commands/resume.ts` each get sessions through `discoverSessions`.

**E4.** `src/sources/claude/index.ts` `parseClaudeRecords` sets `projectDir` to `tildify(cwd)`, or, when no user record has a `cwd`, to `dirNameToPath` of the file's directory name, which tests candidate paths with `existsSync`; `tildify` in `src/shared/paths.ts` rewrites against `HOME`. Every other field comes from the records or the path.

### Lists

**E5.** Exactly two source files import `bun:sqlite`.
```sh
rg -l 'bun:sqlite' src | sort
```
```expect
src/sources/codex/index.ts
src/sources/opencode/index.ts
```
