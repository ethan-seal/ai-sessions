import { Database, SQLiteError } from "bun:sqlite";
import { mkdirSync, rmSync } from "node:fs";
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
