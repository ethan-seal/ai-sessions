import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

const BUSY_TIMEOUT_MS = 5000;

/** What an `attempt` gave: its work's value, or a failure. */
export type Attempt<T> = { ok: true; value: T } | { ok: false };

/** One connection to a cache file, and the one place that says what a failed statement means. */
export interface CacheHandle {
  /** Runs `work` on the connection and gives its value; whatever it throws is a failure, never an exception. */
  attempt<T>(work: (db: Database) => T): Attempt<T>;
}

/**
 * Opens (creating it, and its directory, if needed) the cache database at
 * `file`, in WAL mode with a busy timeout, and runs `schema` on it. Gives
 * null when that fails.
 */
export function openCacheDatabase(
  file: string,
  schema: (db: Database) => void,
): CacheHandle | null {
  const db = openCacheFile(file, schema);
  if (!db) return null;
  return {
    attempt(work) {
      try {
        return { ok: true, value: work(db) };
      } catch {
        return { ok: false };
      }
    },
  };
}

function openCacheFile(
  file: string,
  schema: (db: Database) => void,
): Database | null {
  try {
    mkdirSync(dirname(file), { recursive: true });
    const db = new Database(file, { create: true });
    try {
      db.run(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
      db.run("PRAGMA journal_mode = WAL");
      db.run("PRAGMA synchronous = NORMAL");
      schema(db);
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  } catch {
    return null;
  }
}
