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
- Recall: a long web page, test log or listing that a tool returned is searched past the 2 KB preview the transcript keeps.
- The hit's label names the saved file, so an agent can read it directly.
- Claude Code only; `list`, `show` and every other source are unchanged.

| Situation | What you'll see |
|---|---|
| A term that is only in a saved output | The session's line, then `    [tool, saved output ~/.claude/projects/-home-u-proj/<session>/tool-results/bb5mehkre.txt] "…preview…"` |
| A term also in the session's own transcript or a subagent's | The transcript hit, as before; the saved output is the last choice |
| A term only in an image, PDF or HTML output | Not found: only `.txt` and `.json` files are searched |

**Breaks or can't be undone:** searches return more sessions; the first search after upgrading prints `Indexing session history…` and the cache file grows by about 150 MB [E3]. Deleting the cache directory is safe.

**Not in this bean:** subagent transcripts (Search Claude subagent transcripts and link hits to the session that launched them, the blocker); omp's `local/` spill files and OpenCode's `tool-output/` directory (not planned); dropping these hits by role (Filter search hits by message role: they are `tool` hits).

**My choices, unconfirmed:** `.txt` and `.json` only; the label prints the file's full path with `~`; precedence is the session's own transcript, then a subagent, then a saved output; no option to turn it off.

**Background**: when a tool result is too large, Claude Code writes it to `<session>/tool-results/<name>.txt` or `.json` and leaves in the transcript a `<persisted-output>` block holding the size, the path and the first 2 KB [E3]. Search sees that preview and not the file. The message index applies one text function to every line of every file it holds, parsing each line as a JSON record [E1], and `getClaudeJsonlPaths` never lists a `tool-results` file [E2].

## The edit

### Commit 1: Search saved outputs by scan

A session's saved outputs are a third kind of file search reads, listed under the same session directory as the subagent transcripts of the blocker, a hit reported under that session. A file's text is searched line by line as plain text, role `tool`. `SearchResult` gains the file's path; `renderSearchResults` prints it in the label. Precedence per session is in the table. Files that are not `.txt` or `.json`, or that cannot be read as UTF-8, are skipped.

### Commit 2: Answer saved outputs from the index

The index stores a saved output's lines as rows of their own, with the line's byte offset, and answers them the same way as transcript lines: a file is read only at its candidate lines, and scanned when the index cannot vouch for it. Its version constant is bumped so existing rows are rebuilt.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/sources/claude` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) A word planted only in `<session>/tool-results/x.txt` finds the session, with the file's path in the result; the same in `x.json`; not in `x.pdf` or `x.png`.
- [ ] (commit 1) A word in the session's transcript and in a saved output gives the transcript's preview.
- [ ] (commit 2) Over a generated history that adds, grows and deletes saved outputs, searching through the index gives what a scan gives.

### Manual

- `bun src/index.ts search taint` finds 2 sessions more than before the change [E3]; the printed path opens with `cat`.
- Negative: skip `tool-results` in the file list locally; the first test fails. Restore it.

### Code review

- Saved outputs reach the index only through the path that gives them plain-text lines.

## Do not

- Do not parse a saved output as JSONL: a `.json` output is one document, not records.
- Do not list a saved output as a session or hand its path to the summary store.

---
## Evidence

### Code

**E1.** `src/sources/claude/message-index.ts` `openMessageIndex` takes a single `textOf`, and `indexFile` applies it to every line of every path given.

**E2.** `src/sources/claude/index.ts` `getClaudeJsonlPaths` lists `.jsonl` files directly under project directories, so no `tool-results` file is read.

### Outside

**E3.** Measured on this machine 2026-12-01: `~/.claude/projects` holds 412 files under `tool-results/`, 383 of them `.txt` or `.json` (155 MB), the rest `.pdf`, `.jpg`, `.png` and `.html`; 303 session files contain `Full output saved to:` followed by the path and a `Preview (first 2KB)`; `taint` is in a saved output and nowhere else of its session in 2 sessions.
