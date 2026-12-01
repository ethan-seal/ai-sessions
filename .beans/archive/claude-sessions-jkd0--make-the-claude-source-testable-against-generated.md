---
# claude-sessions-jkd0
title: Make the Claude source testable against generated session trees
status: completed
type: task
priority: normal
created_at: 2026-11-22T16:36:50Z
updated_at: 2026-12-01T19:31:41Z
---

## Review

**Decision: Reorganise how Claude Code sessions are read so tests can check `list` and `search` against made-up session folders, without changing what any command prints.**
- the code is reorganised so tests can create fake Claude Code session histories, and the tests in claude-sessions-xm7f and claude-sessions-vdwg will reuse them
- nothing you see changes: `list`, `show`, `resume` and `search` print what they do today
- groundwork for saving session details between runs (claude-sessions-xm7f) and faster search (claude-sessions-vdwg); nothing else changes

| Situation | What you'll see |
|---|---|
| Any command, before and after | The same output |

**Breaks or can't be undone:** nothing.

**Not in this bean:** building the Claude source for a given projects directory (claude-sessions-41he, the blocker); telling an unreadable session file apart from one with no session (claude-sessions-psrs); saving session details between runs (claude-sessions-xm7f); faster search (claude-sessions-vdwg); search dropping every result on one malformed message (claude-sessions-r4wb).

**My choices, unconfirmed:** none.

**Background**: the tests of the Claude source in `src/sources/claude/index.ts` only parse fixture files [E1]. For a session without `cwd`, parsing looks up its project directory on the filesystem in the same step [E2].

## The edit

### Commit 1: Generate Claude projects directories for tests

A seeded generator of session histories, in a test-support module beside the Claude source, shared by the later cache and index tests.

- `claudeHistory(seed)` yields steps; each applies one change to a temporary projects directory and returns what discovery should now give, computed from what it wrote, never by calling the source.
- Steps: add a session, append records, delete a file, rewrite a file at the same size, add a file with no prompt, add a session without `cwd`, create or remove the directory its folder name points to.
- Records, written with `JSON.stringify`, cover: string content, text blocks, whitespace-only text, NUL, `tool_use` with and without name or input, `input: null`, `tool_result` with string, array or missing content, sub-blocks of other types, escaped `\/` in the JSON.
- Session files are `*.jsonl`, not named `agent-*`, one folder below the projects directory: discovery reads only those.

A session without `cwd` sits in a folder encoding `<root>/a-b`, `<root>` a fresh temporary directory: its expected project directory is `<root>/a-b` while that directory exists, else `<root>/a/b`, passed through `tildify` [E2]. The generator never creates `<root>/a`, and refuses to start unless the folder name encoding `<root>` decodes back to `<root>` and no entry in `<root>`'s parent is named `<root>`'s basename followed by `-`: the decoder tries the longest run first [E2].

### Commit 2: Compute a Claude session's project directory after parsing

Parsing splits into what depends only on the session file, which claude-sessions-xm7f caches by the file's size and mtime, and the project directory, which can depend on other folders existing [E2]. `parseClaudeRecords` returns the session without `projectDir`, and `parseClaudeSession` adds `projectDir` afterwards, the same way as today. `parseClaudeSession` returns what it does today.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/sources/claude` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) discovery over a generated history, sorted by path, equals the generator's expected sessions after every step. `SEED=<n>` replays one history.
- [ ] (commit 1) searching a word one string of a generated session holds returns that session, with the role [E3] that string gives. Words are 12 random lowercase letters, in non-meta `user` or `assistant` records of sessions with a `sessionId` and a prompt, never in both a text and a tool block of one record; those records have no `tool_result` without content (claude-sessions-r4wb).

### Manual

- `bun src/index.ts list > /tmp/before.txt` before commit 1, then after commit 2; `diff` prints nothing. Same for `search functools`.
- Negative: make the generator's expected sessions skip the first prompt; the discovery test fails.

## Do not

- Compute the generator's expected values by calling the Claude source: the tests would then pass for any change in it.
- Change what discovery or search return.

---

## Evidence

### Code

**E1.** `src/sources/claude/index.test.ts` only calls `parseClaudeSession` on files in `src/sources/claude/fixtures`.

**E2.** `src/sources/claude/index.ts` `parseClaudeRecords` sets `projectDir` to `tildify(cwd)`, or, when no user record has a `cwd`, to `dirNameToPath` of the file's folder name, in order:
1. strips a leading `-` and splits the name on `-`;
2. from `/`, joins at each level the longest run of parts naming an existing entry, else one part; an empty part starting a segment (from `--`) is skipped and gives that segment a `.` prefix, while inside a longer run it is kept, so `a--b` can match an entry of that name;
3. applies `tildify`.

**E3.** `src/sources/claude/index.ts` `matchRoleInRecord` gives null for meta records and records whose `type` is not `user` or `assistant`; otherwise it tests string content and text blocks first, giving the record's `type`, then tool blocks, giving `tool`.
