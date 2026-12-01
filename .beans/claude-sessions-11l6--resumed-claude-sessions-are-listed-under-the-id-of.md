---
# claude-sessions-11l6
title: Resumed Claude sessions are listed under the id of the session they continue
status: draft
type: bug
priority: normal
created_at: 2026-12-01T21:43:58Z
updated_at: 2026-12-01T21:47:15Z
---

## Review

**Symptom**: `ai-sessions list` shows the id `174763ee-ef0a-4dfc-ab84-d165e13d4945` on two rows, and `ai-sessions show d935855d-9775-4dc7-9dda-289a3fd6417b` prints `Session not found`, though `~/.claude/projects/-home-ethans/d935855d-9775-4dc7-9dda-289a3fd6417b.jsonl` exists.

**Decision: a Claude session's id is its file's name, not the id on the file's first message.**
- Why: a file that continues an earlier session starts with one message that still carries the earlier session's id, and `list` shows that id instead of the file's own.
- Nothing else `list`, `show` and search print for a session changes: its first message, directory and times stay the same.

| Situation | What you'll see |
|---|---|
| `list` over a file `b.jsonl` whose first message says session `a` | One row for `b`, none for `a` unless `a.jsonl` exists |
| `show b`, `resume b` | The session in `b.jsonl`, resumed with `claude --resume b` |

**Breaks or can't be undone:** the nine affected sessions on this machine [E3] change id in `list` and search; a saved old id now names the earlier session, which is the one Claude Code means by it. The first run parses every session file again.

**Not in this bean:** linking a continuation to the session it continues; the label of these sessions, which is their stub first message `[Request interrupted by user for tool use]`.

**Background**: `getClaudeResumeTarget` hands a session's `id` to `claude --resume` [E2].

**Root cause**:
1. Claude Code starts a continuation file with a stub user record carrying the earlier session's `sessionId`; the file's other records carry its own [E3].
2. `parseClaudeRecords` returns the stub's id as the session's [E1].
3. Two files list under one id, the continuation under none of its own; `findSessionById` finds the first row for the id, and the continuation's real id finds nothing.

**Reproduction**: in a temporary projects directory write `b.jsonl` with a first user record `{"type":"user","sessionId":"a",…}` and a second `{"type":"user","sessionId":"b",…}`; `parseClaudeSession` gives id `a`.

**Expected**: id `b`.

## The edit

### Commit 1: Take the session id from the file name

`parseClaudeRecords` takes `id` from the session file's name without `.jsonl`, and a file with no user record or no message still gives no session. `SUMMARY_VERSION` is bumped so cached rows are parsed again. The generator already names files by session id.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/sources/claude` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) The reproduction's file gives id `b`, a file whose records all say its own name still gives it, and discovery over both `a.jsonl` and `b.jsonl` lists two ids.

### Manual

- `bun src/index.ts list | rg -c 174763ee` prints `1` after the change, and `show d935855d-9775-4dc7-9dda-289a3fd6417b` prints the session.
- Negative: restore the record's id locally; the test fails.

## Do not

- Do not skip the `SUMMARY_VERSION` bump: cached rows would keep listing the wrong ids.

---
## Evidence

### Lists

**E1.** `src/sources/claude/index.ts` takes the id from the first user record that has one: `rg -c "userRecords.find\(\(record\) => record.sessionId\)" src/sources/claude/index.ts` → prints `1`, after prints `0`

**E2.** `src/sources/claude/index.ts` resumes with `session.id`: `rg -c '"--resume", session.id' src/sources/claude/index.ts` → prints `1`

### Outside

**E3.** Measured on this machine 2026-12-01: 9 of 6442 session files in `~/.claude/projects` open with a user record whose `sessionId` is another session's id, then carry their own on every other record; each of the 9 earlier ids is a file that exists; the first message is `[Request interrupted by user for tool use]` in the one inspected (`d935855d-…`).
