import type { Database } from "bun:sqlite";
import { from } from "functools";
import type { ParsedSearchTerm, SearchMatchRole } from "../../domain/search";
import { FILE_READ_CONCURRENCY } from "../fs";
import { bufferLines, readFileBytes } from "../jsonl";
import { type Attempt, type CacheHandle, openCacheDatabase } from "../sqlite";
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

/** One row of the index: the text search tests in a record, and a number that finds the record again in its source (for a file, the line's byte offset). */
export interface IndexRow {
  text: string;
  locator: number;
}

/** What the index stored for one key: the stamp and version its rows were built under. */
export interface StoredStamp {
  stamp: string;
  version: number;
}

/** What the index holds for one key: its stored stamp and the locators of the rows matching a term, in row order. */
export interface IndexedKey extends StoredStamp {
  locators: readonly number[];
}

/**
 * The index with its keys opaque. A source gives each unit it indexes (a file,
 * a session) a key and a stamp, a string that differs whenever the unit's
 * text may have; rows are stored with the stamp and read back with it, and the
 * source compares stamps (`isCurrent`). Never throws.
 */
export interface KeyedIndex {
  /** Every key's stored stamp and version, or null when they cannot be read. */
  stamps(): ReadonlyMap<string, StoredStamp> | null;
  /** Replaces the key's rows with `rows`, and its stamp, in one transaction; a key whose rows cannot be stored is left unindexed. */
  store(key: string, stamp: string, rows: readonly IndexRow[]): void;
  /** Removes the keys and their rows. */
  drop(keys: readonly string[]): void;
  /**
   * In one read, every key's stamp and the locators of its rows that
   * `LIKE`-contain the term's text, or null when the index cannot answer.
   */
  candidates(term: ParsedSearchTerm): ReadonlyMap<string, IndexedKey> | null;
}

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

interface KeyRow {
  id: number;
  key: string;
  stamp: string;
  version: number;
}

const KEYS_SQL = "SELECT id, key, stamp, version FROM message_files";

interface MatchRow {
  id: number;
  locator: number;
}

/** Rows built by a release that keyed files by `path`, `size` and `mtime_ns` are dropped with their tables, and built again. */
function createIndex(db: Database): void {
  db.transaction(() => {
    const keyedByPath = db
      .query<unknown, []>(
        "SELECT 1 FROM pragma_table_info('message_files') WHERE name = 'path'",
      )
      .get();
    if (keyedByPath) {
      db.run("DROP TABLE message_files");
      db.run("DROP TABLE IF EXISTS messages");
    }
    db.run(`CREATE TABLE IF NOT EXISTS message_files (
      id INTEGER PRIMARY KEY,
      key TEXT NOT NULL UNIQUE,
      stamp TEXT NOT NULL,
      version INTEGER NOT NULL
    )`);
    db.run(`CREATE VIRTUAL TABLE IF NOT EXISTS messages USING fts5(
      text,
      locator UNINDEXED,
      tokenize = 'trigram',
      detail = none
    )`);
  }).immediate();
}

/** Whether `stored` was built under this `version` from this `stamp`. */
export function isCurrent(
  stored: StoredStamp | undefined,
  stamp: string,
  version: number,
): boolean {
  return stored?.version === version && stored.stamp === stamp;
}

/**
 * The keyed index in the database at `file`, or null when that cannot be
 * used. `version` is the index version: rows are stored under it, and a source
 * bumps it whenever what it indexes for a unit changes.
 */
