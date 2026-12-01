---
# claude-sessions-w4hs
title: Make search --help print usage instead of searching for it
status: draft
type: bug
priority: normal
created_at: 2026-12-01T21:35:48Z
updated_at: 2026-12-01T21:47:55Z
parent: claude-sessions-zefk
---

## Review

**Symptom**: `ai-sessions search --help` prints `No sessions found matching "--help"` (or lists sessions that contain the text) instead of usage. `list --help` lists every session, `resume --help` looks for a session named `--help`, and `show --help` fails with `Usage: ai-sessions show <session-id> [--short]`.

**Decision: `--help` or `-h` after any command prints the help text and exits 0.**

- Today an option a command does not recognise is treated as part of what you typed: a search term, a list filter or a session id.
- `list`, `show`, `resume` and `search` all behave the same way; an unknown command still errors.

| Situation | What you'll see |
|---|---|
| `ai-sessions search --help`, `search foo -h`, and the same after `list`, `show` or `resume` | the text `ai-sessions help` prints, exit 0 |
| Any other arguments | as today |

**Breaks or can't be undone:** a search for the literal text `--help` or `-h` can no longer be typed.

**Not in this bean:** per-command help text; the help text keeps listing every command's options.

**My choices, unconfirmed:** `-h` counts as `--help`; the general help is printed for every command, not that command's section.

**Background**: `parseCliArgs` recognises `--help` and `-h` only as the command [E1]. `parseSearchArgs` takes any argument that is not a known option as part of the term, `parseListArgs` skips arguments starting `--`, and `parseResumeArgs` takes the first argument as the session id [E2].

**Root cause**: `ai-sessions search --help` reaches `parseSearchArgs` with `--help`, which is not an option it knows, so it joins the term [E2]; `dispatch` then calls `cmdSearch`, which prints `No sessions found matching "--help"` [E3].

**Reproduction**: `parseCliArgs(["search", "--help"])` returns `{ kind: "search", term: "--help", opts: {} }`.

**Expected**: it returns `{ kind: "help" }`.

## The edit

### Commit 1: Print the help text for `--help` and `-h` after a command

`parseCliArgs` returns the help command when any argument after `list`, `search`, `show` or `resume` is `--help` or `-h`, before that command's own parser sees the arguments. The branches for `help`, `version` and an unknown command stay as they are. The help command prints `helpText()` and returns, so the exit code is 0 [E3].

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/cli` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) `parseCliArgs` returns `{ kind: "help" }` for each of `list`, `search`, `show` and `resume` followed by `--help`, and by `-h`; and for `search foo --help`.
- [ ] (commit 1) `search foo --cwd` and `list --cwd` parse as before.

### Manual

- [ ] (commit 1) `bun src/index.ts search --help` prints the usage and `echo $?` prints `0`.
- [ ] (commit 1) Negative: remove the rule; the first check fails. Restore it.

---

## Evidence

### Code

**E1.** `src/cli/args.ts` `parseCliArgs` returns the help command only when the command itself is `help`, `--help` or `-h`.

**E2.** `src/cli/args.ts` `parseSearchArgs` pushes every argument that is not a known option onto the term; `parseListArgs` ignores unknown arguments that start `--`; `parseResumeArgs` takes `args[0]` as the session id; `parseShowArgs` takes the first argument not starting `--`, so `show --help` throws the usage error.

**E3.** `src/cli/main.ts` `dispatch` calls `cmdSearch` for a search command and prints `helpText()` for the help command without exiting; `src/commands/search.ts` prints `No sessions found matching "<term>"` when nothing matches.
