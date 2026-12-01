---
# claude-sessions-nmlj
title: Link Claude sessions to the git commits they made
status: draft
type: feature
priority: normal
created_at: 2026-12-01T21:39:17Z
updated_at: 2026-12-01T21:41:25Z
parent: claude-sessions-zefk
blocked_by:
    - claude-sessions-1rs3
    - claude-sessions-6e2d
---

## Review

**Decision: `show` lists the git commits a Claude session made, `list` marks sessions that made some, and a new `commits <sha>` command names the session behind a commit.**
- A link from git history back to the conversation that wrote the change.
- Commits are read from `git commit` calls, in the session and in its subagents, whose output states the SHA; Claude Code only.
- Nothing else about `list`, `show` or `search` changes.

| Situation | What you'll see |
|---|---|
| `show <id>` of a session that committed | After the header, `Commits:` and one line per commit: `  6a758ce  ~/Programming/ai-sessions  Add --cwd, --days, and --limit filtering flags` |
| `list` | A session with commits ends its row with ` · 2 commits` |
| `commits 6a758ce`, a full SHA or a prefix of 7 to 40 hex characters | Each session that made it, as `list` prints it, then its commit line; none: `No session made commit 6a758ce`, exit 1 |
| `commits abc`, or anything that is not 7 to 40 hex characters | `Error: give 7 to 40 hex characters of a commit id.`, exit 1 |

**Breaks or can't be undone:** the first run after upgrading reads every session and subagent file once and prints `Indexing session history…`; the cache file grows slightly. Deleting the cache directory is safe.

**Not in this bean:** omp and Codex (Record commits and edited files of omp and Codex sessions); OpenCode (claude-sessions-mnf1); checking the SHA still exists in the repository; the files a session edited (Query the files that Claude sessions edited with files).

**My choices, unconfirmed:** the name `commits`; the SHA is the abbreviation git printed; a commit counts when the output holds the header, or a line `<sha> <subject>` whose subject is the call's `-m` first line (what `git commit -q && git log --oneline -1` prints), so a heredoc message under `-q` is not recorded; the folder is the call's `cwd`, or the target of a `cd <dir>` or `git -C <dir>` in the command.

**Background**: Claude Code writes a `git commit` as a `Bash` tool call in an assistant record that carries `cwd`; the output comes in a `tool_result` of a later record with the same `tool_use_id`. Without `-q` it holds a header `[<branch> <sha>] <subject>`; with `-q` the call often ends in `git log --oneline -1`, whose line is `<sha> <subject>` [E3]. Nothing reads `tool_use_id` or command text today [E2]. The summary store keeps one stamped row per session file, built from that file alone [E1], so a fact from a subagent file needs a row of its own, keyed by that file (Search Claude subagent transcripts and link hits to the session that launched them lists them).

## The edit

### Commit 1: Keep each file's commits in the cache

A per-file store of commits, stamped and versioned as the summary store is, one row for each session file and each of its subagent files. `commitsInFile(lines)` gives, for a file, each header line, and each line `<sha> <subject>` whose subject is the call's first `-m` line, in the result of a `Bash` call whose command contains `git commit` and not `--dry-run`: SHA, subject, folder, time of the call. The store is refreshed by any command that reads it, which rebuilds only files whose size or mtime changed. A session's commits are those of its file and its subagents' files, by time. Add the notice `Indexing session history…` when more than 100 files need reading, as the index does.

### Commit 2: Show commits in `show` and `list`

`SessionSource` gains an optional `commits()` giving every session's commits by session id; a source without it gives none. `SessionSummary` stays as it is; `show` prints the `Commits:` block after its header, and `list` reads the counts for the sessions it prints and adds the suffix.

### Commit 3: Add `commits`

`commits <sha>` reads every source's commits and prints the sessions whose commit starts with the argument, newest first. `help.ts`, the README and `claude-skill/SKILL.md` describe it.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/sources/claude src/cli src/commands` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) A fixture with a `Bash` call and its result in a later record gives the commit; a result with two headers gives two; `-q` ending in `git log --oneline -1` gives the commit, and a `-q` call with no such line, `--dry-run` and a failed commit give none; a `<sha> <subject>` line with another subject is not taken; `cd /x && git commit` and `git -C /y commit` give folders `/x` and `/y`, otherwise the record's `cwd`.
- [ ] (commit 1) A commit in `<session>/subagents/agent-a.jsonl` belongs to the session; appending to the file adds its commits, an unchanged file is not read again, and a deleted file's row goes.
- [ ] (commit 2) `show` prints the block only for a session with commits; `list` adds `· 1 commit`, `· 2 commits`.
- [ ] (commit 3) `commits` with a 7-character prefix, a full SHA and a SHA no session made; `args.test.ts` covers the argument error.

### Manual

- `bun src/index.ts commits 6a758ce` names the session that made that commit in this repo's history; `show` it and see the same line.
- Negative: let `commitsInFile` accept `-q` calls; the first test fails. Restore it.

### Code review

- A row of the store comes from its file's bytes and path alone.

## Do not

- Do not read a session's commits from the summary row: a subagent's file would not move that row's stamp.
- Do not take a SHA from a line whose subject is not the call's message: a `git log` in the same command prints other commits too.

---
## Evidence

### Code

**E1.** `src/sources/claude/summary-store.ts` keeps one row per file stamped with its size and nanosecond mtime, and its header says a row holds only what comes from the file's bytes.

### Lists

**E2.** No source file reads `tool_use_id` or looks for `git commit`: `rg -c "tool_use_id|git commit" src` → exit 1

### Outside

**E3.** Measured on this machine 2026-12-01 over 6442 session files: 1374 `git commit` `Bash` calls with a result, 617 results holding a header and 274 more a line `<sha> <subject>` whose subject is the call's `-m` text; 261 of the 1246 calls matched by a text search have `cd <dir>` or `git -C <dir>` before the commit; 27 subagent files hold a header.
