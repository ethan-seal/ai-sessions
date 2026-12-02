import type { Database, Statement } from "bun:sqlite";
import { from } from "functools";
import type { SessionSummary } from "../../domain/session";
import { FILE_READ_CONCURRENCY, isListable } from "../fs";
import { parseJsonlBytes, readFileBytes } from "../jsonl";
import { openDatabase, type Stamp, stampOf } from "./cache-db";

/**
 * Listing session files through a cache. `openSummaryStore` is a SQLite cache of
 * what `parse` gives for a session file, one row per file. `summarizeListed`
 * lists through it and `parseSessionFile` reads a file into what it caches. A
 * cache file serves one source: `prune` deletes the rows of every path not
 * given, so two sources sharing a file would each delete the other's.
 *
 * Property: a summary served from a row is the summary of the file as it is
 * now, whenever the file's size and mtime and the code's version equal the row's.
 *
 * 1. File only: a row holds only what comes from the file's bytes. The project
 *    directory depends on `HOME` and on which directories exist, so it is
 *    computed when a row is read, never stored. `parse` must therefore give
 *    facts without `projectDir`: `SessionFacts` does not reject one, and a
 *    `projectDir` given would be stored.
 * 2. Stamp before a successful read: a row is written only from a read that
 *    succeeded (never for `unreadable`) after its size and mtime were taken,
 *    with mtime in nanoseconds (a millisecond double cannot tell writes ~244 ns
 *    apart). The stamp is never newer than the content parsed, and any later
 *    change moves it, provided the source's files change their size or
 *    nanosecond mtime whenever they are appended to or rewritten. Statting
 *    after the read could store the size of an appended file against older
 *    content.
 * 3. Version per row: each row carries the cache version, bumped whenever what
 *    parsing gives changes, so a row written under another version, even by a
 *    run at the same time, is parsed again.
 *
 * Not covered: a change that leaves both size and nanosecond mtime as they
 * were (`touch -r`, or a filesystem with coarse timestamps) leaves the row
 * stale until the cache directory is deleted.
 */

/** What a session file gives without its project directory, which is not a property of the file alone. */
export type SessionFacts = Omit<SessionSummary, "projectDir">;

/** What a session file holds. `unreadable` is not `no-session`: the file may hold a session that a later read finds. */
export type FileSummary =
  | { kind: "unreadable" }
  | { kind: "no-session" }
  | { kind: "session"; session: SessionFacts };

export interface SummaryStore {
  /** The summary of the file as it is now, parsing it only when its row is missing or stale. */
  summary(path: string): Promise<FileSummary>;
  /** Deletes the rows of every path not given. A cache file serves one source: another source's rows in it would be deleted. */
  prune(paths: readonly string[]): void;
}

/** A `FileSummary` whose session, if any, has its project directory. */
export type SessionParse =
  | Exclude<FileSummary, { kind: "session" }>
  | { kind: "session"; session: SessionSummary };

/** The project directory is looked up on every read, because it depends on `HOME` and on which folders exist. */
export function withProjectDir(
  summary: FileSummary,
  projectDirOf: (cwd: string, backingRef: string) => string,
): SessionParse {
  if (summary.kind !== "session") return summary;
  const { session } = summary;
  return {
    kind: "session",
    session: {
      ...session,
      projectDir: projectDirOf(session.cwd, session.backingRef),
    },
  };
}

/**
 * The sessions of `paths`, the session files found under `dir`, through
 * `store`. The rows of files no longer listed are dropped, unless `dir` cannot
 * be listed: that says nothing about which files are gone.
 */
export async function summarizeListed(
  store: SummaryStore,
  dir: string,
  paths: readonly string[],
  projectDirOf: (cwd: string, backingRef: string) => string,
): Promise<SessionSummary[]> {
  if (await isListable(dir)) store.prune(paths);
  return from(paths)
    .mapConcurrent((path) => store.summary(path), {
      limit: FILE_READ_CONCURRENCY,
    })
    .map((summary) => withProjectDir(summary, projectDirOf))
    .flatMap((parse) => (parse.kind === "session" ? [parse.session] : []))
    .toArray();
}

