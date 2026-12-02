---
# claude-sessions-ficq
title: Skip tool output already returned with show --seen
status: draft
type: feature
priority: normal
created_at: 2026-12-01T21:38:02Z
updated_at: 2026-12-02T00:16:58Z
parent: claude-sessions-nrli
blocked_by:
    - claude-sessions-uegy
    - claude-sessions-kmjd
    - claude-sessions-e6uv
    - claude-sessions-qgv7
    - claude-sessions-11l6
---

## Review

**Decision: `show --seen <file>` replaces tool output already printed to anyone using that file with `[seen: <id>#<record>]`, across calls and sessions.**

- Deduplication of repeated reads: an agent that reads the same file or command output in several calls, or in a resumed or forked session, gets the text once and a pointer afterwards.
- Two tool results count as the same only when their text is exactly the same, and only what was printed in full is remembered.
- Works for every source: Claude, OpenCode, Codex, omp.

| Situation | What you'll see |
|---|---|
| First `show <id> --seen s.txt` | The usual output, written straight to stdout (no pager); the file `s.txt` is created or appended to. |
| A later `show` with the same file, over that session or another, whose tool result text was printed in full by an earlier call | `[seen: 7f3a91c0-...#4182913]` in place of that result, naming where it was first printed. Results asked for by `<id>#<record>` or `--records` are always printed in full. |
| A result under 200 bytes, a repeat within the same output, or anything other than tool output (prompts, replies, tool calls) | Printed as usual. |
| `--seen` with `--short`, or a file that cannot be written | `Error: --seen cannot be combined with --short.` or `Error: cannot write seen file <path>.`, exit 1, nothing printed. |

**Breaks or can't be undone:** nothing; deleting the file starts over.

**Not in this bean:** matching a written file's content against a later read of it; `search` previews; clearing or listing the file (delete it).

**My choices, unconfirmed:** 200 UTF-8 bytes of the printed (trimmed) text as the floor; repeats within one output printed again rather than pointed at; `--seen` bypasses the pager; the file is plain lines `<hash> <id>#<record>`, appended without a lock; the file's directory must already exist.

**Background**: `cmdShow` keeps no record of what it printed: it renders one string and hands it to `outputViaPager`, which returns nothing and, on a TTY, counts a pager quit after one screen as success [E1]. Every source builds `tool_result` entries holding the result text [E2], and the renderer prints each entry's trimmed text. Entries gain a `record` address in claude-sessions-uegy. After the budgets and digest beans (claude-sessions-e6uv, claude-sessions-kmjd), a view prints a result's text in full, cut, or not at all, but returns only the text.

## The edit

### Commit 1: A store of seen content

A store opened on a file: `lookup(text)` gives the address remembered for the hash of `text` or nothing, and `remember(entries)` appends one line per `{text, id, record}`. It reads the file once and accepts only newline-terminated lines that parse; `remember` writes its batch in one write, first adding a newline if the file does not end in one, and never rewrites the file.

### Commit 2: Show views report the entries they printed in full

Behaviour-preserving. `renderTranscript` and the digest renderer return `{ text, full }`, `full` being the entries whose trimmed text appears whole in `text`: every printed entry in the plain view; under `--max-bytes`, only those before the cut, not an oversize first entry it cut; in the digest, only bash results printed with no omission notice. `cmdShow` pages `.text`, so output is unchanged.

### Commit 3: `show --seen`

`parseShowArgs` reads `--seen <file>` as an option with a value, so it is never taken for the session id. `cmdShow` checks the file can be opened for append before rendering, and prints the table's error and exits 1 itself, as it does for an unknown session. Before rendering, each tool result whose trimmed text is at least 200 UTF-8 bytes and is found by `lookup` gets the marker as its text, unless the entry was selected by `<id>#<record>` or `--records`. The output goes to stdout without the pager; once the write has completed, the qualifying entries in `full` are remembered, and on a write error none are. In the digest, only the bash output block carries a result's text; read markers, edits and prompts are never replaced.

## Why it holds

**Property:** every `[seen: X]` names an entry whose text an earlier `show --seen` call with this file wrote in full to stdout.

1. **Remember after a full write**: the file gets a line only for an entry in the view's `full` list, after the write to stdout completed; a cut entry, a failed write or an aborted call leaves no line.
2. **Earliest address**: a marker names the first line for that hash, which is the first full write, and lines from parallel callers are only ever appended later.
3. **Whole lines**: a line counts only once its newline is written, so a torn append names nothing.

Worked case: call 1 prints entries A, B under `--max-bytes`, B cut: only A is recorded. Call 2 prints B in full and records it; call 3 shows B as a marker.

Not covered: a caller that keeps only part of what was written (a truncating tool, `| head`), for which a later marker names text the caller never saw; a source rewritten, deleted or re-identified after the print, so the address no longer returns the text; a file edited by hand.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/seen src/commands src/cli src/output` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) Store: a remembered text is found by a new store opened on the same file; unparsable and unterminated last lines are skipped; an append after an unterminated line starts a new line; the file is only appended to.
- [ ] (commit 2) Over generated entries with `--max-bytes` and the digest: `full` equals the entries whose trimmed text appears whole in `text`; `text` equals the old output.
- [ ] (commit 3) Property over seeded sequences of `show` calls on generated sessions with repeated tool results, `--max-bytes` cuts and `--digest`: against an oracle tracking the set of fully written texts, a call prints a marker for exactly the qualifying results in that set from earlier calls, and each marker's address prints a result of that text.
- [ ] (commit 3) `show <id>#<record> --seen` prints the full result even when it is in the file; `--seen s.txt <id>` takes `<id>` as the session.
- [ ] (commit 3) `--seen` with `--short` and an unwritable file raise the table's errors and print nothing.

### Manual

- Run `show` on a real session twice with one file: the second output is far shorter; a marker's address, passed to `show`, prints the original text.
- Negative: record before writing locally; the cut-output property fails. Restore it.

## Other steps

- (commit 3) Put the property and rules in a comment on the store's `remember`.

## Do not

- Do not record an entry a view cut or truncated: a later marker would stand in for text the caller never received in full.
- Do not match on a hash prefix shorter than 16 hex digits.

---

## Evidence

### Code

**E1.** `src/commands/show.ts` `cmdShow` renders one string and passes it to `outputViaPager`; `src/output/pager.ts` `outputViaPager` returns `void`, writes to stdout unchecked off a TTY, and on a TTY counts the pager's exit 0 as success.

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
