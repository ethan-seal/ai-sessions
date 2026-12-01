---
# claude-sessions-ficq
title: Skip tool output already returned with show --seen
status: draft
type: feature
priority: normal
created_at: 2026-12-01T21:38:02Z
updated_at: 2026-12-01T21:56:29Z
parent: claude-sessions-nrli
blocked_by:
    - claude-sessions-uegy
    - claude-sessions-kmjd
    - claude-sessions-e6uv
    - claude-sessions-qgv7
---

## Review

**Decision: `show --seen <statefile>` replaces tool output this caller already received with `[seen: <id>#<record>]`, across calls and sessions.**

- Deduplication of repeated reads: an agent that reads the same file or command output in several turns, or in a resumed or forked session, gets the text once and a pointer afterwards.
- Identity is a hash of the tool-result text. Only results of 200 bytes or more are replaced, and only what was printed in full is remembered.
- Works for every source, since every source's transcript has tool results: Claude, OpenCode, Codex, omp.

| Situation | What you'll see |
|---|---|
| First `show <id> --seen s.txt` | The usual output; the file `s.txt` is created or appended to. |
| Another `show` with the same file, over a session or another one, whose tool result text is one already printed | `[seen: 7f3a91c0-...#4182913]` in place of that result, naming where it was printed (the earliest). A repeat within one output points to the first. |
| A result under 200 bytes, or any other entry | Printed as usual, never remembered. |
| `--seen` with `--short`, or a file that cannot be written | `Error: --seen cannot be combined with --short.` or `Error: cannot write seen file <path>.`, exit 1, nothing printed. |

**Breaks or can't be undone:** nothing; a caller that deletes the file starts over.

**Not in this bean:** matching a written file's content against a later read of it; `search` previews; clearing or listing the file (delete it).

**My choices, unconfirmed:** 200 bytes as the floor; the file is plain lines `<hash> <id>#<record>`, one per remembered result, appended without a lock; text identity is exact (no whitespace folding); the file's directory must already exist.

**Background**: `show` prints a transcript afresh each time and keeps no memory of earlier calls [E1]. Every source's entries have `tool_result` entries holding the result text [E2]. After the budgets and digest beans (Cap show and search output with `--max-bytes` and `--snippet`; Show a rule-based digest of a session with `show --digest`), a view prints a result's text in full, cut, or not at all.

## The edit

### Commit 1: A store of seen content

A store opened on a file: `lookup(text)` gives the address remembered for its hash or nothing, and `remember(entries)` appends one line per `{text, id, record}`. It reads the file once, skips lines it cannot parse, and never rewrites it.

### Commit 2: `show --seen`

`parseShowArgs` reads `--seen <file>`; `show` replaces each qualifying entry's text, before the view prints it, with the marker, remembering the first of each distinct text within the output. After the view is written, the printed qualifying entries are remembered. In the digest, only the bash output block carries a result's text; read markers, edits and prompts are never replaced.

## Why it holds

**Property:** every `[seen: X]` names an entry whose text was printed in full to this file's callers, and still returns that text from `show` at that address.

1. **Remember after printing**: the file gets a line only for an entry the view printed in full, after the output is written; a cut, truncated, or failed output leaves no line.
2. **Earliest address**: a marker names the first line for that hash, which is the first full print.

Worked case: call 1 prints entries A, B under `--max-bytes`, B cut: only A is recorded. Call 2 prints B in full and records it; call 3 shows B as a marker.

Not covered: a file edited by hand; two parallel calls that both print before either appends (both print, both record; harmless).

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/seen src/commands src/cli` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) Store: a remembered text is found by a new store opened on the same file; unparsable lines are skipped; the file is only appended to.
- [ ] (commit 2) Property over seeded sequences of `show` calls on generated sessions with repeated tool results, `--max-bytes` cuts and `--digest`: against an oracle that tracks the set of fully printed texts, a call prints a marker for exactly the qualifying results in the set, and each marker's address, shown with `--records`, prints a result of that text.
- [ ] (commit 2) `--seen` with `--short` and an unwritable file raise the table's errors and print nothing.

### Manual

- Run `show` on a real session twice with one file: the second output is far shorter; a marker's address, passed to `show`, prints the original text.
- Negative: record before printing locally; the cut-output property fails. Restore it.

## Other steps

- Put the property and rules in a comment on the store's `remember`.

## Do not

- Do not record an entry a view cut or truncated: rule 1.
- Do not match on a hash prefix shorter than 16 hex digits.

---

## Evidence

### Code

**E1.** `src/commands/show.ts` `cmdShow` loads the transcript and prints it with no state kept between runs.

### Lists

**E2.** Each of the four source modules builds `tool_result` entries.
```sh
rg -l 'tool_result"' src/sources/claude/index.ts src/sources/codex/index.ts src/sources/omp/index.ts src/sources/opencode/index.ts | sort
```
```expect
src/sources/claude/index.ts
src/sources/codex/index.ts
src/sources/omp/index.ts
src/sources/opencode/index.ts
```
