---
# claude-sessions-n6z6
title: Open every SQLite file under one policy for locks, live writers and damaged files
status: completed
type: task
priority: normal
created_at: 2026-12-02T20:39:19Z
updated_at: 2026-12-02T21:42:47Z
parent: claude-sessions-rcbm
blocked_by:
    - claude-sessions-6e2d
---

## Review

**Symptom**: While Codex's or OpenCode's database is locked or unreadable, `list` and `search` leave out that tool's sessions without a word [E7]; a damaged cache file slows every later run [E8].

**Decision: Every SQLite file is opened one way, and a locked, damaged or in-use one never changes the results.**

- Concurrent access to shared files: two runs at once, a tool still writing its history, a locked or damaged file
- Every cache file (`sessions.sqlite`, later `omp.sqlite`, `codex.sqlite`) opens with the same settings; Codex's and OpenCode's databases get the same read-only handling
- With healthy files nothing changes; a session still being written shows what its file held when read

| Situation | What you'll see |
|---|---|
| Two runs at once, or a cache file another program has locked | The usual results. A run that cannot write for 5 s goes on without the cache after one wait (two for `search`), not one per changed session file as today |
| A cache file that is damaged or not a database | The usual results at first-run speed; the file is replaced, so later runs are fast again |
| Codex's database locked, damaged or unreadable | Codex sessions come from its session files, as when the database is missing |
| OpenCode's database locked, damaged or unreadable | The other tools' sessions, exit 0, and on stderr `OpenCode database could not be read (<SQLite's message>); its sessions are left out.` |

**Breaks or can't be undone:** nothing. A cache file SQLite cannot read is deleted; deleting the cache directory is already safe.

**Not in this bean:** the omp and Codex caches and indexes (claude-sessions-f7tz, claude-sessions-3zbg, claude-sessions-hh26, claude-sessions-50oq); moving the cache modules (claude-sessions-6e2d, a blocker); OpenCode's staleness stamp (claude-sessions-mnf1); sparing two runs from each building the whole index, not planned.

**My choices, unconfirmed:** the OpenCode message; Codex falls back without one; 1 s of waiting on Codex's and OpenCode's databases, 5 s on cache files as today; a damaged cache file is deleted without a message; one timed-out wait ends a run's waiting.

**Background**: the summary store and the message index open their cache file through `openDatabase`, which creates it and sets a 5 s busy timeout and WAL [E1], and they turn every database error into an uncached answer [E2]. So results survive a lock or a damaged file, but each write waits out its own timeout, and a file SQLite cannot read is opened again on every run, never replaced [E8]. Codex and OpenCode open their tool's database read-only with no busy timeout and guard only the open [E3], yet nearly every failure is thrown by the first query [E6]; the source then rejects and is dropped without a message [E4], before Codex can fall back to its rollout files [E3]. A writer in WAL mode does not block the read [E6]. The stamp rules in the headers of `summary-store.ts` and `message-index.ts` already keep a session file written during a run, and rows from a slower run, from being served stale.

## The edit

Written against the tree after claude-sessions-6e2d, where the cache modules are in `src/shared/cache/`.

### Commit 1: Pin two runs on one cache, a lock that clears and a file appended during a refresh

Tests only, passing on the code as it is [E8]. A fixture script in `src/shared/cache/` lists and searches a directory of generated files through a store and an index on a given cache file, with a trivial parser and text function, and prints the results as JSON; the tests under Verify spawn it. Nothing else changes.

### Commit 2: Open cache files through one handle

A cache handle is one connection to a cache file and the one place that says what a failed statement means. It lives in a new module, `src/shared/sqlite.ts`.

- `openCacheDatabase(file, schema)` does what `openDatabase` does, with its values and order [E1], then runs `schema(db)`. It returns the handle, or null where `openCache` and `openIndex` return null today [E2]. `openDatabase` goes; `cache-db.ts` keeps the stamps.
- `handle.attempt(work)` runs `work(db)` and gives its value or a failure. The store and the index answer uncached on a failure, as their `catch` blocks do [E2].

