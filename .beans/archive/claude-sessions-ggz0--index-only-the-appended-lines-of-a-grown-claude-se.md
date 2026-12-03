---
# claude-sessions-ggz0
title: Read only the new lines of a session file that has grown
status: completed
type: feature
priority: normal
created_at: 2026-12-01T21:33:45Z
updated_at: 2026-12-03T18:44:21Z
parent: claude-sessions-pbwe
blocked_by:
    - claude-sessions-6e2d
---

## Review

**Decision: when a Claude Code, Codex or omp session file has only grown, search indexes just the part added since the last search.**
- This applies to Claude Code, Codex and omp alike.
- Search after a live session grew costs about the growth, not the whole file: one appended line to a 31 MB Claude Code session re-indexes in 0.41 s today [E4].

| Situation | What you'll see |
|---|---|
| A session file grew since the last search | Same results; only the added part is read for the index |
| A file shrank, kept its size with a new modification time, has no message search can match, or its last searchable message was edited or shifted | Indexed whole again, as today |
| A cache file left by an earlier version | Brought up to date the same way; not rebuilt |

**Breaks or can't be undone:** nothing; an earlier version still uses the index as it does now.

**Not in this bean:** summaries of grown files, which re-parse in about 65 ms for the same file [E5], not planned; OpenCode search, whose sessions are rows of OpenCode's database stamped by `time_updated`, not files that grow (claude-sessions-20z7).

**My choices, unconfirmed:** a file counts as grown when it is larger than the index last saw and its last searchable message still reads the same at the same place. A change earlier in the file that also leaves it larger is not noticed (an edit followed by an append with no search between, or an omp title change that happens to shift an equal message onto that place), so search may miss matches in that file until you delete the cache file or a later release rebuilds the index.

**Background**: `refreshIndex` in `src/shared/cache/message-index.ts`, which Claude Code, Codex and omp each open through `openMessageIndex` with a `textOf` that reads one line [E6], treats a file whose size or mtime differs from its row as stale; `indexFile` reads all of it and replaces its rows [E1]. This bean assumes those tools add to a session file by appending lines, which the summary store's stamp rule allows [E2] and the generated histories model alongside same-size rewrites [E3, E8]; omp's rewrite of its leading title record touches no row [E7]. So each search re-indexes every session that has grown. A row's rowid is the file's id times `ROWS_PER_FILE` plus its place among the file's rows, and it stores the line's byte offset and text; only lines with text are rows [E1]. `readFileBytes` reads whole files for five other callers. `KeyedIndex`, which OpenCode's `session-index.ts` also uses [E9], cannot read a key's last row.

## The edit

### Commit 1: Pin how a rewritten file is indexed

Tests only, green on today's code: the commit 1 item under Verify.

### Commit 2: Let the index write a key's rows from a given place

Behaviour-preserving. `storedText(text)` (NUL to U+FFFD) is extracted from `storeRows`, which calls it. `storeRows`' transaction body becomes `writeRows(db, id, rows, firstPlace)`, which deletes the key's rows from `firstPlace` on and inserts `rows` from there; the cap check becomes `firstPlace + rows.length > ROWS_PER_FILE`. `KeyedIndex.store` passes place 0, so OpenCode sees no change. `messageRows` takes a start offset that it adds to each locator. A new `readFileFrom(path, start)` reads the bytes from an offset, leaving `readFileBytes` as it is. `indexFile` passes offset 0.

### Commit 3: Index only the appended part

`KeyedIndex` gains `tail(key)`, which in one read gives the key's stamp, version and last row (place, locator, text), or null when it has no row; and `extend(key, tail, stamp, rows)`, which in one immediate transaction calls `writeRows` from the tail's place and stores `stamp` only while the key's stamp, version and last row are still the tail's, else writes nothing (rule Rows it read). OpenCode never calls them. `refreshIndex` gives each stale file to `extendFile`, then to `indexFile` when it declines. `extendFile` declines when `tail` is null or of another version, or the file cannot be read; it reads once with `readFileFrom` from the tail's locator and declines unless locator plus bytes read exceeds the size in the tail's stamp and `storedText(textOf(first line))` equals the tail's text. Otherwise it calls `extend` with the rows from that line on; rows that cannot be built drop the file, as in `indexFile`. The schema, `candidates` and the notice stay.

## Why it holds

**Property:** after `refresh`, a file's rows are those of a fresh index of its bytes, provided every change before its last row's offset leaves the file no larger than the size stored with that row or changes the text of the line at that offset.

