---
# claude-sessions-vdwg
title: Search Claude sessions through a trigram index in the cache
status: completed
type: task
priority: normal
created_at: 2026-11-22T16:05:10Z
updated_at: 2026-12-01T20:17:01Z
blocked_by:
    - claude-sessions-xm7f
---

## Review

**Decision: Store the text of every Claude Code message in the cache file, so `search` looks messages up there instead of reading every session file.**
- search first finds, in the cache file, the messages that could contain your term, then checks only those the way it does today, so results do not change
- `search` over Claude Code sessions drops from about 1.7 s to under 0.5 s from the second search on
- the cache file grows by about 280 MB; `list` is unaffected

| Situation | What you'll see |
|---|---|
| First `search` after upgrading, or after deleting the cache directory | `Indexing session history…` on stderr, about 40 s, then the usual results |
| Later searches, including over sessions added or grown since | The same results as today, in under 0.5 s |
| A term with non-ASCII letters (`café`) | The same results at today's speed |
| The cache file cannot be opened or written | The same results at today's speed, no error |

**Breaks or can't be undone:** nothing. The cache file grows; deleting it is safe.

**Not in this bean:** caching the session list in that file (claude-sessions-xm7f, the blocker); the session history generator its tests use (claude-sessions-jkd0); OpenCode search, 755 ms today (not planned); Codex search (not planned).

**My choices, unconfirmed:** the stderr message, shown only when more than 100 files need indexing; terms with non-ASCII letters are searched as today, at today's speed; only Claude Code messages are stored, OpenCode and Codex search as today; the message text goes in the same cache file as the session list.

**Background**: `searchClaudeFile` in `src/sources/claude/index.ts` picks each session file's first matching record in steps [E1]. Which strings of a record are tested, and the role each gives, is decided by `matchRoleInRecord` [E2]; how a string matches by `matchesTerm` [E3]; which lines are parsed at all by the prefilter [E4].

## The edit

### Commit 1: List the strings a Claude record is searched in

A record's searched strings: `searchedStrings(record)` returns each string `matchRoleInRecord` tests today, with the role a match in it gives, in the order it tests them [E2]. `matchRoleInRecord` becomes the role of the first one that matches. No behaviour change; `extractSearchableText` and previews are untouched.

### Commit 2: Split Claude file search into picking a hit and building its result

- `firstMatch(lines, term, mayMatch)`: today's per-line pick: prefilter on the line, parse, first record with a role [E1]. The prefilter stays: it reads the line's JSON, so it rejects a term written escaped (`a\/b`), which decoded text would accept (rule 2).
- `searchResult(filePath, hit)`: the summary from the blocker's store, dropping the hit when there is none, and the preview, as today [E1].

`searchClaudeFile` calls both. No behaviour change.

### Commit 3: Keep a trigram index of Claude message text in the cache

A message index: per record with searched strings, the file path, the byte offset of its line and those strings joined by `\n`; per file, the size, mtime and version its rows were built from, written in one transaction with the rows.

