---
# claude-sessions-pt7g
title: Carry tool-call facts on transcript entries
status: draft
type: feature
priority: normal
tags:
    - refactor
created_at: 2026-12-01T21:34:15Z
updated_at: 2026-12-01T21:56:29Z
parent: claude-sessions-nrli
blocked_by:
    - claude-sessions-uegy
    - claude-sessions-hp6f
    - claude-sessions-qgv7
---

## Review

**Refactor: `TranscriptEntry` gains optional tool facts (call id, kind, path, line range, edit patch, exit code) that Claude, Codex, omp and OpenCode fill from their own records; no output changes.**

**For:** the digest bean (Show a rule-based digest of a session with `show --digest`), which pairs each result with its call and renders reads, edits and commands by kind. Without it the digest would re-parse each source's raw tool inputs.

**Not in this bean:** rendering any of it (the digest bean); a tool kind for web, search or task calls (they stay `other`); Codex reads (Codex has no read tool, its reads are `exec_command` shell calls and stay commands); Codex custom tool calls as entries (claude-sessions-hp6f, a blocker).

**Background**: A tool entry carries its input or output as text; `toolName` is optional and only some sources set it [E1]. No source reads the id that pairs a call with its result (`tool_use_id`, `toolCallId`, `call_id`, `callID`) [E6]. Claude, OpenCode and omp tool calls flatten their arguments into pretty-printed JSON [E2]; Codex keeps the raw argument string inside a `[tool_call: <name>]` text and drops the payload before `toTranscriptEntry`, which sees only role, text and time [E3]. omp's `bashExecution` call is the bare command, and the record's `exitCode` is ignored [E4]. Claude's block types and OpenCode's part parse declare none of the pairing or error fields [E5]. `fileRefs` is declared and never set [E7].

## The edit

### Commit 1: Pin today's transcript entries for Claude, omp and Codex

A characterization test over the Claude and omp fixtures, plus a temporary Codex rollout (message, `function_call`, `function_call_output`) read through `loadCodexTranscript` in a new Codex test file that sets `CODEX_HOME` before importing the module [E8]. It asserts `role`, `text`, `timestamp` and `toolName` of every entry and passes on the current code.

### Commit 2: Claude and OpenCode fill tool facts

`TranscriptEntry` gets optional `callId`, and on calls `kind` (`read`, `edit`, `write`, `bash`, `other`), `path`, `range` (first and last line requested, when given) and `patch` (old and new text for edits, the content for writes); on results, the `callId` of their call and `exitCode` when the record states one. A `bash` call fills the existing `command`; the unused `fileRefs` is removed in favour of `path`. Claude: `Edit`, `Write`, `Read`, `Bash` by name, ids from `tool_use.id` and `tool_result.tool_use_id`; a `Bash` result's first line `Exit code N` gives N, and a result without it whose `is_error` is absent or false gives 0, since Claude Code states only failures. OpenCode: `edit`, `write`, `read`, `bash`; call and result share the part's `callID`; a call with no output has no result entry, which is fine; no exit code.

### Commit 3: Codex and omp fill tool facts

omp: `read`, `edit`, `write`, `bash` by `toolName`, ids from `toolCall.id` and `toolResult.toolCallId`; an `edit` keeps its patch text as `patch`. A `bashExecution` record is a `bash` call and its result, both taking the record's own `id` as `callId`, with `exitCode` from the record's `exitCode`. Codex: the facts are read from the payload in `codexResponseItemEntry` and carried on its entry to `toTranscriptEntry`, on both the `response_item` and `event_msg` paths; ids from `call_id`; `exec_command` is a `bash` call whose result's `Process exited with code N` line gives `exitCode`; once hp6f adds them, `apply_patch` custom calls are `edit`s with their patch text, and an `apply_patch` or `exec` result's `Exit code: N` line gives `exitCode`.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/sources` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commits 1, 2, 3) Unchanged: the commit 1 characterization test passes after every commit.
- [ ] (commit 2) Claude fixture with an `Edit`, a `Write`, a `Read` with `offset` and `limit`, a failing and a passing `Bash`: facts as listed above, result and call share `callId`, parallel calls pair by id and not by order.
- [ ] (commit 3) omp fixture with a `toolCall` edit and a `bashExecution` with `exitCode: 1`; Codex rollout with an `exec_command` call and output: same checks, with omp's exit code from the record and Codex's from its output line.

### Manual

- Before commit 1, save `ai-sessions show <id>` for one real OpenCode and one real Codex session; after each commit, diff (expect empty). OpenCode has no database seam (fixed path), so this is its only unchanged check.
- OpenCode facts: in a real session, `read`/`edit` entries carry `path`, `range` and `callId`, inspected from a scratch `bun -e` call of `loadOpencodeTranscript`.

## Do not

- Do not change `text` of any entry, or drop one: `search`, `show` and the digest bean read it.
- Do not fill `exitCode` for OpenCode from text in its output: a command that prints `exit code 1` would get an exit code its source never recorded, and the digest would show it as fact.

---

## Evidence

### Code

**E1.** `src/domain/transcript.ts` `TranscriptEntry` holds `timestamp`, `role`, `text` and optional `toolName`, `command`, `fileRefs`, `rawSourceRef`; Claude and OpenCode results and every Codex entry leave `toolName` unset.

**E2.** Claude `transcriptEntriesForRecord` (via `stringifyToolInput`), omp `ompEntries` for `toolCall` blocks and OpenCode `toolEntriesFromPart` build a call's `text` with `JSON.stringify(input, null, 2)`.

**E3.** `src/sources/codex/index.ts` `codexResponseItemEntry` builds `` `[tool_call: ${name}]\n${args}` `` from the raw `payload.arguments` and returns only `{role, text, time}`; `toTranscriptEntry` maps that shape; `codexDisplayEntries` may use `event_msg` entries instead.

**E4.** `src/sources/omp/index.ts` `ompEntries` turns a `bashExecution` message into a call whose `text` and `command` are the command string, and never reads `exitCode`; the record carries `exitCode` (the fixture in `src/sources/omp/index.test.ts`, and real sessions).

**E5.** `src/sources/claude/index.ts` `ToolUseBlock` has no `id` and `ToolResultBlock` no `tool_use_id` or `is_error`; real records carry all three. `src/sources/opencode/index.ts` parses a part as `{type, tool, state}` and never reads its `callID`.

### Lists

**E6.** No source module reads a call/result pairing id.
```sh
rg -c "tool_use_id|toolCallId|call_id|callID" src/sources/claude/index.ts src/sources/codex/index.ts src/sources/omp/index.ts src/sources/opencode/index.ts
```
→ exit 1

**E7.** `fileRefs` appears only in `src/domain/transcript.ts`: `rg -l fileRefs src` → prints `src/domain/transcript.ts`

**E8.** The Codex source reads `CODEX_HOME` once, at module load: `rg -c "process.env.CODEX_HOME" src/sources/codex/index.ts` → prints `2`
