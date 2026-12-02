---
# claude-sessions-o4ox
title: Search omp subagent runs and link hits to the session that launched them
status: draft
type: feature
priority: normal
created_at: 2026-12-01T21:36:14Z
updated_at: 2026-12-02T00:24:02Z
parent: claude-sessions-zefk
blocked_by:
    - claude-sessions-1rs3
    - claude-sessions-3zbg
    - claude-sessions-nbwl
---

## Review

**Decision: omp `search` also searches subagent runs and reports a hit under the session that launched the run; `show <id> --subagent <name>` reads that run.**
- The same `--no-subagents` option and `subagent <name>` tag that Claude Code sessions get.
- When both the session and one of its runs match, you see the session's own line; a session that matches only in a run shows which run.
- Claude Code, Codex and OpenCode results are unchanged, as are `list` and `show` without the option.

| Situation | What you'll see |
|---|---|
| `search taint`, an omp session whose own transcript matches | The line it prints today |
| `search taint`, a session that matches only in a run | The session's line, then `    [assistant, subagent reviewcorrectness] "…preview…"` |
| `search taint --no-subagents` | Only sessions whose own transcript matches, as today |
| `show <id> --subagent reviewcorrectness` | The session header, then that run's transcript; with no such run, `No subagent reviewcorrectness in session <id>`, exit 1 |

**Breaks or can't be undone:** searches return more sessions and read about 760 MB more [E4]; deleting the cache directory is safe.

**Not in this bean:** Claude Code subagents (claude-sessions-1rs3, a blocker); omp's `local/` spill files and `blobs/` (not planned); Codex and OpenCode subagents, which are sessions of their own.

**My choices, unconfirmed:** the run's name is its file name without `.jsonl` (a nested run is `<parent>.<child>`); `--subagent` takes a full name or a unique prefix; `changes.jsonl`, an edit log, is not a run.

**Background**: omp stores a subagent run beside its session, at `<project>/<session stem>/<name>.jsonl` (the stem being the session file's name without `.jsonl`), with nested runs one directory deeper [E4]. A run's `session` record has its own `id` and names the launching file in `parentSession`; its messages are shaped like a session's [E4]. `ompSessionPaths` lists `<project>/*.jsonl` only and feeds both discovery and search [E1]. A search hit's session comes from the summary of the matched file [E2], and an existing test asserts that text only in a run finds nothing [E3]. The blockers bring the per-session file groups (claude-sessions-nbwl), the subagent result field, label, `--no-subagents` and `show --subagent` (claude-sessions-1rs3), and the omp index (claude-sessions-3zbg).

## The edit

### Commit 1: Search omp subagent runs

omp search gives each session's group its run files, listed by a search-only helper under the session's stem directory (nested ones included, `changes.jsonl` skipped); `ompSessionPaths` and discovery are unchanged. A run hit's result is built from the session file's summary, never the run's, with the blocker's subagent field and label. The test asserting `subagent task` finds nothing is flipped to expect the session.

### Commit 2: Resolve a subagent name by unique prefix in one place

Behaviour-preserving. 1rs3's prefix matching and `No subagent <x> in session <id>` message move from the Claude loader into `resolveSubagent(names, query)` in `src/domain/`; the Claude loader calls it.

### Commit 3: Read one run with `show --subagent`

The omp transcript loader takes the subagent name, resolves it with `resolveSubagent` over the session's run names, and loads that file. The Claude-only check on `show --subagent` admits omp sessions.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/sources/omp src/sources/claude src/domain src/cli` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) A word only in `<stem>/run.jsonl`, and one only in a nested `<stem>/dir/run2.jsonl`, are found under the session's id and summary.
- [ ] (commit 1) A word in `<stem>/changes.jsonl` finds nothing; a run with no session file finds nothing; discovery still lists session files only.
- [ ] (commit 1) A word in both the session and a run gives the session's preview.
- [ ] (commit 2) `resolveSubagent`: an exact name beats a longer prefix match, a unique prefix resolves, two matches and none give the error; the Claude `show --subagent` tests pass unchanged.
- [ ] (commit 3) `--subagent` with a unique prefix prints the run; an unknown name exits 1 with the table's message.

### Manual

- `bun src/index.ts search taint` lists omp sessions that `--no-subagents` does not; `show` one with the printed name.
- Negative: leave the run files out of the groups locally; the first test fails. Restore it.

## Do not

- Do not widen `ompSessionPaths` to include runs: discovery uses it, and a run carries its own `id`, so it would list as a second session.

---
## Evidence

### Code

**E1.** `src/sources/omp/index.ts` `ompSessionPaths` lists `.jsonl` files directly under project directories, its comment says nested directories hold subagent runs, and both `discoverSessions` and `search` call it.

**E2.** `src/sources/omp/index.ts` `searchOmpRecords` builds a hit's result with `summarizeOmpSession(filePath, records)` of the matched file, which takes the session `id` from that file's own `session` record.

### Lists

**E3.** `src/sources/omp/index.test.ts` asserts that text only in the fixture's run file finds nothing: `grep -c 'find("subagent task")).toEqual(\[\])' src/sources/omp/index.test.ts` → prints `1`

### Outside

**E4.** Measured on this machine 2026-12-01: `~/.omp/agent/sessions` holds 102 session files and 1682 run files (about 760 MB) besides 84 `changes.jsonl` files; 1499 runs are at `<project>/<session stem>/<name>.jsonl` and 183 one level deeper; a run's `session` record has its own `id` and a `parentSession` path.
