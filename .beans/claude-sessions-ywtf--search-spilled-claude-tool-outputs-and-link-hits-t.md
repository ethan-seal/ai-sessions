---
# claude-sessions-ywtf
title: Search spilled Claude tool outputs and link hits to the session
status: draft
type: feature
created_at: 2026-12-01T21:36:14Z
updated_at: 2026-12-01T21:36:14Z
parent: claude-sessions-zefk
blocked_by:
    - claude-sessions-1rs3
---

## Review

**Decision: `search` also searches the full text of Claude tool outputs that Claude Code saved to files, and reports a hit under the session that produced it.**
- Finds more: a long web page, test log or listing that a tool returned is searched in full, not only its first 2 KB.
- The result line names the saved file, so an agent can read it directly.
- Claude Code only; `list`, `show` and every other source are unchanged.

| Situation | What you'll see |
|---|---|
| A term that is only in a saved output | The session's line, then `    [tool, saved output ~/.claude/projects/-home-u-proj/<session>/tool-results/bb5mehkre.txt] "…preview…"` |
| A term also in the session's own transcript or a subagent's | The transcript's match, as before; a saved file is shown only when nothing else in that session matches |
| A term only in an image, PDF or HTML output | Not found: only `.txt` and `.json` files are searched |

**Breaks or can't be undone:** searches return more sessions; the first search after upgrading prints `Indexing session history…` and the cache file grows by about 150 MB [E3]. Deleting the cache directory is safe.

**Not in this bean:** subagent transcripts (claude-sessions-1rs3, the blocker); omp's `local/` spill files and OpenCode's `tool-output/` directory (not planned); dropping these hits by role (claude-sessions-9ccm: they are `tool` hits).

**My choices, unconfirmed:** `.txt` and `.json` only; the label prints the file's full path with `~`; a saved file's match is shown only when the session's transcript and its subagents have none; no option to turn it off.

**Background**: when a tool result is too large, Claude Code writes it to `<session>/tool-results/<name>.txt` or `.json` and leaves in the transcript a `<persisted-output>` block holding the size, the path and the first 2 KB [E3]. The message index applies one text function, Claude's `searchedText`, which parses each line as a JSON record, to every line of every file, and the hit path parses each candidate line as JSON too [E1]. `getClaudeJsonlPaths` never lists a `tool-results` file [E2]. The blocker groups a session's files under it and passes them in one index refresh.

## The edit

### Commit 1: Choose how each searched file's lines are read

Behaviour-preserving. `openMessageIndex` takes `textOf: (path) => TextOf`, looked up per path in `refreshIndex` and `indexFile`; Claude passes `() => searchedText`. `firstMatch` takes a line matcher `(line, term) => Hit | null`, and `Hit` becomes `{ matchRole, matchedText, preview }`, the preview taken when the line matches; `searchClaudeFile`, `hitFromIndex` and `scanForHit` take the matcher, and every file gets the JSONL one.

### Commit 2: Search saved outputs by scan

A session's saved outputs are a third kind of file in the blocker's per-session file group, a hit reported under that session and never under the saved file's own summary. A plain-text matcher reads them: each line is matched as text, role `tool`, preview around the match. `SearchResult` gains the file's path; `renderSearchResults` prints it in the label. Precedence per session is in the table. Files that are not `.txt` or `.json`, or that cannot be read as UTF-8, are skipped.

### Commit 3: Answer saved outputs from the index

Saved outputs go into the same `refresh` call as the session's other files, with a plain-text `TextOf`, so a refresh never drops their rows; their lines are rows with the line's byte offset, answered like transcript lines: read only at candidate lines, scanned when the index cannot vouch for the file. `MESSAGE_INDEX_VERSION` in `src/sources/claude/index.ts` is bumped so existing rows are rebuilt.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/sources/claude` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) Search results over the generator's histories are unchanged, through the index and by scan.
- [ ] (commit 2) A word planted only in `<session>/tool-results/x.txt` finds the session, with the file's path in the result; the same in a pretty-printed `x.json`; not in `x.pdf` or `x.png`.
- [ ] (commit 2) A word in the session's transcript and in a saved output gives the transcript's preview.
- [ ] (commit 3) Over a generated history that adds, grows and deletes saved outputs, searching through the index gives what a scan gives, and session-file rows survive each refresh.

### Manual

- `bun src/index.ts search taint` finds 2 sessions more than before the change [E3]; the printed path opens with `cat`.
- Negative: skip `tool-results` in the file group locally; the commit 2 test fails. Restore it.

## Do not

- Do not parse a saved output as JSONL: a pretty-printed `.json` output fails on every line and is dropped without an error, so the file gives no hits.
- Do not open a second message index on the same cache file for saved outputs: each refresh deletes the rows of every path it is not given.

---
## Evidence

### Code

**E1.** `src/sources/claude/message-index.ts` `openMessageIndex` takes a single `textOf: (line) => string | null`, which `messageRows` applies to every line of each file it indexes; `src/sources/claude/index.ts` passes `searchedText`, which parses the line with `parseJsonLine`, and `firstMatch` parses each candidate line with `parseJsonLine` before matching.

**E2.** `src/sources/claude/index.ts` `getClaudeJsonlPaths` lists `.jsonl` files directly under project directories, so no `tool-results` file is read.

### Outside

**E3.** Measured on this machine 2026-12-01: `~/.claude/projects` holds 412 files under `tool-results/`, 383 of them `.txt` or `.json` (155 MB), the rest `.pdf`, `.jpg`, `.png` and `.html`; 303 session files contain `Full output saved to:` followed by the path and a `Preview (first 2KB)`; `taint` is in a saved output and nowhere else of its session in 2 sessions.
