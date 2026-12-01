---
# claude-sessions-uegy
title: Address each transcript record and show a slice of one with --records
status: draft
type: feature
priority: normal
created_at: 2026-12-01T21:32:45Z
updated_at: 2026-12-01T21:56:29Z
parent: claude-sessions-nrli
blocked_by:
    - claude-sessions-qgv7
---

## Review

**Decision: every message in a session gets an address; `show` prints it and `show <id> --records <a>-<b>` prints only those messages.**

- Permalinks into a session: an agent that has an address can fetch exactly that slice later instead of re-reading the session.
- The address is a number marking where the message sits in the session; it never changes when the session grows. OpenCode messages are numbered 1, 2, 3… in the order they were sent. Use the number only to come back to that message, and do not count on consecutive numbers.
- Nothing else about `show` changes.

| Situation | What you'll see |
|---|---|
| `ai-sessions show <id>` | Each entry's header ends with its address: `── User [2026-11-30 10:12] #4182913 ──`. An assistant reply and the tool calls it made in one record share one address. |
| `show <id> --records 4182913-4290011` | The session header, then only entries whose address lies in the range, both ends included. |
| `show <id>#4182913` | The same as `--records 4182913-4182913`. |
| A range with no printed entry, or `--records` that is not `<a>-<b>` with a at most b | `No records of <id> in 4-9` or `Error: --records must be <first>-<last>, first at most last.`, exit 1. |

**Breaks or can't be undone:** nothing; headers gain a suffix that scripts matching the old header exactly would miss.

**Not in this bean:** addresses on search hits (Print a record address on each search hit); turn windows (Show only the turns around a term with show --around); addresses inside subagent transcripts (the beyond-archive subagent search bean).

**My choices, unconfirmed:** a place in the file rather than a line count, so search can print an address without rereading the session; `#` as the suffix; inclusive ranges; exit 1 for an empty range.

**Background**: Transcript entries carry no position: `TranscriptEntry` has a `rawSourceRef` that no source sets [E1]. Claude, Codex and omp load transcripts through `readJsonlObjects`, which drops where each line began [E2, E3]; the Claude index computes line offsets on its own in `messageRows` [E2]. A caller cannot ask for part of a session.

## The edit

### Commit 1: A line reader that gives each line's byte offset

Next to `bufferLines`, a reader yielding each line with the byte offset where it starts (a line ends at `\n`; blank lines and a byte-order mark count as `messageRows` counts them), decoding lazily. `readLinesAt` keeps its signature; a sibling yields the offset it was given with each line. `messageRows` moves onto the new reader with its rows unchanged. A function built on it gives each parseable JSONL record with its offset.

### Commit 2: Entries carry the address of their record

Every `TranscriptEntry` gets a `record` string in place of the unused `rawSourceRef`: the offset in decimal for Claude, Codex and omp (the Claude and omp loaders and a Codex loader separate from its summary read use the record reader; `CodexTranscriptEntry` carries it), and for OpenCode the 1-based position among the session's message rows ordered by `time_created` then `id`, rows without a shown entry included. Entries from `event_msg` records carry their record's too. `show` output is unchanged; search and summary reads are untouched.

### Commit 3: Print addresses and slice with `--records`

`renderTranscript` prints the address: in the full header inside the label before padding, in the `--short` view after the role. `parseShowArgs` reads `--records <a>-<b>` as an option with a value (not taken for the session id), splits `<id>#<record>` before the id lookup, and passes both to `cmdShow`; the usage string and `help.ts` document them. Entries are kept by numeric range; the empty-range error counts only entries that would print.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/shared src/sources src/commands src/cli src/output` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) The offset reader over text with multi-byte characters across a 64 KiB chunk boundary, blank lines and a CRLF line: each offset equals `Buffer.indexOf` of the line; `messageRows` gives the rows it gave before.
- [ ] (commit 2) Claude, omp and Codex loaders over a temp file with blank lines, multi-byte text and a record of several blocks: each entry's `record` equals the offset of its line, entries of one record share it, and appending a record leaves earlier addresses unchanged.
- [ ] (commit 3) `renderTranscript` shows `#<record>` in the full and short views.
- [ ] (commit 3) `--records a-b` keeps exactly the entries with a at most address at most b; `<id>#a` gives the single record; `show --records 4-9 <id>` resolves `<id>`; the error rows print their messages and exit 1.

### Manual

- OpenCode has no temp-database seam (the path is fixed): `show` a real OpenCode session, check addresses rise in order and `--records 2-3` prints the entries of those messages.
- Negative: make the range test exclusive locally; the boundary test fails. Restore it.

### Code review

- No source parses `record` as anything but an opaque string outside the range filter.

## Do not

- Do not take offsets from indices into decoded text: multi-byte characters shift every later address, and ASCII-only fixtures hide it.

---

## Evidence

### Code

**E1.** `src/domain/transcript.ts` declares `rawSourceRef` on `TranscriptEntry` and nothing sets or reads it: `grep -c rawSourceRef src/domain/transcript.ts` → prints `1`, after prints `0`

**E2.** `src/shared/jsonl.ts` `readJsonlObjects` decodes the whole buffer and splits the string on `\n`, so no byte position survives; the Claude, Codex and omp transcript loaders call it. The Codex loader and its summary share `readCodexRecords`, and Codex entries pass through `CodexTranscriptEntry`, which has no slot for a position. `src/sources/claude/message-index.ts` `messageRows` already finds each line's byte offset with `bytes.indexOf(0x0a, offset)`.

### Lists

**E3.** `readJsonlObjects` is used by exactly these source files besides its own and its test.
```sh
rg -l readJsonlObjects src/sources | sort
```
```expect
src/sources/claude/index.ts
src/sources/codex/index.ts
src/sources/omp/index.ts
```
