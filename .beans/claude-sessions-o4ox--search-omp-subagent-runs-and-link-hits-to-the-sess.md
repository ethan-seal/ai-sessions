---
# claude-sessions-o4ox
title: Search omp subagent runs and link hits to the session that launched them
status: draft
type: feature
created_at: 2026-12-01T21:36:14Z
updated_at: 2026-12-01T21:36:14Z
parent: claude-sessions-zefk
blocked_by:
    - claude-sessions-1rs3
    - claude-sessions-3zbg
---

## Review

**Decision: omp `search` also searches subagent runs and reports a hit under the session that launched the run; `show <id> --subagent <name>` reads that run.**
- The same behaviour, option and label as for Claude Code subagents, for omp sessions.
- A session is listed once: its own hit wins; a session that matches only in a run shows which run.
- omp only; `list`, `show` without the option and the other sources are unchanged.

| Situation | What you'll see |
|---|---|
| `search taint`, an omp session whose own transcript matches | The line it prints today |
| `search taint`, a session that matches only in a run | The session's line, then `    [assistant, subagent reviewcorrectness] "…preview…"` |
| `search taint --no-subagents` | Only sessions whose own transcript matches, as today |
| `show <id> --subagent reviewcorrectness` | The session header, then that run's transcript; with no such run, `No subagent reviewcorrectness in session <id>`, exit 1 |

**Breaks or can't be undone:** searches return more sessions and read about 760 MB more [E2]; deleting the cache directory is safe.

**Not in this bean:** Claude Code subagents (Search Claude subagent transcripts and link hits to the session that launched them, the blocker); omp's `local/` spill files and `blobs/` (not planned); Codex and OpenCode subagents, which are sessions of their own.

**My choices, unconfirmed:** the run's name is its file name without `.jsonl` (a nested run is `<parent>.<child>`); `--subagent` takes a full name or a unique prefix; `changes.jsonl`, an edit log, is not a run.

**Background**: omp stores a subagent run beside its session, at `<project>/<session file name>/<name>.jsonl`, with nested runs one directory deeper [E2]. Its `session` record names the launching file in `parentSession`; the run's messages are shaped like a session's [E2]. `ompSessionPaths` lists `<project>/*.jsonl` only and its comment says nested directories hold subagent runs [E1]. The blocker's `SearchResult` field, label and `--no-subagents` already exist; the omp index (Search omp sessions through a trigram index in the cache) already answers files it is given.

## The edit

### Commit 1: Search omp subagent runs

omp search reads each session's run files beside its session file and reports a hit in one under the session whose directory name matches the session file, with the blocker's result field and label; a run whose session file is missing gives nothing. `changes.jsonl` is skipped. Discovery keeps listing session files only. The run files go to the omp index wherever the session files do.

### Commit 2: Read one run with `show --subagent`

The omp transcript loader takes the run's name and loads that file; a miss gives the table's error.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/sources/omp src/cli` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) A word only in `<stem>/run.jsonl`, and one only in a nested `<stem>/dir/run2.jsonl`, are found under the session's id.
- [ ] (commit 1) A word in `<stem>/changes.jsonl` finds nothing; a run with no session file finds nothing; discovery still lists session files only.
- [ ] (commit 1) A word in both the session and a run gives the session's preview.
- [ ] (commit 2) `--subagent` with a unique prefix prints the run; an unknown name exits 1 with the table's message.

### Manual

- `bun src/index.ts search taint` lists omp sessions that `--no-subagents` does not; `show` one with the printed name.
- Negative: skip the run files locally; the first test fails. Restore it.

### Code review

- No run path reaches the omp summary.

## Do not

- Do not list a run as a session: it carries its own `id` and would show as a second session.

---
## Evidence

### Code

**E1.** `src/sources/omp/index.ts` `ompSessionPaths` lists `.jsonl` files directly under project directories, and its comment says nested directories hold subagent runs.

### Outside

**E2.** Measured on this machine 2026-12-01: `~/.omp/agent/sessions` holds 102 session files and 1682 run files (about 760 MB) besides 84 `changes.jsonl` files; 1499 runs are at `<project>/<session file name>/<name>.jsonl` and 183 one level deeper; a run's `session` record has a `parentSession` path.
