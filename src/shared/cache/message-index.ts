import type { Database } from "bun:sqlite";
import { from } from "functools";
import type { ParsedSearchTerm, SearchMatchRole } from "../../domain/search";
import { FILE_READ_CONCURRENCY } from "../fs";
import { bufferLines, readFileBytes } from "../jsonl";
import { type CacheHandle, openCacheDatabase } from "../sqlite";
import { type Stamp, stampOf } from "./cache-db";

/**
 * A trigram index, in the cache file, of the text of the lines of a source's
 * session files: one row per line that has any, holding the line's byte offset
 * and the strings search tests in it joined by `\n`. A row's text is what
 * `textOf` gives for the line. A cache file serves one source: `refresh`
 * drops the rows of every path not given, so two sources sharing a file would
 * each drop the other's.
 *
 * Property: for a term of ASCII characters, over records of the shapes the
 * source declares, each file's hit, role and preview, found through the index,
 * are the ones a scan of the file gives.
 *
 * 1. Candidates are a superset: the index holds the strings search tests
 *    (`textOf` must give every one of them, or a match is dropped silently)
 *    and nothing else; NUL, where `LIKE` stops reading, is
 *    stored as U+FFFD, which no ASCII term contains; and `LIKE` folds ASCII
 *    case. So every record that matches an ASCII term, without folding a
 *    non-ASCII character into ASCII, is a row `candidates` gives.
 * 2. Same pick: the candidate lines, split as `bufferLines` splits them, go
 *    through the scan's own pick in file order, and every line the scan could
 *    pick is a candidate (rule 1). The pick keeps its per-line prefilter: it
 *    reads a line's JSON, so it rejects a term written escaped that the
 *    decoded text would accept, and the index must not change that. A line the
 *    prefilter accepts means its file passes too, so skipping the file
 *    prefilter changes nothing.
 * 3. Checked stamp: a file is answered from its rows only when their stored
 *    version is this build's and their stored size and mtime equal a stat
 *    taken after the candidate lines were read; with the stamp rule of
 *    `summary-store.ts` (a row's stamp is taken before the read it was built
 *    from), the rows and the lines read are then the file as it is. Anything
 *    else is scanned. Rows are written with their stamp in one transaction.
 *
 * Not covered: a match that exists only because `toLowerCase` turns a
 * non-ASCII character into ASCII (the Kelvin sign); a byte-order mark inside a
 * file, which `bufferLines` keeps and a line read alone drops; records whose
 * fields are not the declared types, on which a scan throws; and, as in
 * `summary-store.ts`, a change that keeps size and mtime. Like it, the
 * index needs a source whose files are rewritten to change their size or
 * nanosecond mtime when they are.
 *
 * Rows live in `messages`, an FTS5 table with `detail=none`, which keeps the
 * index at about 1.7 times the size of the text (`detail=full` made it 4.5
 * times). A row's rowid is its file's id times `ROWS_PER_FILE` plus the row's
 * place in the file, so a file's rows are one rowid range and replacing them
 * costs a range delete instead of a scan of the whole table.
 */

const ROWS_PER_FILE = 2 ** 24;
/** The notice that indexing is under way shows when more files than this, or more bytes than `NOTICE_BYTES`, need it: a few large files take as long as many small ones. */
const NOTICE_FILES = 100;
const NOTICE_BYTES = 100 * 1024 * 1024;

/** What the index holds for one file: the stamp its rows were built from and the offsets of the rows matching a term. */
export interface IndexedFile extends Stamp {
  version: number;
  /** Byte offsets of the file's matching lines, in file order. */
  offsets: readonly number[];
}

export interface MessageIndex {
  /** Indexes every file whose rows are missing or were built from another size, mtime or version, and drops the rows of every path not given; a cache file serves one source, or each would drop the other's rows. Never throws. */
  refresh(paths: readonly string[]): Promise<void>;
  /**
   * In one read, every indexed file's stamp and the offsets of its rows that
   * `LIKE`-contain the term's text, or null when the index cannot answer.
   */
  candidates(term: ParsedSearchTerm): ReadonlyMap<string, IndexedFile> | null;
}

/** A string of a record that search tests, and the role a match in it gives. */
export interface SearchedString {
  text: string;
  role: SearchMatchRole;
}