export function openKeyedIndex(
  file: string,
  version: number,
): KeyedIndex | null {
  const cache = openCacheDatabase(file, createIndex);
  if (!cache) return null;
  return {
    stamps() {
      const read = cache.attempt(
        (db) =>
          new Map(
            db
              .query<KeyRow, []>(KEYS_SQL)
              .all()
              .map((row) => [
                row.key,
                { stamp: row.stamp, version: row.version },
              ]),
          ),
      );
      return read.ok ? read.value : null;
    },
    store: (key, stamp, rows) => storeRows(cache, key, stamp, version, rows),
    drop: (keys) => dropKeys(cache, keys),
    candidates(term) {
      const read = cache.attempt((db) => readCandidates(db, term));
      return read.ok ? read.value : null;
    },
  };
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
  const keyed = openKeyedIndex(file, version);
  if (!keyed) return null;
  return {
    refresh: (paths) => refreshIndex(keyed, paths, version, textOf),
    candidates(term) {
      const found = keyed.candidates(term);
      return (
        found &&
        new Map(
          [...found].map(([path, indexed]) => [path, indexedFile(indexed)]),
        )
      );
    },
  };
}

/** A file's stamp as the index stores it. */
function stampText(stamp: Stamp): string {
  return `${stamp.size}:${stamp.mtimeNs}`;
}

/** The file's stamp, as `stampText` wrote it, and its matching offsets. */
function indexedFile(indexed: IndexedKey): IndexedFile {
  const [size, mtimeNs = ""] = indexed.stamp.split(":");
  return {
    size: Number(size),
    mtimeNs,
    version: indexed.version,
    offsets: indexed.locators,
  };
}

