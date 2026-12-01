---
# claude-sessions-pt7g
title: Carry tool-call facts on transcript entries
status: draft
type: feature
priority: normal
tags:
    - refactor
created_at: 2026-12-01T21:34:15Z
updated_at: 2026-12-01T21:35:02Z
parent: claude-sessions-nrli
blocked_by:
    - claude-sessions-uegy
    - claude-sessions-hp6f
---

## Review

**Refactor: `TranscriptEntry` gains optional tool facts (call id, kind, path, line range, edit patch, exit code) that Claude, Codex, omp and OpenCode fill from their own records; no output changes.**

**For:** the digest bean (Show a rule-based digest of a session with `show --digest`), which pairs each result with its call and renders reads, edits and commands by kind. Without it the digest would re-parse each source's raw tool inputs, and entries do not say which result belongs to which call.

**Not in this bean:** rendering any of it (the digest bean); a tool kind for web, search or task calls (they stay `other`); Codex reads (Codex has no read tool, its reads are `exec_command` shell calls and stay commands).

**Background**: A tool entry holds the tool's name and its input or output as text [E1]. No source reads the id that pairs a call with its result (`tool_use_id`, `toolCallId`, `call_id`, `callID`) [E2], and the structured arguments (`old_string`, `offset`, `path`) are flattened into pretty-printed JSON before the entry is built [E1]. Each source maps its records to entries at one place [E1].

## The edit

### Commit 1: Claude and OpenCode fill tool facts

`TranscriptEntry` gets optional `callId`, and on calls `kind` (`read`, `edit`, `write`, `bash`, `other`), `path`, `range` (first and last line requested, when given) and `patch` (old and new text for edits, the content for writes); on results, the `callId` of their call and `exitCode` when the record states one. Claude: `Edit`, `Write`, `Read`, `Bash` by name; a `Bash` result's first line `Exit code N` gives N, and a result without it that is not an error gives 0, since Claude Code states only failures. OpenCode: `edit`, `write`, `read`, `bash`; its call and result share a part, so they share the id; no exit code.

### Commit 2: Codex and omp fill tool facts

omp: `read`, `edit`, `write`, `bash` by `toolName`, ids from `toolCall.id` and `toolResult.toolCallId`; an `edit` keeps its patch text as `patch`; a `bashExecution` record is a `bash` call; no exit code. Codex: `apply_patch` custom calls are `edit`s with their patch text, `exec_command` a `bash` call whose result's `Process exited with code N` line gives `exitCode`, an `apply_patch` or `exec` result's `Exit code: N` line likewise; ids from `call_id`.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/sources` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commits 1, 2) Unchanged: for the fixture sessions of each testable source, `role`, `text`, `timestamp` and `toolName` of every entry equal those before the change.
- [ ] (commit 1) Claude fixture with an `Edit`, a `Write`, a `Read` with `offset` and `limit`, a failing and a passing `Bash`: facts as listed above, result and call share `callId`, parallel calls pair by id and not by order.
- [ ] (commit 2) omp and Codex fixtures: same checks, with the Codex exit code taken from its output line.

### Manual

- OpenCode has no database seam (fixed path): in a real session, `Read`/`Edit` entries carry path and range when inspected from a scratch `bun -e` call of `loadOpencodeTranscript`.

## Do not

- Do not change `text` of any entry, or drop one: `search`, `show` and the digest bean read it.
- Do not fill `exitCode` by guessing from the output of a source that does not state it.

---

## Evidence

### Code

**E1.** `src/domain/transcript.ts` `TranscriptEntry` holds `timestamp`, `role`, `text`, `toolName`, `command`, `fileRefs` and `rawSourceRef`; each source's `transcriptEntries` mapping (Claude `transcriptEntriesForRecord`, omp `ompEntries`, Codex `toTranscriptEntry`, OpenCode `toolEntriesFromPart`) builds a tool call's `text` with `JSON.stringify` of its input.

### Lists

**E2.** No source module reads a call/result pairing id.
```sh
rg -c "tool_use_id|toolCallId|call_id|callID" src/sources/claude/index.ts src/sources/codex/index.ts src/sources/omp/index.ts src/sources/opencode/index.ts
```
→ exit 1
