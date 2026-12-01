---
# claude-sessions-41he
title: Pass the Claude projects directory into the Claude source
status: completed
type: task
priority: normal
created_at: 2026-11-22T21:11:55Z
updated_at: 2026-12-01T19:22:49Z
blocking:
    - claude-sessions-jkd0
---

## Review

**Decision: Let tests choose which folder Claude Code sessions are read from. The program itself still reads your real Claude Code history.**
- tests can read sessions from a throwaway folder instead of your real history
- nothing you see changes: `list`, `show`, `resume` and `search` still read `~/.claude/projects` and print what they do today
- nothing else changes

| Situation | What you'll see |
|---|---|
| Any command, before and after | The same output |

**Breaks or can't be undone:** nothing.

**Not in this bean:** the generated session histories that test against a temporary folder (claude-sessions-jkd0).

**My choices, unconfirmed:** none.

**Background**: `src/sources/claude/index.ts` reads one projects directory, fixed when the module loads [E1]; `claudeSource` is the only entry point used outside the file [E2].

## The edit

### Commit 1: Pass the Claude projects directory into the Claude source

A Claude source built for one projects directory. `createClaudeSource(projectsDir)` returns the `SessionSource`, and its discovery and search both list `projectsDir` [E1]. `claudeSource` keeps its name, becomes `createClaudeSource` of `~/.claude/projects`, and the registry keeps using it [E2]. `loadTranscript` and `getResumeTarget` work from the session's own file and are untouched.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/sources/claude` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) discovery from a source built for a temporary directory, holding one fixture copied into a project subfolder (discovery reads only `*.jsonl` files one level down), returns exactly that fixture's session, none from `~/.claude/projects`.

### Manual

- `bun src/index.ts list > /tmp/before.txt` before the commit, then again after; `diff` prints nothing. Same for `search functools`. Needs your real session history, so it cannot be a test.
- Negative: make discovery list `~/.claude/projects` regardless of `projectsDir`; the test fails.

## Do not

- Read `HOME` inside `createClaudeSource`'s discovery or search: a test's directory would be ignored.

---

## Evidence

### Code

**E1.** `src/sources/claude/index.ts` builds the projects directory as the module constant `CLAUDE_DIR` from `HOME`, read by `getClaudeJsonlPaths`, which `discoverClaudeSessions` and `searchClaudeSessions` both call.

### Lists

**E2.** Outside `src/sources/claude/index.ts`, only the registry uses the Claude source, through `claudeSource`.
```sh
rg -l 'claudeSource|searchClaudeSessions|discoverClaudeSessions|getClaudeJsonlPaths' src --glob '!src/sources/claude/index.ts'
```
```expect
src/services/source-registry.ts
```
