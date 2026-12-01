---
# claude-sessions-psrs
title: Tell an unreadable Claude session file apart from one with no session
status: completed
type: task
priority: normal
created_at: 2026-11-22T22:20:36Z
updated_at: 2026-12-01T19:33:03Z
blocking:
    - claude-sessions-xm7f
---

## Review

**Decision: Tell a Claude Code session file that cannot be read apart from one that holds no session.**
- today both look the same, so once session details are saved between runs (claude-sessions-xm7f), a file that failed to read once could be remembered as having no session and stay missing from `list` and `search` until the file changes
- nothing you see changes: `list`, `show`, `resume` and `search` print what they do today
- groundwork for saving session details between runs (claude-sessions-xm7f); nothing else changes

| Situation | What you'll see |
|---|---|
| Any command, before and after | The same output |

**Breaks or can't be undone:** nothing.

**Not in this bean:** the cache that stores no-session results but never unreadable ones (claude-sessions-xm7f).

**My choices, unconfirmed:** none.

**Background**: parsing a Claude session file in `src/sources/claude/index.ts` gives the same null for an unreadable file, an empty file and a file without a prompt [E1]. The JSONL reader it goes through is shared with the Codex source [E2].

## The edit

### Commit 1: Tell an unreadable Claude session file apart from one with no session

Parsing a file gives one of three outcomes: unreadable, no session (no records, no `sessionId` or no prompt), or the session [E1]. Any read failure is unreadable, including a file deleted after it was listed. Discovery and search drop the first two, as today; search already skips a file it cannot read before parsing it. Only Claude session parsing changes: `readFileBytes`, `readJsonlObjects` (shared with Codex, [E2]) and `show`'s transcript loading, which also reads through `readClaudeRecords`, behave as today; records that throw today still throw.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/sources/claude` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) a mode-000 file gives unreadable (skipped when run as root); an empty file and one with records but no prompt give no session.

### Manual

- `bun src/index.ts list > /tmp/before.txt` before the commit, then again after; `diff` prints nothing. Same for `search functools`. Needs your real session history, so it cannot be a test.
- Negative: make an unreadable file give no session; the mode-000 test fails.

## Do not

- Report a file that exists but cannot be read as no session: the cache in claude-sessions-xm7f would keep that result until the file changes.

---

## Evidence

### Code

**E1.** Parsing a file, in order:
1. `src/sources/claude/index.ts` `parseClaudeSession` reads records through `readClaudeRecords`, which calls `readJsonlObjects`;
2. `src/shared/jsonl.ts` `readJsonlObjects` returns `[]` when `readFileBytes` fails, as for an empty file;
3. `parseClaudeRecords` returns null when there is no `sessionId` or no prompt, so no records gives the same null as no prompt.

### Lists

**E2.** `readJsonlObjects` is used by the Claude and Codex sources, and its own test.
```sh
rg -l 'readJsonlObjects' src
```
```expect
src/shared/jsonl.test.ts
src/shared/jsonl.ts
src/sources/claude/index.ts
src/sources/codex/index.ts
```
