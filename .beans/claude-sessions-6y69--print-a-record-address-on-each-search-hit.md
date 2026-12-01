---
# claude-sessions-6y69
title: Print a record address on each search hit
status: draft
type: feature
priority: normal
created_at: 2026-12-01T21:33:24Z
updated_at: 2026-12-01T21:56:29Z
parent: claude-sessions-nrli
blocked_by:
    - claude-sessions-uegy
    - claude-sessions-qgv7
---

## Review

**Decision: each search hit prints `<id>#<record>`, the address of the record that matched.**

- Completes the addressing of the previous bean: an agent runs `show <id>#<record>` (or `--records`) on a hit instead of reading the session.
- The address is the same on every search, whether or not the session changed since the last one, and matches the header `show` prints for that record.
- Works for Claude, Codex, omp and OpenCode sessions. For OpenCode the number after `#` counts the session's messages; for the others it is where the record starts in the transcript file.

| Situation | What you'll see |
|---|---|
| A search finds a session | `  2026-11-30 10:12  <id>#4182913  [claude] ~/proj`, then the preview line as today |
| No session matches | `No sessions found matching "<term>"`, as today |

**Breaks or can't be undone:** nothing; the id token on the hit line gains a suffix, and `show` accepts the whole token (Address each transcript record and show a slice of one with `--records`).

**Not in this bean:** JSON output of the address (the parity JSON bean carries it); more than one hit per session (compact format, ranking); subagent transcripts; making `show` print the records search can match but it omits.

**My choices, unconfirmed:** the address goes on the id token rather than on the preview line; a hit on a record that `show` leaves out (Claude slash-command text or a record without a timestamp, a Codex `event_msg` that `show` replaces with response entries) prints an address that `show` answers with `No records of <id> in …`.

**Background**: A `SearchResult` carries the session, role and preview but no position [E1]. Claude's index returns candidate lines by byte offset, but the lines reach the pick as bare strings on both the index and scan paths, so a hit has no offset; the other sources build their result at one place each [E2, E3].

## The edit

### Commit 1: Search results carry their record's address

`SearchResult` gains a required `record`, in the format of the transcript address (the previous bean), built on its offset reader. Claude takes it from the picked line on both the index and scan paths; Codex and omp from the matching record's line (omp's search reads its records through that reader); OpenCode from the matched message's position among its session's message rows, numbered as the previous bean numbers them, which needs the query to select the message. `renderSearchResults` prints it after the id.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/sources src/output` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) Claude: for seeded terms, a hit answered from the index and the same hit from a scan (no index) have equal `record`, and it equals the `record` of the transcript entry holding the matched text.
- [ ] (commit 1) Codex and omp: the hit's `record` equals that of the matching transcript entry; the renderer prints `<id>#<record>`.

### Manual

- OpenCode (no database seam): search a real term, then `show <id>#<record>` prints the matching message.

---

## Evidence

### Code

**E1.** `src/domain/search.ts` `SearchResult` has `session`, `matchRole`, `preview` and `matchedText`, and no position.

**E2.** `src/sources/claude/index.ts` `firstMatch` takes a `Seq<string>` of lines, so `hitFromIndex` (`readLinesAt` over the index's candidate offsets, a superset of the matches) and `scanForHit` (`bufferLines`) both give it lines without offsets. omp's search parses the whole buffer with `parseJsonlBytes` and picks the first matching entry; Codex's `findCodexMatch` reads `bufferLines`; OpenCode's query groups by session without selecting a message.

### Lists

**E3.** Each source builds a result with `preview: matchedText` at one place.
```sh
rg -c "preview: matchedText" src/sources | sort
```
```expect
src/sources/claude/index.ts:1
src/sources/codex/index.ts:1
src/sources/omp/index.ts:1
src/sources/opencode/index.ts:1
```