- `index.refresh(paths)` re-indexes files whose size, mtime or version differ, splitting lines with `bufferLines`, stat before reading (the blocker's rule 2), and deletes rows of paths not given. A file whose records throw while indexing is left unindexed.
- `index.candidates(term)` returns, in one read, each file's stored stamp and the offsets of its rows whose text `LIKE`-contains the term's text, `\b` removed [E3], in file order.

Rules: NUL in the text is stored as U+FFFD (rule 1); `%`, `_` and `\` are escaped; FTS5 with `tokenize='trigram'` and `detail=none` [E5]; bump the cache version.

### Commit 4: Answer Claude search from the index

`searchClaudeSessions` refreshes the index, then for each file reads the lines at its candidate offsets and passes them to `firstMatch`, then `searchResult`, keeping today's file order. A file whose stamp does not pass rule 3, or that is unindexed, is scanned as today. Terms with a non-ASCII character, and an index that cannot be opened, use today's scan for every file.

## Why it holds

**Property:** for a term of ASCII characters, over records of the shapes the code declares, each file's hit, role and preview are the ones today's scan of that file returns.

1. **Candidates are a superset**: the indexed text is the strings `matchRoleInRecord` tests (commit 1), NUL, where SQLite's `LIKE` stops reading [E5], is stored as U+FFFD, which no ASCII term contains, and `LIKE` folds ASCII case [E5]; so every record that matches without non-ASCII case folding [E3] is a candidate.
2. **Same pick**: candidate lines, split as `bufferLines` splits them, go through `firstMatch` in file order, and every line today's pick could choose is a candidate (rule 1); a line passing the prefilter means its file passes too [E4]. So the first pick among candidates is today's.
3. **Checked stamp**: a file is answered from its rows only when their stored version is this build's and their stored size and mtime equal a stat taken after reading the candidate lines; with the blocker's rule 2, the rows and the lines read are then the file as it is.

**Not covered:** a match that exists only because `toLowerCase` turns a non-ASCII character into ASCII (the Kelvin sign `K` → `k`); a byte-order mark inside a file, which `bufferLines` keeps and a line read alone drops (0 of 6,432 local files); records whose fields are not the declared types, on which today's scan throws and drops every Claude result. All rare. As in the blocker, a change keeping size and mtime.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/sources/claude` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) `matchRoleInRecord` gives today's role over the records of claude-sessions-jkd0's generator, today's function kept in the test as the oracle. `SEED=<n>` replays one case.
- [ ] (commit 3) after a refresh, each record's indexed text is its searched strings joined; after an append, only that file's rows change.
- [ ] (commit 4) index search equals scan search after every step of histories from claude-sessions-jkd0's generator, over terms (substrings of the content in mixed case, with `\b`, `%`, `_`, quotes and backslashes, and terms not present); for each, both return the same results in the same order. `SEED=<n>` replays one case.
- [ ] (commit 4) a file appended or rewritten after the refresh, and rows written by a slower concurrent refresh or under another version, give the scan's result.
- [ ] (commit 4) a non-ASCII term returns the scan's results.

### Manual

- Baseline, measured 2026-11-21: `time bun src/index.ts search functools` takes 1.7 s and finds 40 Claude sessions. After the change, the second run takes under 0.5 s and prints the same output as before the change.
- Negative: drop the NUL replacement; the generated test fails.

### Code review

- Each rule in Why it holds holds in the finished code.

## Other steps

- [ ] (commit 4) A comment by the index code states the property and the three rules.
- [ ] (commit 4) README "Search Implementation" describes the index and the non-ASCII fallback.

## Do not

- Index anything but `searchedStrings`, or make `matchRoleInRecord` test a string outside it: a match outside the index is dropped silently (rule 1).
- Drop the prefilter from `firstMatch`, or split lines another way than `bufferLines` (rule 2).
- Answer a file from its rows without comparing version, size and mtime (rule 3).
- Use `detail=full`: on this machine it made a 717 MB index instead of 276 MB for little gain [E5].

---

## Evidence

### Code

**E1.** `src/sources/claude/index.ts` `searchClaudeFile`, in order:
1. reads the whole file and skips it when the prefilter rejects its bytes read as latin1;
2. parses the lines, decoded as UTF-8 by `bufferLines`, that the prefilter accepts;
3. takes the first record whose `matchRoleInRecord` is not null;
4. drops the hit when `parseClaudeSession` gives no summary;
5. builds the preview from that record's `extractSearchableText`.

**E2.** `src/sources/claude/index.ts` `matchRoleInRecord`, in order:
1. skips meta records, records without content, and records whose `type` is not user or assistant;
2. tests string content, then every text block, each giving the record's `type` as role;
3. then per block, giving role `tool`: a `tool_use`'s name and `JSON.stringify` of its input (`"null"` for null; nothing when missing), and a `tool_result`'s string content or the `text` of every sub-block, whatever its type.

**E3.** `src/domain/search.ts` `matchesTerm` is `findTermIndex(...) !== -1`; `findTermIndex` lowercases the haystack with `toLowerCase` and compares it to the lowercased term; `parseTerm` turns a leading or trailing `\b` into a word-boundary flag and removes it from the term's text.

**E4.** `src/domain/search.ts` `buildPrefilter` builds a case-insensitive regex without the `u` flag only for terms whose characters JSON writes as they are, and otherwise a filter that always passes; it matches only ASCII, the same bytes in latin1 and UTF-8.

### Outside

**E5.** Bun 1.4.4 ships SQLite 3.53.4 with FTS5. With `tokenize='trigram'`, `LIKE` folds ASCII case but not `É`, honours `ESCAPE` for `%` and `_`, and does not match past a NUL in the text (U+FFFD in its place matches). Over this machine's 160 MB of Claude message text, `detail=none` built a 276 MB index in 38 s and `detail=full` 717 MB in 56 s; with `detail=none` a `LIKE` query took 2–27 ms, and `%functools%` matched the same 40 files as the scan. Measured 2026-11-21/22.
