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
- An index from a path to the sessions that changed it: "which conversation touched this file?"
- Built from `Edit` and `Write` tool calls that succeeded, in the session and in its subagents; Claude Code only.
- Nothing else about `list`, `show` or `search` changes.

| Situation | What you'll see |
|---|---|
| `files src/domain/search.ts` (relative to the current directory, absolute, or `~/…`) | `Found 3 sessions that changed ~/Programming/ai-sessions/src/domain/search.ts:`, then per session, newest edit first, its `list` line and `    edited 4×, written 1×, last 2026-11-30 10:40` |
| `files src/sources/` or any directory path | The same for every file below it; each session's line ends `across 5 files` |
| Nothing matches | `No session changed <path>`, exit 1 |
| No argument | `Usage: ai-sessions files <path>`, exit 1 |

**Breaks or can't be undone:** the first run after upgrading rebuilds every file's cache row, since a row now holds edits as well as commits; deleting the cache directory is safe.

**Not in this bean:** omp and Codex sessions (Record commits and edited files of omp and Codex sessions); OpenCode (claude-sessions-mnf1); files changed by `Bash` (`sed -i`, redirects, `git checkout`); `MultiEdit` and `NotebookEdit`, which this history has none of [E3]; where in a session the edit is (Address each transcript record and show a slice of one with --records).

**My choices, unconfirmed:** the name `files`; a path matches itself and everything below it, so `src/` and `src` give the same answer; only calls whose result is not an error count; the path is compared as written in the tool call after resolving `~` and the current directory, with no symlink resolution; times are the calls' own.

**Background**: Claude Code records a file change as an `Edit` or `Write` tool call whose `input.file_path` is an absolute path; the result comes in a later record with the same `tool_use_id` and `is_error: true` when the call failed [E3]. No source reads `file_path` [E2]. Subagents made most of the edits: their files outnumber the sessions' that hold any [E3]. The commit bean (Link Claude sessions to the git commits they made, the blocker) adds a per-file store of facts, stamped like the summary store, covering session files and subagent files [E1].

## The edit

### Commit 1: Keep each file's edits in the store

The per-file store gains, for each file, `changesInFile(lines)`: path, `edit` or `write`, time, for each `Edit` or `Write` call whose result is not an error. Its version is bumped so existing rows are rebuilt. A session's edits are those of its file and its subagents' files, as for commits.

### Commit 2: Add `files`

`SessionSource` gains an optional `changes()` giving every session's edits by session id, as `commits()` does. `files <path>` resolves the path, reads every source's edits, keeps those whose path equals it or lies below it, groups them by session, and prints them newest first in the table's form. `help.ts`, the README and `claude-skill/SKILL.md` describe it.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/sources/claude src/cli src/commands` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) A fixture with an `Edit`, a `Write`, an `Edit` whose result has `is_error: true`, and a `Read` gives two changes; one call in a subagent file belongs to the session; appending an edit changes only that file's row.
- [ ] (commit 2) `files` on a file, on its directory with and without a trailing `/`, on `~/…` and relative forms of one path, on a path nothing changed (message, exit 1) and with no argument (usage, exit 1).
- [ ] (commit 2) `src` does not match `src2/a.ts`.

### Manual

- `bun src/index.ts files src/sources/claude/index.ts` in this repo lists the sessions that built it; `show` one and find the edit.
- Negative: count failed edits locally; the first test fails. Restore it.

### Code review

- Matching compares whole path segments.

## Do not

- Do not match by string prefix: `/a/src` would match `/a/src2/b.ts`.
- Do not count an edit whose result is missing or an error: the file was not changed.

---
## Evidence

### Code

**E1.** `src/sources/claude/summary-store.ts` keeps one row per file stamped with its size and nanosecond mtime, and its header says a row holds only what comes from the file's bytes.

### Lists

**E2.** No source file reads `file_path` outside the history generator: `rg -c "file_path" src --glob '!*.test.ts' --glob '!**/generated-history.ts'` → exit 1

### Outside

**E3.** Measured on this machine 2026-12-01 over `~/.claude/projects`: 7523 `Edit` and 1888 `Write` tool calls, no `MultiEdit` or `NotebookEdit`; 2510 of 3654 subagent files hold an `Edit` or `Write` call, against 1836 of 6442 session files; failed tool results carry `"is_error":true`.
