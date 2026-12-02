---
# claude-sessions-l8mo
title: Query the files that Claude sessions edited with files
status: draft
type: feature
priority: normal
created_at: 2026-12-01T21:40:03Z
updated_at: 2026-12-02T00:32:43Z
parent: claude-sessions-zefk
blocked_by:
    - claude-sessions-nmlj
    - claude-sessions-62i8
---

## Review

**Decision: a new `files <path>` command lists the Claude sessions that edited or wrote a file, or any file below a directory.**
- Answers "which conversation touched this file?" for any file or folder.
- Built from `Edit` and `Write` tool calls that succeeded, in the session and in its subagents; Claude Code only.
- Nothing else about `list`, `show` or `search` changes.

| Situation | What you'll see |
|---|---|
| `files src/domain/search.ts` (relative to the current directory, absolute, or `~/…`) | `Found 3 sessions that changed ~/Programming/ai-sessions/src/domain/search.ts:`, then per session, newest edit first, its `list` line and `    edited 4×, written 1×, last 2026-11-30 10:40` |
| `files src/sources/` or any directory path | The same for every file below it; each session's line ends `across 5 files` |
| Nothing matches | `No session changed <path>`, exit 1 |
| No argument | `Usage: ai-sessions files <path>`, exit 1 |

**Breaks or can't be undone:** nothing; the first run after upgrading is slower because it rereads every session file once.

**Not in this bean:** omp and Codex sessions (claude-sessions-kuzt); OpenCode (claude-sessions-mnf1); files changed by `Bash` (`sed -i`, redirects, `git checkout`); `MultiEdit` and `NotebookEdit`, which this history has none of [E3]; where in a session the edit is (claude-sessions-uegy).

**My choices, unconfirmed:** the name `files`; a path matches itself and everything below it, so `src/` and `src` give the same answer; the path is compared as written in the tool call after resolving `~/` and the current directory, with no symlink resolution; times are the calls' own.

**Background**: Claude Code records a file change as an `Edit` or `Write` tool call whose `input.file_path` is an absolute path; the result comes in a later record with the same `tool_use_id` and `is_error: true` when the call failed [E3]. `ToolResultBlock` declares no `is_error`, and no source reads `file_path` [E2]. Subagents made most of the edits: their files outnumber the sessions' that hold any [E3]. The summary store is stamped per file and pruned to session files only [E1]; the commit bean (claude-sessions-nmlj, the blocker) adds a `commits` table of its own over session and subagent files, and claude-sessions-62i8 the shared `refreshStamped` and `sessionRow`.

## The edit

### Commit 1: Pair Claude tool calls with their results, and share the per-source fact helpers

Behaviour-preserving. `toolCallsWithResults(lines)` is pulled out of nmlj's `commitsInFile`: for each call its id, name, input, the record's `cwd` and time, and its result's text and `is_error`, or no result. `ToolResultBlock` gains `is_error`; `commitsInFile` calls it. "A session's facts are those of its file and its subagents' files, by time" moves into a generic `bySession(rows)`, and "read an optional method from every source; a missing or failing one gives none" into `fromSources(sources, pick)` in `src/services`; nmlj's callers use both.

### Commit 2: Keep each file's edits in the cache

A `changes` table of its own, refreshed with `refreshStamped` over the same session and subagent files as `commits`. `changesInFile(lines)` keeps, from `toolCallsWithResults`, each `Edit` or `Write` call whose result is present and not an error: path, `edit` or `write`, time. A session's edits come from `bySession`.

### Commit 3: Add `files`

`SessionSource` gains an optional `changes()` giving every session's edits by session id; `files <path>` reads them through `fromSources`. It resolves the path, keeps edits whose path equals it or lies below it by whole path segments, groups them by session, and prints them newest first through `sessionRow` in the table's form, a path shown with `~` only when it lies below the home folder by whole segments. `help.ts`, the README and `claude-skill/SKILL.md` describe it.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/sources/claude src/services src/cli src/commands` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) nmlj's commit tests pass unedited; `toolCallsWithResults` tells a call with no result from one whose result is an error, and pairs parallel calls by id, not by order.
- [ ] (commit 2) A fixture with an `Edit`, a `Write`, an `Edit` whose result has `is_error: true`, an `Edit` with no result, and a `Read` gives two changes; one call in a subagent file belongs to the session; appending an edit changes only that file's row; running `list` keeps subagent rows.
- [ ] (commit 3) `files` on a file, on its directory with and without a trailing `/`, on `~/…` and relative forms of one path, on a path nothing changed (message, exit 1) and with no argument (usage, exit 1).
- [ ] (commit 3) `src` does not match `src2/a.ts`.

### Manual

- `bun src/index.ts files src/sources/claude/index.ts` in this repo lists the sessions that built it; `show` one and find the edit.
- Negative: count failed edits locally; the commit 2 test fails. Restore it.

## Do not

- Do not match by string prefix: `/a/src` would match `/a/src2/b.ts`.
- Do not count an edit whose result is missing or an error: the file was not changed.

---
## Evidence

### Code

**E1.** `src/sources/claude/summary-store.ts` keeps one row per file stamped with its size and nanosecond mtime and prunes rows of paths not given; `src/sources/claude/index.ts` `discoverClaudeSessions` prunes with `getClaudeJsonlPaths`, which skips subagent files.

### Lists

**E2.** No source file reads `file_path` outside the history generator, and `ToolResultBlock` declares no `is_error`: `rg -c "file_path|is_error" src --glob '!*.test.ts' --glob '!**/generated-history.ts'` → exit 1

### Outside

**E3.** Measured on this machine 2026-12-01 over `~/.claude/projects`: 7523 `Edit` and 1888 `Write` tool calls, no `MultiEdit` or `NotebookEdit`; 2510 of 3654 subagent files hold an `Edit` or `Write` call, against 1836 of 6442 session files; failed tool results carry `"is_error":true`.