/** The text to index for one line of a file, or null when the line has none. It must give every string the source's pick tests, or a match is dropped silently. */
export type TextOf = (line: string) => string | null;

/** Whether the index can answer for `term`: `LIKE` folds ASCII case only, so any other character may match what it cannot find. */
export function indexCanAnswer(term: ParsedSearchTerm): boolean {
  return [...term.text].every((char) => {
    const code = char.charCodeAt(0);
    return code >= 1 && code <= 0x7f;
  });
}

interface FileRow {
  id: number;
  path: string;
  size: number;
  mtime_ns: string;
  version: number;
}

const FILES_SQL = "SELECT id, path, size, mtime_ns, version FROM message_files";

interface MatchRow {
  id: number;
  offset: number;
}

function createIndex(db: Database): void {
  db.run(`CREATE TABLE IF NOT EXISTS message_files (
    id INTEGER PRIMARY KEY,
    path TEXT NOT NULL UNIQUE,
    size INTEGER NOT NULL,
    mtime_ns TEXT NOT NULL,
    version INTEGER NOT NULL
  )`);
  db.run(`CREATE VIRTUAL TABLE IF NOT EXISTS messages USING fts5(
    text,
    line_offset UNINDEXED,
    tokenize = 'trigram',
    detail = none
  )`);
}

/**
 * The index in the database at `file`, or null when that cannot be used.
 * `version` is the index version: bump it whenever `textOf` changes what it
 * gives, and rows built under another version are built again.
 */
export function openMessageIndex(
  file: string,
  version: number,
  textOf: TextOf,
): MessageIndex | null {
  const cache = openCacheDatabase(file, createIndex);
  if (!cache) return null;
  return {
    refresh: (paths) => refreshIndex(cache, paths, version, textOf),
    candidates(term) {
      const read = cache.attempt((db) => readCandidates(db, term));
      return read.ok ? read.value : null;
    },
  };
}

function readCandidates(
  db: Database,
  term: ParsedSearchTerm,
): ReadonlyMap<string, IndexedFile> | null {
  if (!indexCanAnswer(term)) return null;
  // One transaction, so the stamps and the rows are of one moment.
  const { files, rows } = db.transaction(() => ({
    files: db.query<FileRow, []>(FILES_SQL).all(),
    rows: matchingRows(db, term.text),
  }))();
  const offsetsOf = Map.groupBy(rows, (row) => row.id);
  return new Map(
    files.map((file) => [
      file.path,
      {
        size: file.size,
        mtimeNs: file.mtime_ns,
        version: file.version,
        offsets: (offsetsOf.get(file.id) ?? []).map((row) => row.offset),
      },
    ]),
  );
}

/**
 * The rows whose text `LIKE`-contains `text`, in rowid order. A `LIKE` with
 * `ESCAPE` took 150-300 ms over 150,000 rows against 5-30 ms without it, so
 * it is used only for terms that escape `%`, `_` or `\`.
 */
function matchingRows(db: Database, text: string): MatchRow[] {
  if (!/[\\%_]/.test(text)) {
    return db
      .query<MatchRow, [string]>(
        `SELECT rowid / ${ROWS_PER_FILE} AS id, line_offset AS offset FROM messages
         WHERE text LIKE ? ORDER BY rowid`,
      )
      .all(`%${text}%`);
  }
  return db
    .query<MatchRow, [string]>(
      `SELECT rowid / ${ROWS_PER_FILE} AS id, line_offset AS offset FROM messages
       WHERE text LIKE ? ESCAPE '\\' ORDER BY rowid`,
    )
    .all(`%${text.replace(/[\\%_]/g, "\\$&")}%`);
}