function readCandidates(
  db: Database,
  term: ParsedSearchTerm,
): ReadonlyMap<string, IndexedKey> | null {
  if (!indexCanAnswer(term)) return null;
  // One transaction, so the stamps and the rows are of one moment.
  const { keys, rows } = db.transaction(() => ({
    keys: db.query<KeyRow, []>(KEYS_SQL).all(),
    rows: matchingRows(db, term.text),
  }))();
  const locatorsOf = Map.groupBy(rows, (row) => row.id);
  return new Map(
    keys.map((row) => [
      row.key,
      {
        stamp: row.stamp,
        version: row.version,
        locators: (locatorsOf.get(row.id) ?? []).map((match) => match.locator),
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
        `SELECT rowid / ${ROWS_PER_FILE} AS id, locator FROM messages
         WHERE text LIKE ? ORDER BY rowid`,
      )
      .all(`%${text}%`);
  }
  return db
    .query<MatchRow, [string]>(
      `SELECT rowid / ${ROWS_PER_FILE} AS id, locator FROM messages
       WHERE text LIKE ? ESCAPE '\\' ORDER BY rowid`,
    )
    .all(`%${text.replace(/[\\%_]/g, "\\$&")}%`);
}

/** Never throws: a statement that fails leaves the files it concerned as they were, to be scanned. */
async function refreshIndex(
  keyed: KeyedIndex,
  paths: readonly string[],
  version: number,
  textOf: TextOf,
): Promise<void> {
  const known = keyed.stamps();
  if (!known) return;
  const stale = (
    await from(paths)
      .mapConcurrent(async (path) => ({ path, stamp: await stampOf(path) }), {
        limit: FILE_READ_CONCURRENCY,
      })
      .toArray()
  ).flatMap(({ path, stamp }) =>
    stamp && !isCurrent(known.get(path), stampText(stamp), version)
      ? [{ path, stamp }]
      : [],
  );

  const staleBytes = stale.reduce((total, { stamp }) => total + stamp.size, 0);
  if (stale.length > NOTICE_FILES || staleBytes > NOTICE_BYTES) {
    console.error("Indexing session history…");
  }
  await from(stale)
    .mapConcurrent(({ path, stamp }) => indexFile(keyed, path, stamp, textOf), {
      limit: FILE_READ_CONCURRENCY,
    })
    .toArray();

  const given = new Set(paths);
  keyed.drop([...known.keys()].filter((path) => !given.has(path)));
}

/** Replaces the file's rows with those of its bytes, read after `stamp` was taken. */
async function indexFile(
  keyed: KeyedIndex,
  path: string,
  stamp: Stamp,
  textOf: TextOf,
): Promise<void> {
  const bytes = await readFileBytes(path);
  if (!bytes) return;
  const rows = await messageRows(bytes, textOf, 0);
  // A file whose rows cannot be built stays unindexed.
  if (rows) keyed.store(path, stampText(stamp), rows);
  else keyed.drop([path]);
}

/** The text as the index stores it: NUL is where `LIKE` stops reading, and U+FFFD is in no ASCII term. */
function storedText(text: string): string {
  return text.replaceAll("\0", "\uFFFD");
}

function storeRows(
  cache: CacheHandle,
  key: string,
  stamp: string,
  version: number,
  rows: readonly IndexRow[],
): void {
  // More rows than a key's rowid range holds cannot be stored.
  const stored: Attempt<void> =
    rows.length > ROWS_PER_FILE
      ? { ok: false }
      : cache.attempt((db) =>
          db
            .transaction(() => {
              const row = db
                .query<{ id: number }, [string, string, number]>(
                  `INSERT INTO message_files (key, stamp, version) VALUES (?, ?, ?)
                   ON CONFLICT (key) DO UPDATE SET
                     stamp = excluded.stamp, version = excluded.version
                   RETURNING id`,
                )
                .get(key, stamp, version);
              if (!row) throw new Error("key row not returned");
              writeRows(db, row.id, rows, 0);
            })
            .immediate(),
        );
  if (!stored.ok) dropKeys(cache, [key]);
}

/** Deletes the key's rows from place `firstPlace` on and inserts `rows` from there. Runs inside the caller's transaction. */
function writeRows(
  db: Database,
  id: number,
  rows: readonly IndexRow[],
  firstPlace: number,
): void {
  removeRows(db, id, firstPlace);
  const insert = db.query<
    unknown,
    [id: number, place: number, text: string, locator: number]
  >(
    `INSERT INTO messages (rowid, text, locator) VALUES (?1 * ${ROWS_PER_FILE} + ?2, ?3, ?4)`,
  );
  rows.forEach((message, index) => {
    insert.run(
      id,
      firstPlace + index,
      storedText(message.text),
      message.locator,
    );
  });
}

function dropKeys(cache: CacheHandle, keys: readonly string[]): void {
  if (keys.length === 0) return;
  cache.attempt((db) =>
    db
      .transaction(() => {
        for (const key of keys) {
          const row = db
            .query<{ id: number }, [string]>(
              "SELECT id FROM message_files WHERE key = ?",
            )
            .get(key);
          if (row) removeFile(db, row.id);
        }
      })
      .immediate(),
  );
}

/** Deletes the key's rows from place `firstPlace` on. */
function removeRows(db: Database, id: number, firstPlace: number): void {
  db.query(
    `DELETE FROM messages WHERE rowid >= ?1 * ${ROWS_PER_FILE} + ?2 AND rowid < (?1 + 1) * ${ROWS_PER_FILE}`,
  ).run(id, firstPlace);
}

function removeFile(db: Database, id: number): void {
  removeRows(db, id, 0);
  db.query("DELETE FROM message_files WHERE id = ?").run(id);
}

/**
 * The rows of a file's lines, split as `bufferLines` splits them, each with
 * its line's byte offset plus `start`; null when `textOf` fails on a line.
 * `bytes` are the file's bytes from offset `start`.
 */
async function messageRows(
  bytes: Buffer,
  textOf: TextOf,
  start: number,
): Promise<IndexRow[] | null> {
  const rows: IndexRow[] = [];
  let offset = 0;
  try {
    for await (const line of bufferLines(bytes)) {
      const text = textOf(line);
      if (text !== null) rows.push({ text, locator: start + offset });
      // Lines are the stretches between `\n`, and the line's decoded length may differ from its bytes.
      const newline = bytes.indexOf(0x0a, offset);
      offset = newline === -1 ? bytes.length : newline + 1;
    }
  } catch {
    return null;
  }
  return rows;
}
