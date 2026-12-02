---
# claude-sessions-nmlj
title: Link Claude sessions to the git commits they made
status: draft
type: feature
priority: normal
created_at: 2026-12-01T21:39:17Z
updated_at: 2026-12-02T00:32:43Z
parent: claude-sessions-zefk
blocked_by:
    - claude-sessions-1rs3
    - claude-sessions-6e2d
    - claude-sessions-62i8
---

## Review

**Decision: `show` lists the git commits a Claude session made, `list` marks sessions that made some, and a new `commits <sha>` command names the session behind a commit.**
- A link from git history back to the conversation that wrote the change.
- Commits are found in the `git commit` commands Claude ran, in the session or its subagents, when git printed the commit id; Claude Code only.
- Nothing else about `list`, `show` or `search` changes.

| Situation | What you'll see |
|---|---|
| `show <id>` of a session that committed | After the header rule, `Commits:` and one line per commit: `  6a758ce  ~/Programming/ai-sessions  Add --cwd, --days, and --limit filtering flags` |
| `list` | A session with commits ends its row with ` · 2 commits` |
| `commits 6a758ce`, a full SHA or a prefix of 7 to 40 hex characters | Each session that made it, as `list` prints it (with the suffix), then its commit line; none: `No session made commit 6a758ce`, exit 1 |
| `commits abc`, or anything that is not 7 to 40 hex characters | `Error: give 7 to 40 hex characters of a commit id.`, exit 1 |

**Breaks or can't be undone:** the first run after upgrading reads every session and subagent file once and prints `Indexing session history…`; the Claude cache file grows slightly. Deleting the cache directory is safe.

**Not in this bean:** omp and Codex (claude-sessions-kuzt); OpenCode (claude-sessions-mnf1); checking the SHA still exists in the repository; the files a session edited (claude-sessions-l8mo).

**My choices, unconfirmed:** the name `commits`; the SHA is the abbreviation git printed, and a query matches when either it or the stored SHA starts with the other; a commit counts when the output holds the header, or a line `<sha> <subject>` whose subject is the call's `-m` first line (what `git commit -q && git log --oneline -1` prints), so a heredoc message under `-q` is not recorded; the folder is the assistant record's `cwd`, or the target of a `cd <dir>` or `git -C <dir>` in the command; a source whose `commits()` fails is left out, as discovery does.

**Background**: Claude Code writes a `git commit` as a `Bash` `tool_use` block, with an `id`, in an assistant record that carries `cwd`; the output comes in a `tool_result` of a later record with the same `tool_use_id`. Without `-q` it holds a header `[<branch> <sha>] <subject>`; with `-q` the call often ends in `git log --oneline -1`, whose line is `<sha> <subject>` [E3]. The Claude record types declare neither `id` nor `tool_use_id`, and no code looks for `git commit` [E2]. The summary store keeps one stamped row per session file, built from that file alone, and `discoverClaudeSessions` prunes every row whose path is not a session file [E1].

## The edit

### Commit 1: Keep each file's commits in the cache

A `commits` table of its own in the Claude cache file, refreshed with `refreshStamped` (claude-sessions-62i8) over every session file and each of its subagent files as claude-sessions-1rs3 lists them, nested `workflows/<run>/` ones included; its prune takes that full list. `ToolUseBlock` gains `id` and `ToolResultBlock` `tool_use_id`. `commitsInFile(lines)` gives, for a file, each header line, and each line `<sha> <subject>` whose subject is the call's first `-m` line, in the result of a `Bash` call whose command contains `git commit` and not `--dry-run`: SHA, subject, folder, time of the call. A session's commits are those of its file and its subagents' files, by time.

### Commit 2: Show commits in `show` and `list`

`SessionSource` gains an optional `commits()` giving every session's commits by session id; a source without it, or whose call fails, gives none. `SessionSummary` stays as it is; `show` prints the `Commits:` block after the header's rule, and `list` reads the counts for the sessions it prints and adds the suffix to `sessionRow`.

### Commit 3: Add `commits`

`commits <sha>` reads every source's commits and prints, newest first, each session with a commit whose SHA starts with the argument or is a prefix of it, through `sessionRow`, then that commit's line. `help.ts`, the README and `claude-skill/SKILL.md` describe it.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/sources/claude src/cli src/commands` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) A fixture with a `Bash` call and its result in a later record gives the commit; a result with two headers gives two; `-q` ending in `git log --oneline -1` gives the commit, and a `-q` call with no such line, `--dry-run` and a failed commit give none; a `<sha> <subject>` line with another subject is not taken; `cd /x && git commit` and `git -C /y commit` give folders `/x` and `/y`, otherwise the record's `cwd`.
- [ ] (commit 1) Commits in `<session>/subagents/agent-a.jsonl` and `<session>/subagents/workflows/w1/agent-b.jsonl` belong to the session; appending to a file adds its commits, an unchanged file is not read again, a deleted file's row goes, and running `list` keeps the subagent rows.
- [ ] (commit 2) `show` prints the block only for a session with commits; `list` adds `· 1 commit`, `· 2 commits`.
- [ ] (commit 3) `commits` with a 7-character prefix, the full 40-character SHA of a commit stored as 7, and a SHA no session made; `args.test.ts` covers the argument error.

### Manual

- `bun src/index.ts commits 6a758ce` names the session that made that commit in this repo's history; `show` it and see the same line.
- Negative: let `commitsInFile` accept `-q` calls; the first test fails. Restore it.

### Code review

- A row of the commits table comes from its file's bytes and path alone.

## Do not

- Do not read a session's commits from the summary row or table: a subagent's file would not move that row's stamp, and the summary prune deletes subagent rows.
- Do not take a SHA from a line whose subject is not the call's message: a `git log` in the same command prints other commits too.

---
## Evidence

### Code

**E1.** `src/sources/claude/summary-store.ts` keeps one row per file stamped with its size and nanosecond mtime, its header says a row holds only what comes from the file's bytes, and its `prune` deletes rows of paths not given; `src/sources/claude/index.ts` `discoverClaudeSessions` prunes with `getClaudeJsonlPaths`, which skips subagent files.

### Lists

**E2.** No source file names `tool_use_id` or `git commit`: `rg -c "tool_use_id|git commit" src` → exit 1

### Outside

**E3.** Measured on this machine 2026-12-01 over 6442 session files: 1374 `git commit` `Bash` calls with a result, 617 results holding a header and 274 more a line `<sha> <subject>` whose subject is the call's `-m` text; 261 of the 1246 calls matched by a text search have `cd <dir>` or `git -C <dir>` before the commit; 27 subagent files hold a header.
