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
- omp's and Codex's edits are read in full.
- OpenCode is not covered.

| Situation | What you'll see |
|---|---|
| `files lua/review/init.lua` | omp and Codex sessions that edited the file with their paths resolved against the session's folder, listed with Claude sessions' |
| `commits 6a758ce`, `show <omp or Codex id>`, `list` | `show` prints the same `Commits:` block, and `list` ends the row with ` · 2 commits`, as for Claude sessions |
| An omp `rtk git commit -q` with no `git log` after it | No commit recorded |
| An omp `edit` or `write`, or a Codex `apply_patch`, that failed | Not counted |

**Breaks or can't be undone:** nothing; the first run after upgrading reads every omp and Codex file once and prints `Indexing session history…`.

**Not in this bean:** OpenCode (claude-sessions-mnf1); omp `ast_edit` and shell edits (`sed -i`); omp `local/` and `blobs/` files.

**My choices, unconfirmed:** omp commits are included although the rules miss about four in five of them [E1]; omp `bashExecution` records (a user's `!` command) count as `bash` calls; a Codex path is resolved against the call's `workdir`, else the session's folder.

**Background**: the Claude beans (claude-sessions-nmlj, claude-sessions-l8mo) give `commits` and `changes` tables in the Claude cache code, rules for a commit (a header, or a `<sha> <subject>` line matching the call's message) and for a change (an edit or write whose result is present and not an error) inside Claude's `commitsInFile` and `changesInFile`, and the optional `commits()` and `changes()` of a source. omp writes a `bash` call as a `toolCall` and its result as a `toolResult` with the same `toolCallId`; an `edit` has one `input` text holding hashline sections `[path#tag]` or a `*** Begin Patch` with `*** Update File: path`; a `write` has `path`; the folder is the `session` record's `cwd` [E1]. Codex writes `exec_command` (`cmd`, `workdir`) and `shell` calls, `apply_patch` custom calls with `*** Update File:` headers, and `function_call_output` or `custom_tool_call_output` results by `call_id` [E1].

## The edit

### Commit 1: Share the commit and edit rules and the fact tables between sources

Behaviour-preserving. A neutral call `{kind, command, paths, cwd, time, output, failed}`; `commitsOfCalls(calls)` and `changesOfCalls(calls)` in `src/domain/` hold the commit and change rules. `patchFiles(text)` in `src/shared/` reads the `*** Add/Update/Delete File:` headers of a patch, and one helper resolves a relative path against a folder. The `commits` and `changes` tables' schema, refresh and read move into a store in `src/shared/cache/` that takes a cache file and a per-file builder. Claude's `commitsInFile` and `changesInFile` map `toolCallsWithResults` onto these.

### Commit 2: omp commits and edits

omp maps its `toolCall`/`toolResult` pairs and `bashExecution` records, in session files and subagent runs, to neutral calls (`isError` true makes `failed`; hashline sections and patch headers give `paths`; relative paths resolve against the `session` record's `cwd`) and opens the shared store on omp's cache file. omp's source gives `commits()` and `changes()` from it.

### Commit 3: Codex commits and edits

The same for Codex rollouts: `exec_command`, `shell` and `shell_command` calls for commits, `apply_patch` calls for changes through `patchFiles` (`Add File` and `Update File` count; `Delete File` counts as an edit). An output of an `apply_patch` call that does not begin `Success` is a failure.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/sources src/domain src/shared` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) The nmlj and l8mo tests pass unedited; `patchFiles` of a patch with Add, Update and Delete headers gives the three paths.
- [ ] (commit 2) An omp fixture with a hashline `edit` over two files, a `*** Begin Patch` `edit`, a `write`, a failed `edit` and a `bash` commit (header, and `-q` with `git log --oneline -1`): changes `a`, `b`, the patch's files, the written file, and the two commits, with relative paths made absolute; a run file under `<session>/` belongs to the session; `changes.jsonl` is ignored.
- [ ] (commit 2) `commits` and `files` over a temp history of one Claude and one omp session list each.
- [ ] (commit 3) A Codex fixture with an `Update File` and an `Add File` patch, a failed patch, and an `exec_command` commit with `workdir`: the same checks; with a Codex session added to the temp history, all three list.

### Manual

- `bun src/index.ts files lua/review/` style queries on real omp history list omp sessions; `show` one.
- Negative: count failed edits locally; the commit 2 test fails. Restore it.

### Code review

- Neither source reads a file's rows from another source's cache file.

## Do not

- Do not resolve a relative path against the process's current directory: paths come out wrong without an error, and a test whose fixture folder is the test's own still passes.

---
## Evidence

### Outside

**E1.** Measured on this machine 2026-12-01: `~/.omp/agent/sessions` holds 636 `git commit` `bash` calls with a result, of which 3 results hold a header and 117 a line `<sha> <subject>` matching the call's `-m` text, because `rtk` condenses a commit's output to `ok …`; 2789 `edit` calls (2494 hashline, 196 patch) and 964 `write` calls; `~/.codex/sessions` holds 53 `git commit` calls, 24 of them with a header, and 127 `apply_patch` calls, whose outputs read `Success. Updated the following files:` on success.
