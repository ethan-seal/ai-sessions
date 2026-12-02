---
# claude-sessions-kuzt
title: Record commits and edited files of omp and Codex sessions
status: draft
type: feature
priority: normal
created_at: 2026-12-01T21:42:03Z
updated_at: 2026-12-02T00:32:43Z
parent: claude-sessions-zefk
blocked_by:
    - claude-sessions-nmlj
    - claude-sessions-l8mo
    - claude-sessions-o4ox
    - claude-sessions-62i8
---

## Review

**Decision: `show`, `list`, `commits` and `files` also cover omp and Codex sessions, reading their commits and edited files from their own tool calls.**
- The same commands, output and rules as for Claude Code, for two more sources.
- omp commits are mostly missed, because its outputs rarely state the SHA [E1]; its edits and Codex's are read in full.
- OpenCode is not covered.

| Situation | What you'll see |
|---|---|
| `files lua/review/init.lua` | omp and Codex sessions that edited the file with their paths resolved against the session's folder, listed with Claude sessions' |
| `commits 6a758ce`, `show <omp or Codex id>`, `list` | The same lines and suffix as for Claude sessions |
| An omp `rtk git commit -q` with no `git log` after it | No commit recorded |
| An omp `edit` or `write`, or a Codex `apply_patch`, that failed | Not counted |

**Breaks or can't be undone:** the first run after upgrading reads every omp and Codex file once and prints `Indexing session history…`; their cache files grow slightly.

**Not in this bean:** OpenCode (claude-sessions-mnf1); omp `ast_edit` and shell edits (`sed -i`); omp `local/` and `blobs/` files.

**My choices, unconfirmed:** omp commits are included although the rules miss about four in five of them [E1]; omp `bashExecution` records (a user's `!` command) count as `bash` calls; a Codex path is resolved against the call's `workdir`, else the session's folder.

**Background**: the Claude beans (Link Claude sessions to the git commits they made; Query the files that Claude sessions edited with files) give a per-file store of commits and changes and the optional `commits()` and `changes()` of a source; their rules for a commit (a header, or a `<sha> <subject>` line matching the call's message) and for a path (a successful edit or write) are shared. omp writes a `bash` call as a `toolCall` and its result as a `toolResult` with the same `toolCallId`; an `edit` has one `input` text holding hashline sections `[path#tag]` or a `*** Begin Patch` with `*** Update File: path`; a `write` has `path`; the folder is the `session` record's `cwd` [E1]. Codex writes `exec_command` (`cmd`, `workdir`) and `shell` calls, `apply_patch` custom calls with `*** Update File:` headers, and `function_call_output` or `custom_tool_call_output` results by `call_id` [E1].

## The edit

### Commit 1: omp commits and edits

`commitsInFile` and `changesInFile` for omp files, session files and subagent runs, in omp's cache file. omp's source gives `commits()` and `changes()` from them. A `toolResult` with `isError` true ends its call without a change. Relative paths resolve against the `session` record's `cwd`.

### Commit 2: Codex commits and edits

The same for Codex rollouts: `exec_command`, `shell` and `shell_command` calls for commits, `apply_patch` calls for changes (`Add File` and `Update File` count; `Delete File` counts as an edit). An output of an `apply_patch` call that does not begin `Success` is a failure.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/sources/omp src/sources/codex` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) An omp fixture with a hashline `edit` over two files, a `*** Begin Patch` `edit`, a `write`, a failed `edit` and a `bash` commit (header, and `-q` with `git log --oneline -1`): changes `a`, `b`, the patch's files, the written file, and the two commits, with relative paths made absolute.
- [ ] (commit 1) A run file under `<session>/` belongs to the session; `changes.jsonl` is ignored.
- [ ] (commit 2) A Codex fixture with an `Update File` and an `Add File` patch, a failed patch, and an `exec_command` commit with `workdir`: the same checks.
- [ ] (commits 1, 2) `commits` and `files` over a temp history of one Claude, one omp and one Codex session list each.

### Manual

- `bun src/index.ts files lua/review/` style queries on real omp history list omp sessions; `show` one.
- Negative: count failed edits locally; the first test fails. Restore it.

### Code review

- Neither source reads a file's rows from another source's cache file.

## Do not

- Do not resolve a relative path against the process's current directory: it belongs to the session's folder.

---
## Evidence

### Outside

**E1.** Measured on this machine 2026-12-01: `~/.omp/agent/sessions` holds 636 `git commit` `bash` calls with a result, of which 3 results hold a header and 117 a line `<sha> <subject>` matching the call's `-m` text, because `rtk` condenses a commit's output to `ok …`; 2789 `edit` calls (2494 hashline, 196 patch) and 964 `write` calls; `~/.codex/sessions` holds 53 `git commit` calls, 24 of them with a header, and 127 `apply_patch` calls, whose outputs read `Success. Updated the following files:` on success.
