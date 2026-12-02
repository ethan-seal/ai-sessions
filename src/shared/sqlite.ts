/**
 * Every SQLite file the program touches is opened here, under one policy for
 * locks, other processes writing and damaged files. Two kinds of file:
 * cache files, which the program owns (`openCacheDatabase`, one connection
 * and one `attempt` per statement), and foreign databases, which Codex and
 * OpenCode own (`readForeignDatabase`, one read-only look).
 *
 * Property: a command prints what the session files, and each tool's database
 * when it can be read, hold when they are read. What other processes do to a
 * SQLite file (two runs at once, a tool still writing its history, a lock, a
 * damaged file) changes how long that takes and, for an unreadable OpenCode
 * database, adds one line on stderr.
 *
 * 1. Checked stamp: a cache row answers for a file only under the file's
 *    present size, mtime and version, and a file's stamp is written in one
 *    transaction with its rows (headers of `cache/summary-store.ts` and
 *    `cache/message-index.ts`). A session file written during a run, and rows
 *    left by a slower or older run, are never served stale. Nothing may
 *    answer from a cache row except through the store, the index and the
 *    search that compares stamps.
 * 2. A failed statement is a miss: every statement on a cache file runs in
 *    `attempt`, and a failure gives the uncached answer. This covers a lock,
 *    damage, deletion during a run and a full disk. A damaged file
 *    (`SQLITE_NOTADB`, `SQLITE_CORRUPT`) is deleted with its `-wal` and
 *    `-shm`: while opening, the open is tried once more, so the run is
 *    cached; in an `attempt`, every later attempt on the handle fails and the
 *    next run creates the file. After a statement fails on a lock
 *    (`SQLITE_BUSY`) no later statement on that handle waits, so a run waits
 *    for a lock once, not once per session file.
 * 3. All or nothing: a foreign read is one transaction that returns whole or
 *    fails, and each source has one answer to a failure. Nothing is created,
 *    written or deleted beside a foreign database.
 *
 * What each kind of file gives when it is locked, damaged or unreadable:
 * - A cache file (`sessions.sqlite` and the like): the uncached answer, the
 *   same results, only slower. A file SQLite cannot read is replaced.
 * - Codex's database: no sessions from the database, so every command reads
 *   the rollout files, as when the database is missing.
 * - OpenCode's database: none of its sessions, and on stderr `OpenCode
 *   database could not be read (<SQLite's message>); its sessions are left
 *   out.` unless the file is missing. `show` of one of its sessions throws.
 *
 * Not covered: a WAL database lacking `-shm` in a read-only directory, which
 * fails every read, and a foreign read creating `-wal` and `-shm` beside a WAL
 * database that lacks them: SQLite does that for any reader.
 */

import { Database, SQLiteError } from "bun:sqlite";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";

const BUSY_TIMEOUT_MS = 5000;

// SQLite's primary result codes: https://sqlite.org/rescode.html
const SQLITE_BUSY = 5;
const SQLITE_CORRUPT = 11;
const SQLITE_NOTADB = 26;

/** What an `attempt` gave: its work's value, or a failure. */
export type Attempt<T> = { ok: true; value: T } | { ok: false };

/** One connection to a cache file, and the one place that says what a failed statement means. */
export interface CacheHandle {
  /**
   * Runs `work` on the connection and gives its value; whatever it throws is a
   * failure, never an exception. A failure from a damaged file deletes the
   * file and fails every later attempt without running its work; a failure
   * from a lock stops every later statement from waiting for one.
   */
  attempt<T>(work: (db: Database) => T): Attempt<T>;
}

/** The result code of a SQLite error, without its extended bits, or null for any other error. */
function primaryCode(error: unknown): number | null {
  return error instanceof SQLiteError ? error.errno & 0xff : null;
}

function isDamaged(error: unknown): boolean {
  const code = primaryCode(error);
  return code === SQLITE_NOTADB || code === SQLITE_CORRUPT;
}