/** Never throws: a statement that fails leaves the files it concerned as they were, to be scanned. */
async function refreshIndex(
  cache: CacheHandle,
  paths: readonly string[],
  version: number,
  textOf: TextOf,
): Promise<void> {
  const read = cache.attempt(
    (db) =>
      new Map(
        db
          .query<FileRow, []>(FILES_SQL)
          .all()
          .map((row) => [row.path, row]),
      ),
  );
  if (!read.ok) return;
  const known = read.value;
  const stale = (
    await from(paths)
      .mapConcurrent(async (path) => ({ path, stamp: await stampOf(path) }), {
        limit: FILE_READ_CONCURRENCY,
      })
      .toArray()
  ).flatMap(({ path, stamp }) =>
    stamp && !isCurrent(known.get(path), stamp, version)
      ? [{ path, stamp }]
      : [],
  );

  const staleBytes = stale.reduce((total, { stamp }) => total + stamp.size, 0);
  if (stale.length > NOTICE_FILES || staleBytes > NOTICE_BYTES) {
    console.error("Indexing session history…");
  }
  await from(stale)
    .mapConcurrent(
      ({ path, stamp }) => indexFile(cache, path, stamp, version, textOf),
      { limit: FILE_READ_CONCURRENCY },
    )
    .toArray();

  const given = new Set(paths);
  const gone = [...known.values()].filter((row) => !given.has(row.path));
  cache.attempt((db) =>
    db
      .transaction(() => {
        for (const row of gone) removeFile(db, row.id);
      })
      .immediate(),
  );
}

function isCurrent(
  row: FileRow | undefined,
  stamp: Stamp,
  version: number,
): boolean {
  return (
    row !== undefined &&
    row.version === version &&
    row.size === stamp.size &&
    row.mtime_ns === stamp.mtimeNs
  );
}

/** Replaces the file's rows with those of its bytes, read after `stamp` was taken. */
async function indexFile(
  cache: CacheHandle,
  path: string,
  stamp: Stamp,
  version: number,
  textOf: TextOf,
): Promise<void> {
  const bytes = await readFileBytes(path);
  if (!bytes) return;
  const rows = await messageRows(bytes, textOf);
  const stored =
    rows &&
    cache.attempt((db) =>
      db
        .transaction(() => {
          const row = db
            .query<{ id: number }, [string, number, string, number]>(
              `INSERT INTO message_files (path, size, mtime_ns, version) VALUES (?, ?, ?, ?)
               ON CONFLICT (path) DO UPDATE SET
                 size = excluded.size, mtime_ns = excluded.mtime_ns, version = excluded.version
               RETURNING id`,
            )
            .get(path, stamp.size, stamp.mtimeNs, version);
          if (!row) throw new Error("file row not returned");
          removeRows(db, row.id);
          const insert = db.query<
            unknown,
            [id: number, place: number, text: string, offset: number]
          >(
            `INSERT INTO messages (rowid, text, line_offset) VALUES (?1 * ${ROWS_PER_FILE} + ?2, ?3, ?4)`,
          );
          rows.forEach((message, place) => {
            insert.run(row.id, place, message.text, message.offset);
          });
        })
        .immediate(),
    );
  // A file whose rows cannot be built or stored stays unindexed.
  if (!stored?.ok) unindex(cache, path);
}

function unindex(cache: CacheHandle, path: string): void {
  cache.attempt((db) =>
    db
      .transaction(() => {
        const row = db
          .query<FileRow, []>(FILES_SQL)
          .all()
          .find((file) => file.path === path);
        if (row) removeFile(db, row.id);
      })
      .immediate(),
  );
}

function removeRows(db: Database, id: number): void {
  db.query(
    `DELETE FROM messages WHERE rowid >= ?1 * ${ROWS_PER_FILE} AND rowid < (?1 + 1) * ${ROWS_PER_FILE}`,
  ).run(id);
}

function removeFile(db: Database, id: number): void {
  removeRows(db, id);
  db.query("DELETE FROM message_files WHERE id = ?").run(id);
}

interface MessageRow {
  text: string;
  offset: number;
}

/**
 * The rows of a file's lines, split as `bufferLines` splits them, each with
 * its line's byte offset; null when `textOf` fails on a line or the file has
 * more rows than a file's rowid range holds.
 */
async function messageRows(
  bytes: Buffer,
  textOf: TextOf,
): Promise<MessageRow[] | null> {
  const rows: MessageRow[] = [];
  let offset = 0;
  try {
    for await (const line of bufferLines(bytes)) {
      const text = textOf(line);
      if (text !== null) {
        rows.push({ text: text.replaceAll("\0", "\uFFFD"), offset });
      }
      // Lines are the stretches between `\n`, and the line's decoded length may differ from its bytes.
      const newline = bytes.indexOf(0x0a, offset);
      offset = newline === -1 ? bytes.length : newline + 1;
    }
  } catch {
    return null;
  }
  return rows.length > ROWS_PER_FILE ? null : rows;
}
