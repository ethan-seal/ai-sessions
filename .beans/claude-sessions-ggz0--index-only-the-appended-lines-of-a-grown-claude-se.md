---
# claude-sessions-ggz0
title: Index only the appended lines of a grown Claude session file
status: draft
type: feature
priority: normal
created_at: 2026-12-01T21:33:45Z
updated_at: 2026-12-02T00:47:12Z
parent: claude-sessions-pbwe
blocked_by:
    - claude-sessions-6e2d
---

## Review

**Decision: when a Claude session file has only grown, search indexes just the part added since the last search.**
- When Claude Code has only added to a session, search keeps what it already stored for that session and reads from its last stored message onward.
- Search after a live session grew costs about the growth, not the whole file: one appended line to a 31 MB session re-indexes in 0.41 s today [E4].
- Results, output and the cache file's format do not change.

| Situation | What you'll see |
|---|---|
| A session file grew since the last search | Same results; only the added part is read for the index |
| A file shrank, kept its size with a new modification time, has no stored message, or the last message search stored from it has changed or moved | Indexed whole again, as today |
| A cache file left by an earlier version | Brought up to date the same way; not rebuilt |

**Breaks or can't be undone:** nothing; an earlier version still uses the index as it does now.

**Not in this bean:** summaries of grown files, which re-parse in about 65 ms for the same file [E5], not planned; omp and Codex search, which take this through the shared index (claude-sessions-3zbg, claude-sessions-50oq).

**My choices, unconfirmed:** a file counts as appended when it is larger than the index last saw and its last stored message is unchanged where it was; a rewrite before that message that leaves the file larger is not noticed, including one racing an append (the stored size is a stat taken before the read), so search may match old text from that file until you delete the cache file or a later release rebuilds the index.

**Background**: `refreshIndex` treats a file whose size or mtime differs from its row as stale, and `indexFile` reads all of it, deletes its rows and inserts them again [E1]. This repo's summary store already assumes Claude Code only appends to a session file [E2], so each search re-indexes every session that has grown. A row's rowid is the file's id times `ROWS_PER_FILE` plus its place among the file's rows, and it stores the line's byte offset and text; only lines with text are rows, and a file can be indexed with none [E1]. `readFileBytes` reads whole files for five other callers, and the `Index` interface has no query for a file's last row.

## The edit

### Commit 1: Pin how a rewritten file is indexed

Tests only, green on today's code: the commit 1 item under Verify.

### Commit 2: Let indexFile write rows from a given place

Behaviour-preserving. `rowText(line, textOf)` (`textOf`, then NUL to U+FFFD) is extracted from `messageRows`, which calls it. `indexFile`'s transaction body becomes `writeRows(index, path, stamp, version, rows, firstPlace)`, which also holds the cap check as `firstPlace + rows.length > ROWS_PER_FILE`; `removeRows` deletes from that place on. `messageRows` takes a start offset. A new `readFileFrom(path, start)` reads the bytes from an offset, leaving `readFileBytes` as it is. `indexFile` passes place 0 and offset 0.

### Commit 3: Index only the appended part

`refreshIndex` gives a stale file whose row is of the current version to `extendFile`, then to `indexFile` when it declines. `extendFile` reads the file's last row (place, offset, text), declining when the file has none; then one `readFileFrom` from that offset, declining unless offset plus bytes read exceeds the stored size and the first line read gives that row's text through `rowText`. Otherwise it replaces the last row and what follows through `writeRows` and stores the new stamp. A file that cannot be read or opened declines, so `indexFile` handles it as today. Reading and committing are separate exported steps; a throw leaves the file unindexed, as in `indexFile`.

The commit runs in one immediate transaction and writes only if the file's row (id, size, mtime, version) and the last row are as read (rule Rows it read); otherwise it leaves everything. `candidates`, the schema and the notice stay.

## Why it holds

**Property:** after `refresh`, a file's rows are those of a fresh index of the same bytes.

- **Line-local:** `textOf` takes one line, so appended bytes never change a row before them.
- **Same prefix:** growth past the stored size, read in the same read as the last row's line, and an unchanged last row mean the bytes before that row's offset are those it was built from; the last row is itself re-read, so a line that was unfinished when indexed is replaced. A rewrite after the stat that leaves the file no larger than the stored size is declined.
- **Rows it read:** a writer whose rows include the last row read every byte before it, so keeping rows below it is right only while the last row and the file's row are unchanged; the commit checks both.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/sources/claude/message-index.test.ts` | exit 0 |
| `bun run check` | exit 0 |

Unchanged: the seeded histories [E3] pass without edits after each commit.

- [ ] (commit 1) A file that shrank; one that kept its size under a new mtime; one that grew with a different last searchable message; one that ended without a newline and was then completed; one rewritten at the start and then grown → after a refresh, rows (rowid included) equal a fresh index of the bytes.
- [ ] (commit 3) append reads only the tail: index 50 lines, append 2 → `textOf` is called on the last row's line and the 2 new lines, not the other 49, and rows equal a fresh index; a file indexed with no rows is indexed whole.
- [ ] (commit 3) read, then a second handle appends and refreshes, then commit → the first writes nothing; read, then the file is rewritten smaller, then commit → declined; rows equal a fresh index in both.
- [ ] (commit 3) `textOf` throws on an appended line → the file is unindexed, as `indexFile` leaves it; a file deleted after the stat leaves the other files refreshed.

### Manual

- Copy a large session file to `/tmp`, index it, append one user line, refresh, with a script like the one in E4 → at most a fifth of the 0.41 s measured there.
- Negative: make the same-prefix check always true locally → the rewrite case of commit 1 fails; restore it.

### Code review

- Each rule of Why it holds holds in the finished code.

## Other steps

- (commit 3) Add the property and the three rules to `message-index.ts`'s header, after its own, and update README's index paragraph where it says later searches bring the index up to date.

## Do not

- Do not take the extension's stamp from a stat after its bytes were read: appended bytes written in between would never be indexed (the stamp rule of `summary-store.ts`).
- Do not make `textOf` depend on an earlier line: the kept rows would go wrong with no error.

---

## Evidence

### Code

**E1.** `message-index.ts` `refreshIndex` indexes every file whose row is missing or differs in size, mtime or version through `indexFile`, which reads the whole file, deletes its rows by rowid range and inserts a row per line whose `textOf` is not null, holding its byte offset and text, and stores the stamp even when there are none; the rowid is the id times `ROWS_PER_FILE` plus the row's place.

**E2.** `summary-store.ts` header, rule 2, assumes Claude Code only appends and a rewrite updates mtime.

**E3.** `message-index.test.ts` checks after every step of `claudeHistory(seed)`, appends and same-size rewrites included, that the dumped rows, compared by path, offset and text, equal rows worked out from the file's bytes.

### Outside

**E4.** Measured 2026-12-01 on a 31 MB session file of this machine's 3.7 GB, 6,919-file history, with a bun script that copies it, runs `openMessageIndex` and `refresh`, appends one user line and refreshes again: first index 256 ms, refresh after the append 412 ms.

**E5.** Same date and file, `parseClaudeSession` in a bun script, run twice: 64 and 68 ms for the 31 MB file, 525 and 473 ms for the largest, 254 MB.