/**
 * Opens (creating it, and its directory, if needed) the cache database at
 * `file`, in WAL mode with a busy timeout of `busyTimeoutMs`, and runs
 * `schema` on it. A file that is damaged while it is opened or while `schema`
 * runs is deleted, with its `-wal` and `-shm`, and opened once more. Gives
 * null when that fails.
 */
export function openCacheDatabase(
  file: string,
  schema: (db: Database) => void,
  busyTimeoutMs = BUSY_TIMEOUT_MS,
): CacheHandle | null {
  const db = openOrReplace(file, schema, busyTimeoutMs);
  if (!db) return null;

  let damaged = false;
  return {
    attempt(work) {
      if (damaged) return { ok: false };
      try {
        return { ok: true, value: work(db) };
      } catch (error) {
        if (isDamaged(error)) {
          damaged = true;
          discard(db, file);
        } else if (primaryCode(error) === SQLITE_BUSY) {
          stopWaiting(db);
        }
        return { ok: false };
      }
    },
  };
}

function openOrReplace(
  file: string,
  schema: (db: Database) => void,
  busyTimeoutMs: number,
): Database | null {
  try {
    return openCacheFile(file, schema, busyTimeoutMs);
  } catch (error) {
    if (!isDamaged(error)) return null;
  }
  deleteCacheFiles(file);
  try {
    return openCacheFile(file, schema, busyTimeoutMs);
  } catch {
    return null;
  }
}

/** Opens `file` and runs `schema`; throws, closing the connection, when either fails. */
function openCacheFile(
  file: string,
  schema: (db: Database) => void,
  busyTimeoutMs: number,
): Database {
  mkdirSync(dirname(file), { recursive: true });
  const db = new Database(file, { create: true });
  try {
    db.run(`PRAGMA busy_timeout = ${busyTimeoutMs}`);
    db.run("PRAGMA journal_mode = WAL");
    db.run("PRAGMA synchronous = NORMAL");
    schema(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** Closes the connection to a damaged `file` and deletes the file. */
function discard(db: Database, file: string): void {
  try {
    db.close();
  } catch {
    // The file is deleted whether or not the connection closes.
  }
  deleteCacheFiles(file);
}

/** The cache only saves time: a file that cannot be deleted stays, and is met again next run. */
function deleteCacheFiles(file: string): void {
  for (const path of [file, `${file}-wal`, `${file}-shm`]) {
    try {
      rmSync(path, { force: true });
    } catch {
      // See above.
    }
  }
}

function stopWaiting(db: Database): void {
  try {
    db.run("PRAGMA busy_timeout = 0");
  } catch {
    // The connection keeps its timeout.
  }
}

const FOREIGN_BUSY_TIMEOUT_MS = 1000;

/** Why a foreign database gave nothing: there is no such file, or SQLite or the read failed with `message`. */
export type ForeignFailure =
  | { kind: "missing" }
  | { kind: "failed"; message: string };

/** What a foreign read gave: everything asked for, or a failure. */
export type ForeignRead<T> =
  | { ok: true; value: T }
  | { ok: false; failure: ForeignFailure };

/**
 * One read-only look at the database at `file`, which another program owns:
 * opens it read-only, never creating it, waits up to a second for a lock,
 * runs `read` inside one transaction and closes. Gives what `read` returns or
 * a failure; never throws, and never writes or deletes anything.
 */
export function readForeignDatabase<T>(
  file: string,
  read: (db: Database) => T,
): ForeignRead<T> {
  if (!existsSync(file)) return { ok: false, failure: { kind: "missing" } };

  let db: Database | null = null;
  try {
    const opened = new Database(file, { readonly: true });
    db = opened;
    opened.run(`PRAGMA busy_timeout = ${FOREIGN_BUSY_TIMEOUT_MS}`);
    return { ok: true, value: opened.transaction(() => read(opened))() };
  } catch (error) {
    return {
      ok: false,
      failure: {
        kind: "failed",
        message: error instanceof Error ? error.message : String(error),
      },
    };
  } finally {
    db?.close();
  }
}