- **Line-local:** `textOf` takes one line, so appended bytes never change a row before them.
- **Same prefix:** growth past the size in the stamp `tail` read with the last row, seen in the same read as that row's line, and that row's text unchanged mean, under the proviso, that the bytes before its offset are those its rows were built from. The last row is re-read and replaced, so the rows from it on come from the bytes as they are.
- **Rows it read:** a writer whose rows include the last row read every byte before it, so keeping rows below it is right only while the last row and the key's stamp and version are still the ones `tail` read; `extend` checks both in its transaction.
- **Not covered:** what the proviso leaves out, such as an in-place rewrite then an append with no refresh between, or an omp title rewrite whose length change equals the distance from an earlier line with the last row's text. Accepted: omp's title is the one known rewrite before the end and needs that byte coincidence; the cost is missed matches in one file until the cache is deleted.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/sources/claude/message-index.test.ts src/shared/cache/message-index.test.ts` | exit 0 |
| `bun test src/sources/omp/search.test.ts src/sources/codex/search.test.ts src/sources/opencode` | exit 0 |
| `bun run check` | exit 0 |

Unchanged: the seeded histories of Claude Code [E3], omp and Codex [E8] pass without edits after each commit.

- [ ] (commit 1) A file that shrank; one that kept its size under a new mtime; one that grew with a different last searchable message; one that ended without a newline and was then completed; one whose first line is rewritten longer and then grown → after a refresh, rows (rowid included) equal a fresh index of the bytes.
- [ ] (commit 3) append reads only the tail: index 50 lines, append 2 → `textOf` is called on the last row's line and the 2 new lines, not the other 49, and rows equal a fresh index; the same when the last row's line holds a NUL; a file indexed with no rows is indexed whole.
- [ ] (commit 3) `tail`, then a second handle appends and refreshes, then `extend` → the first writes nothing; `tail`, then the file is rewritten no larger than the size `tail` read though larger than the size `refresh` started from, then `extendFile` → declined; rows equal a fresh index in both.
- [ ] (commit 3) `textOf` throws on an appended line → the file is unindexed, as `indexFile` leaves it; a file deleted after the stat leaves the other files refreshed.
- [ ] (commit 3) in `src/sources/omp/search.test.ts`, an omp file whose title record is rewritten at the same size and then appended → only the appended lines and the last row's line are read; rewritten at a new size and then appended → indexed whole; rows equal a fresh index in both.

### Manual

- Copy a large session file to `/tmp`, index it, append one user line, refresh, with a script like the one in E4 → at most a fifth of the 0.41 s measured there.
- Negative: make the same-prefix check always true locally → the first-line-longer case of commit 1 fails; restore it.

### Code review

- Each rule of Why it holds holds in the finished code.

## Other steps

- (commit 3) Add the property, its proviso, the three rules and Not covered to the header of `src/shared/cache/message-index.ts`, after its own. Reword its rule 3 so that a kept row's stamp is the stat taken before the read of the bytes from the last row on, with Same prefix covering the bytes before. In README's Search Implementation, update the Claude Code paragraph where it says later searches bring the index up to date for files that grew, and add to the omp and Codex paragraphs, which say only that they use the same kind of index, that a grown file is read from its last indexed message.

## Do not

- Do not take the extension's stamp from a stat after its bytes were read: appended bytes written in between would never be indexed (the stamp rule of `src/shared/cache/summary-store.ts`).
- Do not make `textOf` depend on an earlier line: the kept rows would go wrong with no error.

---

## Evidence

### Code

**E1.** `src/shared/cache/message-index.ts` `refreshIndex` skips a path it cannot stat and gives every file whose row is missing or differs in size, mtime or version to `indexFile`. Unreadable, `indexFile` leaves the old rows and stamp; when `textOf` throws, `messageRows` gives null and the file is dropped; otherwise `keyed.store` calls `storeRows`, which drops a file past `ROWS_PER_FILE` rows and else, in one immediate transaction, stores the stamp, deletes the file's rows by rowid range and inserts a row per line whose `textOf` is not null, with its byte offset and its text with NUL as U+FFFD. The rowid is the id times `ROWS_PER_FILE` plus the row's place.

**E2.** `src/shared/cache/summary-store.ts` header, rule 2, holds only provided a source's files change their size or nanosecond mtime whenever they are appended to or rewritten.

**E3.** `src/sources/claude/message-index.test.ts` checks after every step of `claudeHistory(seed)`, appends and same-size rewrites included, that the dumped rows, compared by path, offset and text, equal rows worked out from the file's bytes.

**E6.** `src/sources/claude/index.ts`, `src/sources/codex/index.ts` and `src/sources/omp/index.ts` each call `openMessageIndex` from `src/shared/cache/message-index.ts`, with `searchedText`, `codexSearchedText` and `ompSearchedText`; each parses the one line it is given with `parseJsonLine` and reads nothing else.

**E7.** claude-sessions-f7tz (archived) records that omp rewrites a file's leading title record; `src/sources/omp/search.test.ts` pins `ompSearchedText` of a `title` record as null.

**E8.** `src/sources/omp/search.test.ts` and `src/sources/codex/search.test.ts` check after every step of `ompHistory(seed)` and `codexHistory(seed)`, appends and same-size rewrites included, that a search through the index returns what a scan returns.

**E9.** `src/sources/opencode/session-index.ts` calls `openKeyedIndex` and its `stamps`, `store` and `drop`, keyed by session id.

### Outside

**E4.** Measured 2026-12-01 on a 31 MB session file of this machine's 3.7 GB, 6,919-file history, with a bun script that copies it, runs `openMessageIndex` and `refresh`, appends one user line and refreshes again: first index 256 ms, refresh after the append 412 ms.

**E5.** Same date and file, `parseClaudeSession` in a bun script, run twice: 64 and 68 ms for the 31 MB file, 525 and 473 ms for the largest, 254 MB.