/**
 * Reads the session file at `path` into the summary the store keeps: its
 * records through `asRecord`, then `summarize`. Nothing but the file's bytes
 * and path may reach `summarize`: the store keeps what it gives.
 */
export async function parseSessionFile<R>(
  path: string,
  asRecord: (value: unknown) => R | null,
  summarize: (path: string, records: readonly R[]) => SessionFacts | null,
): Promise<FileSummary> {
  const bytes = await readFileBytes(path);
  if (!bytes) return { kind: "unreadable" };

  const session = summarize(path, parseJsonlBytes(bytes, asRecord));
  if (!session) return { kind: "no-session" };
  return { kind: "session", session };
}

interface Row {
  size: number;
  mtime_ns: string;
  version: number;
  session: string | null;
}

interface Statements {
  select: Statement<Row, [string]>;
  upsert: Statement<unknown, [string, number, string, number, string | null]>;
  paths: Statement<{ path: string }, []>;
  remove: Statement<unknown, [string]>;
}

/**
 * A store over the database at `file`, or, when that cannot be used, one that
 * parses every file. Its methods never throw, so a database error never costs
 * the caller its sessions. `version` is the cache version rule 3 compares.
 */
export function openSummaryStore(
  file: string,
  parse: (path: string) => Promise<FileSummary>,
  version: number,
): SummaryStore {
  const cache = openCache(file);
  if (!cache) return { summary: parse, prune: () => {} };
  return {
    async summary(path) {
      const stamp = await stampOf(path);
      if (!stamp) return parse(path);

      const cached = readRow(cache, path, stamp, version);
      if (cached) return cached;

      const summary = await parse(path);
      if (summary.kind !== "unreadable") {
        writeRow(cache, path, stamp, version, summary);
      }
      return summary;
    },
    prune(paths) {
      try {
        const keep = new Set(paths);
        const stale = cache.paths
          .all()
          .map((row) => row.path)
          .filter((path) => !keep.has(path));
        cache.db.transaction(() => {
          for (const path of stale) cache.remove.run(path);
        })();
      } catch {
        // The cache only saves time.
      }
    },
  };
}

interface Cache extends Statements {
  db: Database;
}

function openCache(file: string): Cache | null {
  try {
    const db = openDatabase(file);
    db.run(`CREATE TABLE IF NOT EXISTS summaries (
      path TEXT PRIMARY KEY,
      size INTEGER NOT NULL,
      mtime_ns TEXT NOT NULL,
      version INTEGER NOT NULL,
      session TEXT
    )`);
    return {
      db,
      select: db.query(
        "SELECT size, mtime_ns, version, session FROM summaries WHERE path = ?",
      ),
      upsert: db.query(
        "INSERT OR REPLACE INTO summaries (path, size, mtime_ns, version, session) VALUES (?, ?, ?, ?, ?)",
      ),
      paths: db.query("SELECT path FROM summaries"),
      remove: db.query("DELETE FROM summaries WHERE path = ?"),
    };
  } catch {
    return null;
  }
}

/** The row's summary if it was written for this file as it is now and under this version. */
function readRow(
  cache: Cache,
  path: string,
  stamp: Stamp,
  version: number,
): FileSummary | null {
  try {
    const row = cache.select.get(path);
    if (
      !row ||
      row.version !== version ||
      row.size !== stamp.size ||
      row.mtime_ns !== stamp.mtimeNs
    ) {
      return null;
    }
    if (row.session === null) return { kind: "no-session" };
    return { kind: "session", session: JSON.parse(row.session) };
  } catch {
    return null;
  }
}

function writeRow(
  cache: Cache,
  path: string,
  stamp: Stamp,
  version: number,
  summary: Exclude<FileSummary, { kind: "unreadable" }>,
): void {
  try {
    cache.upsert.run(
      path,
      stamp.size,
      stamp.mtimeNs,
      version,
      summary.kind === "session" ? JSON.stringify(summary.session) : null,
    );
  } catch {
    // The cache only saves time.
  }
}