Every statement `summary-store.ts` and `message-index.ts` run goes through `attempt`, and their `catch` blocks around statements go. Behaviour and the signatures of `openSummaryStore` and `openMessageIndex` stay.

### Commit 3: Replace a damaged cache file and wait for a locked one once

The handle reacts to two kinds of failure, told apart by SQLite's primary result code.

- Damaged (`SQLITE_NOTADB`, `SQLITE_CORRUPT`). While opening or running `schema`: the file, its `-wal` and its `-shm` are deleted and the open is tried once more. In `attempt`: they are deleted and every later `attempt` on the handle fails without running `work`; the next run creates the file. Any other failure deletes nothing.
- Locked (`SQLITE_BUSY`). After an `attempt` fails with it, no later statement on that handle waits.

`openCacheDatabase` takes the busy timeout as an optional last argument, 5 s by default, so a test can shorten it.

### Commit 4: Read Codex's and OpenCode's databases through one reader

A foreign read is one read-only look at a database another program owns: everything asked for, or a failure.

- `readForeignDatabase(file, read)` in `src/shared/sqlite.ts` opens the file read-only, never creating it, sets a 1 s busy timeout, runs `read(db)` inside one transaction (rule 3) and closes. It returns `read`'s value, or a failure that is `missing` (no such file) or carries SQLite's message. It never throws.
- `getCodexSessionsFromDb` gives no sessions on either failure, so every command reads the rollout files [E3].
- OpenCode's discovery and search give no sessions on a failure and, unless it is `missing`, print `OpenCode database could not be read (<message>); its sessions are left out.` to stderr. `loadOpencodeTranscript` throws its present error on either failure.

Neither source constructs a `Database` any more [E5].

## Why it holds

**Property:** a command prints what the session files, and each tool's database when it can be read, hold when they are read; what other processes do to a SQLite file changes how long that takes and, for an unreadable OpenCode database, adds one line on stderr.

**Worked case**, two runs and a live session:
```
run A: stat f -> 100 bytes, reads f
       the session appends -> 150 bytes
run B: stat f -> 150, reads f, writes rows stamped 150
run A: writes rows stamped 100 over B's
run C: rows say 100, stat says 150 -> reads f itself
```

1. **Checked stamp**: a row answers for a file only under the file's present size, mtime and version, and a file's stamp is written in one transaction with its rows (headers of `summary-store.ts` and `message-index.ts`). It covers a session file written during a run and rows left by a slower or older run, for every source that reaches rows through the store, the index and the stamp-comparing search.
2. **A failed statement is a miss**: every statement on a cache file runs in `attempt`, and a failure gives the uncached answer. It covers a lock, damage, deletion during a run and a full disk.
3. **All or nothing**: a foreign read is one transaction that returns whole or fails, and each source has one answer to a failure. It covers a tool that is writing, locking or replacing its database.

