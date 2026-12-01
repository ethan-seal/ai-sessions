---
# claude-sessions-1rs3
title: Search Claude subagent transcripts and link hits to the session that launched them
status: draft
type: feature
priority: normal
created_at: 2026-12-01T21:34:46Z
updated_at: 2026-12-01T21:47:15Z
parent: claude-sessions-zefk
---

## Review

**Decision: `search` also searches Claude subagent transcripts and reports a hit under the session that launched the subagent; `show <id> --subagent <agent-id>` reads that transcript.**
- Recall: what an agent's subagents researched or reviewed is searched like the session's own text.
- Claude Code only; `list`, `show` without the option and every other source are unchanged.

| Situation | What you'll see |
|---|---|
| `search taint`, a session whose own transcript matches | The line it prints today, even when subagents match too |
| `search taint`, a session that matches only in a subagent | The session's line, then `    [assistant, subagent aa0174d2 "Fetch HN CRDT discussions batch 2"] "…preview…"` |
| `search taint --no-subagents` | Only sessions whose own transcript matches, as today |
| `show <id> --subagent aa0174d2` | The session header, then that subagent's transcript; with no such subagent, `No subagent aa0174d2 in session <id>`, exit 1 |

**Breaks or can't be undone:** searches return more sessions; the first search after upgrading prints `Indexing session history…` and the cache file grows by the subagent text. Deleting the cache directory is safe.

**Not in this bean:** omp subagent runs (Search omp subagent runs and link hits to the session that launched them); Codex and OpenCode subagents, which are already sessions of their own; spilled tool outputs (Search spilled Claude tool outputs and link hits to the session); slicing a transcript by record address (Address each transcript record and show a slice of one with --records).

**My choices, unconfirmed:** searched by default with `--no-subagents` to leave them out; the label shows the first 8 characters of the agent id and the description from its `.meta.json`, nothing when that file is missing; `--subagent` takes a full id or a unique prefix.

**Background**: Claude Code writes each subagent's transcript to `<session>/subagents/agent-<id>.jsonl`, nested one level deeper under `workflows/<run>/` for workflow runs. Its records have the session's shape, `isSidechain: true` and the parent's `sessionId`, beside an `agent-<id>.meta.json` holding `agentType` and `description` [E4]. `getClaudeJsonlPaths` lists only `<project>/*.jsonl` and skips `agent-` names [E1], and no other source code mentions `subagents` [E3], so no search or list reads them. A hit's session comes from the summary of the hit's own file [E2], which for a subagent file would be a session no list shows.

## The edit

### Commit 1: Report a search hit under its session file

A behaviour-preserving move. `searchClaudeSessions` groups files per session (for now only the session file); index refresh and candidates take the flattened list; `searchClaudeFile` returns a hit and the first hit in group order wins; `searchResult` reads the summary of the session path only.

### Commit 2: Search subagent transcripts

Search reads a second list of files, each session's subagent transcripts, beside the session files, and reports a hit in one under the session whose directory holds it. Every place search takes the file list (index refresh, candidates, the scan) gets both, always: the index drops the rows of every path it is not given, so `--no-subagents` must not shorten the list refresh receives. Discovery keeps listing session files only. `SearchResult` gains the matching subagent's id, type and description, and `renderSearchResults` prints the label in the table. A session gets one result: its own file's hit, else the first subagent hit in path order. A subagent file whose session file is missing gives no result. `--no-subagents` is parsed into `SearchOpts` and drops results that carry a subagent; the `search` usage error in `args.ts`, `help.ts` and the user docs (the README and the skill file) list it.

### Commit 3: Read one subagent with `show --subagent`

`show` takes `--subagent <agent-id>` anywhere among its arguments (the session id is the first argument that is not an option or the option's value) and prints that file's transcript under the session's header. `loadTranscript` of the Claude source takes the optional subagent file. A session of another source, or no match, gives the table's error. `help.ts`, the `show` usage error, the README and the skill file list the option.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/sources/claude src/cli` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) Search results over the generator's histories are unchanged.
- [ ] (commit 2) A word planted only in `subagents/agent-x.jsonl` and one only in `subagents/workflows/w1/agent-y.jsonl` are each found, under the session's id and summary, through the index and through a scan alike.
- [ ] (commit 2) A word in both the session file and a subagent file gives the session's own preview; a subagent file with no session file gives nothing.
- [ ] (commit 2) With subagent files present, `discoverClaudeSessions` returns the same sessions as without them.
- [ ] (commit 2) `--no-subagents` parses; a search with it drops a subagent-only session and leaves the index rows of subagent files in place.
- [ ] (commit 3) `show --subagent` parses before or after the session id; a unique prefix prints the subagent's entries; an unknown id or a session of another source exits 1 with the table's message.

### Manual

- `bun src/index.ts search taint` lists more sessions than `--no-subagents` (15 more on 2026-12-01 [E4]); `show` one of them with the printed agent id.
- Negative: make search skip `subagents/` locally; the first test fails. Restore it.

### Code review

- No path under `subagents/` reaches `store.summary`.

## Other steps

- [ ] (commit 1) Comments on `getClaudeJsonlPaths` and `SummaryStore.summary`: session files only; files under a session directory are searched under that session, never listed or given to the summary store.

---
## Evidence

### Code

**E1.** `src/sources/claude/index.ts` `getClaudeJsonlPaths` lists `.jsonl` files directly under project directories and skips names starting `agent-`.

**E2.** `src/sources/claude/index.ts` `searchResult` builds a result's session from the summary of the file the hit was found in.

### Lists

**E3.** No source file outside tests mentions `subagents`: `rg -c 'subagents' src --glob '!*.test.ts'` → exit 1

### Outside

**E4.** Measured on this machine 2026-12-01: `~/.claude/projects` holds 3654 subagent transcripts (1313 at `<session>/subagents/agent-<id>.jsonl`, 2341 at `<session>/subagents/workflows/<run>/agent-<id>.jsonl`) against 6442 session files; their records carry `isSidechain`, `agentId` and the parent's `sessionId`; 15 sessions contain `taint` only in a subagent file.
