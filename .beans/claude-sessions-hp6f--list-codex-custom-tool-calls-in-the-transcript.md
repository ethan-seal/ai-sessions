---
# claude-sessions-hp6f
title: List Codex custom tool calls in the transcript
status: draft
type: feature
created_at: 2026-12-01T21:34:50Z
updated_at: 2026-12-01T21:34:50Z
parent: claude-sessions-nrli
---

## Review

**Decision: Codex sessions show and search their custom tool calls (`apply_patch`, `exec`) and the outputs, as they already do for `exec_command`.**

- A transcript gap, not a new view: Codex records patches and scripts as `custom_tool_call` and `custom_tool_call_output`, which `show` skips, so a Codex session reads as if its edits never happened.
- The entries look like the existing tool entries: `[tool_call: apply_patch]` and the patch, then `[tool_result]` and the output.
- Only the Codex source changes; they are also matched by `search`.

| Situation | What you'll see |
|---|---|
| `show <codex id>` over a session that applied a patch | A `Tool` entry `[tool_call: apply_patch]` with the patch text, then a `Tool` entry `[tool_result]` with the output |
| `search <text from a patch>` | The Codex session is found, role `tool`, as for text in `exec_command` calls |

**Breaks or can't be undone:** nothing; `show` of Codex sessions gets longer.

**Not in this bean:** reading the patch's files or an exit code out of these records (Carry tool-call facts on transcript entries); the digest.

**My choices, unconfirmed:** none.

**Background**: `codexResponseItemEntry` turns `message`, `function_call` and `function_call_output` payloads into entries and ignores every other `response_item` payload type, so the `custom_tool_call` and `custom_tool_call_output` payloads Codex writes for `apply_patch` and `exec` leave no entry [E1]. A custom call's `input` is a string; its output is a string, or a list of `input_text` blocks (rollouts under `~/.codex/sessions`, 2026-12-01).

## The edit

### Commit 1: Codex entries for custom tool calls

`codexResponseItemEntry` handles `custom_tool_call` like `function_call` (the call's `input` where `function_call` has `arguments`) and `custom_tool_call_output` like `function_call_output`, with the output taken from a string or from the text of each `input_text` block joined by newlines. Both appear in `show` and `search`, and an empty output gives no entry, as today.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/sources/codex` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) `loadCodexTranscript` over a temp rollout holding an `apply_patch` call with a string output and an `exec` call with a list output: four entries in file order, texts as in the table, the list output's blocks joined.
- [ ] (commit 1) A rollout with only `custom_tool_call` records and no messages still falls back to the `event_msg` entries when the response entries hold no user or assistant message, as before.

### Manual

- `search` for a path edited by a real `apply_patch` call finds that session (the Codex search reads the fixed rollout directory, so no test seam).

## Do not

- Do not let these entries into `codexFirstUserMessage`: a session's first message stays a user message.

---

## Evidence

### Lists

**E1.** `src/sources/codex/index.ts` `codexResponseItemEntry` returns an entry only for payload types `message`, `function_call` and `function_call_output`; it never names `custom_tool_call`: `grep -c custom_tool_call src/sources/codex/index.ts` → prints `0`