**Not covered:** a session-file change that keeps size and nanosecond mtime, as the store's header says; a WAL database lacking `-shm` in a read-only directory, which fails every read, and a foreign read creating `-wal` and `-shm` beside a WAL database that lacks them [E6].

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/shared src/sources` | exit 0 |
| `bun run check` | exit 0 |

Unchanged: the existing store, index and search tests pass without edits after each commit.

- [ ] (commit 1) two runs, one cache: three copies of the fixture started together on a new cache file over 200 generated files → each prints what a run without a cache prints; a store and an index opened afterwards parse no file and offer candidates for every file.
- [ ] (commit 1) a lock that clears: `summary` of a new file while another process holds the write lock for 300 ms → the row is stored: a second store does not parse the file.
- [ ] (commit 1) appended during a refresh, in the Claude search tests: a file gains a record while the search's own refresh reads it → that search finds the new record and the old one.
- [ ] (commit 3) damaged cache: a cache file that is not a database, and one whose pages were overwritten after a first run → the run gives what a run without a cache gives, and the next one parses no file.
- [ ] (commit 3) a lock held past the timeout: three writes through a handle with a 200 ms timeout while another connection holds the write lock → all fail, in under 400 ms together.
- [ ] (commit 4) Codex through `bun src/index.ts` under a scratch `HOME` and `CODEX_HOME`: another connection mid-transaction on the WAL database → `list` shows the thread's title; the database held in exclusive locking mode, replaced by a non-database, or (skipped as root) lacking `-shm` in a read-only directory → `list`, `search` and `show` print what they print with the database removed.
- [ ] (commit 4) OpenCode, same harness, database held in exclusive locking mode → `list` prints the Codex session, exit 0, and stderr is the message with `database is locked`; with no OpenCode database stderr is empty.

### Manual

- `bun src/index.ts list` and `bun src/index.ts search functools` print the same before commit 1 and after commit 4 (`diff` prints nothing); real histories exercise paths no generated tree has.
- Negative: move Codex's query back outside the reader locally; the locked case of the Codex test fails. Restore it.

### Code review

- Each rule in Why it holds holds in the finished code.
- No cache write transaction contains an `await` or covers more than one session file.

## Other steps

- [ ] (commit 4) The header of `src/shared/sqlite.ts` states the property, the three rules and what each kind of file gives on a failure; README's "Configuration" says that runs may share a cache file, that a damaged one is replaced, and what a run prints when Codex's or OpenCode's database cannot be read.

## Do not

- Do not answer from a cache row except through the store, the index and the search that compares stamps: nothing else applies rule 1, and a live session is served stale, silently.
- Do not hold a cache write transaction across an `await` or over several session files: other runs time out, and rule 2 shows that only as slowness.
- Do not open a foreign database writable or with `create`, or delete anything beside it: deleting is for cache files.
- In a test, keep a lock-holding `Database` referenced until the assertion: without a reference it is collected, drops its lock, and the test turns flaky [E9].

---

## Evidence

### Code

**E1.** `cache-db.ts` `openDatabase` creates the directory and the file and sets `busy_timeout = 5000`, then `journal_mode = WAL`, then `synchronous = NORMAL`.

**E2.** `summary-store.ts` and `message-index.ts` catch every statement's error and answer uncached; `openCache` and `openIndex` return null on any error and delete nothing.

**E3.** `src/sources/codex/index.ts` `getCodexSessionsFromDb` and `src/sources/opencode/index.ts` `openOpencodeDb` put only `new Database(…, { readonly: true })` in a `try` and set no busy timeout; `discoverCodexSessions` parses rollouts only when the database lists nothing; `loadOpencodeTranscript` runs two queries outside a transaction.

**E4.** `discovery.ts` `discoverSessions` and `src/services/search.ts` `searchSessions` drop a rejected source silently.

### Lists

**E5.** Three files outside tests construct a `Database` today; the bean needs one: `rg -l 'new Database\(' src -g '!*.test.ts' | wc -l` → prints `3`, after prints `1`

### Outside

**E6.** Bun 1.4.4 (SQLite 3.53.4), 2026-12-02, writer process and `readonly: true` reader. An idle, mid-transaction or constantly committing WAL writer does not delay the read. `new Database` throws only for a missing or mode-000 file; a lock (`SQLITE_BUSY`: exclusive locking mode, or a rollback-journal `BEGIN EXCLUSIVE`), a non-database, and a WAL database lacking `-shm` in a read-only directory throw from the first query. A read creates and leaves `-wal` and `-shm` beside a WAL database lacking them.

**E7.** Same setup, `bun src/index.ts` under a scratch `HOME`: with Codex's database locked, `list` and `search` print no Codex session and `show` prints `Session not found`; with it removed, each shows the session from its rollout. A locked OpenCode database hides OpenCode's sessions likewise.

**E8.** Same day, a store and an index on one cache file. Under another process's `BEGIN IMMEDIATE`, `summary` took 5.0 s per unstored file, answers correct; behind a 300 ms lock the row was stored. Four processes building one cache each printed the scan's results; a record appended during a search's refresh was found. A non-database file: every file parsed on every run, the file kept; overwritten pages: 208 of 300 parsed on every run; the directory deleted mid-run: no error, then rebuilt.

**E9.** Same day: an unreferenced lock-holding `Database` lost its lock within a second.
