---
# claude-sessions-kmjd
title: Show a rule-based digest of a session with show --digest
status: draft
type: feature
priority: normal
created_at: 2026-12-01T21:36:22Z
updated_at: 2026-12-01T21:56:29Z
parent: claude-sessions-nrli
blocked_by:
    - claude-sessions-uegy
    - claude-sessions-bb6w
    - claude-sessions-pt7g
    - claude-sessions-qgv7
---

## Review

**Decision: `show <id> --digest` prints a condensed view of a session built by fixed rules, no model.**

- A transcript digest: prompts, conclusions, edits and commands stay; file reads and noise shrink to markers, with the address to fetch the original.
- Per turn it keeps the user prompt, the final assistant text, edit and write calls as diffs, and each bash command with its exit code and the head and tail of its output (5 lines each).
- A read result becomes `[read <path>:<L1>-<L2>, <N> lines]`; later reads of the same path join the first one's marker. System reminders, injected skill and context text, and other tool calls (web, search, task) are left out.
- Applies to Claude, OpenCode and omp fully. Codex has edits (`apply_patch`) and commands, but no reads (its reads are shell commands). `--records` and `--around` choose the entries first.

| Situation | What you'll see |
|---|---|
| `show <id> --digest` | The session header, then per turn `── User [date] #addr ──` and the prompt, `[read src/a.ts, 120 lines] #addr`, `[read src/b.ts ×3: 1-40, 30-90, 1-40] #addr`, a diff under `edit src/a.ts #addr`, `$ bun test [exit 1] #addr` with output, and the final reply. |
| Output cut short | `[... 212 lines omitted; show <id> --records 4182913-4290011]` |
| `--digest` with `--short` | `Error: --digest cannot be combined with --short.`, exit 1 |

**Breaks or can't be undone:** nothing; plain `show` is unchanged.

**Not in this bean:** replacing already-returned content (seen markers); a total size cap (output budgets); a digest of search hits (compact search).

**My choices, unconfirmed:** 5 head and 5 tail lines of output; other tool calls omitted; compaction summaries and Codex `# AGENTS.md instructions`, `<skill>` and `<hook_prompt` text count as injected context; `[exit N]` shown only where the source states one (Claude, Codex).

**Background**: `show` prints every entry; `--short` only cuts each to 200 characters [E1]. Claude and omp already leave thinking, attachments, system and api-request records out of a transcript [E2]; what remains is reminder text inside entries, injected context beyond the six prefixes `isMetaOrCommand` knows [E3], and bulk tool output. Entries gain call ids, kinds, paths, ranges, patches and exit codes in the facts bean (Carry tool-call facts on transcript entries).

## The edit

### Commit 1: Digest skeleton: prompts and final replies

A function from entries to the digest text, and `show --digest`. It groups entries into turns (as `--around` does), keeps each user entry and the last assistant entry of the turn, strips `<system-reminder>` spans, drops injected-context user entries [E3, E4], and prints addresses. Tool entries are dropped for now.

### Commit 2: Edits, writes and commands

Pairs each call with its result by `callId`. An edit prints `edit <path> #addr` and its patch (old and new text as `-`/`+` lines, or the patch as the source gave it); a write prints `write <path>`, then its content as `+` lines. A bash call prints `$ <command> [exit N]`, then its output: all of it up to 10 lines, else 5, the omission notice above, 5. Any block over 40 lines is cut the same way.

### Commit 3: Reads

A read result prints `[read <path>:<L1>-<L2>, <N> lines] #addr`, L1 being the range's first line (1 when none), N the result's line count; a failed read prints the result's first line. Later reads of a path in the session add their range to the first read's marker as `×k: <ranges>`.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/output src/domain src/cli` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) Over generated sessions (seeded): every user prompt appears; no `<system-reminder>` text appears; each turn's last assistant text appears and no earlier one does.
- [ ] (commit 1) `--digest --short` raises the table's error.
- [ ] (commit 2) Fixed entries: a 3-line and a 300-line output, a failed command, a call without a result, an edit and a write: lines and omission notices as specified; the notice's range equals the omitted records.
- [ ] (commit 3) Reads of one path in three ranges give one marker with `×3`; `N` equals the result's line count; a failed read keeps its first line.

### Manual

- A real 1 MB or larger Claude session: `show <id> --digest | wc -c` against `show <id> | wc -c`; every omission notice names a range `--records` returns.
- Negative: make the tail cut keep the head twice; the commit 2 test fails. Restore it.

## Do not

- Do not pair results by order: parallel calls come back in any order (the facts bean's `callId`).
- Do not drop a user prompt that merely mentions a reminder or skill: strip only whole `<system-reminder>` spans and entries that start with an injected-context prefix.

---

## Evidence

### Code

**E1.** `src/commands/show.ts` `cmdShow` prints `renderTranscript` over every entry; `src/output/human.ts` `renderTranscriptEntries` truncates to 200 characters under `short` and drops nothing else.

**E2.** `src/sources/claude/index.ts` `transcriptEntriesForRecord` returns entries only for `user` and `assistant` records and only for `text`, `tool_use` and `tool_result` blocks, so thinking, attachment, system and api-request records give none; `src/sources/omp/index.ts` `ompEntries` returns entries only for `message` records.

### Lists

**E3.** `src/shared/messages.ts` `isMetaOrCommand` tests six prefixes: `grep -c 'startsWith(' src/shared/messages.ts` → prints `6`

### Outside

**E4.** Codex rollouts under `~/.codex/sessions` (2026-12-01) hold user messages beginning `# AGENTS.md instructions`, `<skill>` and `<hook_prompt`; a Claude session's non-meta user text can begin `This session is being continued from a previous conversation`.
