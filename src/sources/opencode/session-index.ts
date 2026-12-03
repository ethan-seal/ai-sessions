import type { Database } from "bun:sqlite";
import type { ParsedSearchTerm } from "../../domain/search";
import {
  type IndexedKey,
  type IndexRow,
  indexCanAnswer,
  isCurrent,
  type KeyedIndex,
  openKeyedIndex,
} from "../../shared/cache/message-index";
import { readForeignDatabase } from "../../shared/sqlite";
import { type OpencodeLayout, opencodeLayout } from "./layout";

/**
 * A trigram index, in the cache file, of the text of the sessions of an
 * OpenCode database (`shared/cache/message-index.ts` holds the index). Its
 * key is the session's id and its stamp the session's `time_updated`; its
 * rows are the session's texts, one each, as `layout.textRows` gives them.
 *
 * Property: for a term the index can answer, the sessions a search returns
 * through the index are the ones its scan returns.
 *
 * 1. Candidates are a superset: the scan tests the `LIKE`-match of each text
 *    of a session that is not archived; the index holds each of those texts of
 *    every session, archived or not (archive state is read from the database
 *    at search time, never stored), and `LIKE` is the same ASCII-folding
 *    `LIKE` on both sides. A term with `%` or `_` is not answered: the scan
 *    reads them as wildcards and the index as themselves.
 * 2. Same pick: a search through the index runs the scan's own query,
 *    restricted to the sessions whose rows contain the term.
 * 3. Checked stamp: a session is answered from its rows only when their
 *    version is this build's and their stored `time_updated` equals the
 *    session's, read in the same transaction as the search; any other session
 *    is searched whole. OpenCode sets `time_updated` when a session's text
 *    changes, and only after the change is saved (`OpencodeLayout.indexable`).
 *
 * Only a database OpenCode 2 has migrated is indexed; any other is scanned.
 *
 * Not covered: a change to a session's text that does not change its
 * `time_updated`.
 */

/** Bump it whenever the rows built for a session change. */
export const OPENCODE_INDEX_VERSION = 1;

interface SessionStamp {
  id: string;
  time_updated: number;
}

interface TextRow {
  session_id: string;
  text: string;
}

export function openSessionIndex(cacheFile: string): KeyedIndex | null {
  return openKeyedIndex(cacheFile, OPENCODE_INDEX_VERSION);
}

/**
 * The index's answer for `term`, after bringing the index up to date with
 * the database; null when the search must scan: the index cannot answer the
 * term, the database is not one OpenCode 2 has migrated, or either cannot be
 * read (the scan says so itself).
 */
export function candidateSessions(
  file: string,
  index: KeyedIndex,
  term: ParsedSearchTerm,
): ReadonlyMap<string, IndexedKey> | null {
  if (!indexCanAnswer(term) || /[%_]/.test(term.text)) return null;
  const known = index.stamps();
  if (!known) return null;
  const read = readForeignDatabase(file, (db) => {
    const layout = opencodeLayout(db);
    if (!layout.indexable) return null;
    const sessions = sessionStamps(db, layout);
    const stale = sessions.filter(
      (session) =>
        !isCurrent(
          known.get(session.id),
          String(session.time_updated),
          OPENCODE_INDEX_VERSION,
        ),
    );
    return { sessions, stale, rows: textRowsOf(db, layout, stale) };
  });
  if (!read.ok || !read.value) return null;

  const { sessions, stale, rows } = read.value;
  const textsOf = Map.groupBy(rows, (row) => row.session_id);
  for (const session of stale) {
    index.store(
      session.id,
      String(session.time_updated),
      (textsOf.get(session.id) ?? []).map(
        (row, place): IndexRow => ({ text: row.text, locator: place }),
      ),
    );
  }
  const present = new Set(sessions.map((session) => session.id));
  index.drop([...known.keys()].filter((id) => !present.has(id)));
  return index.candidates(term);
}

/**
 * The ids of the sessions a search must read: those whose rows contain the
 * term, and those the index cannot vouch for as the database holds them now.
 * Read in the transaction of the search, so the stamps are of its moment.
 */
export function sessionsToSearch(
  db: Database,
  layout: OpencodeLayout,
  candidates: ReadonlyMap<string, IndexedKey>,
): string[] {
  return sessionStamps(db, layout)
    .filter((session) => {
      const indexed = candidates.get(session.id);
      return (
        !indexed ||
        !isCurrent(
          indexed,
          String(session.time_updated),
          OPENCODE_INDEX_VERSION,
        ) ||
        indexed.locators.length > 0
      );
    })
    .map((session) => session.id);
}

function sessionStamps(db: Database, layout: OpencodeLayout): SessionStamp[] {
  return db
    .query<SessionStamp, []>(
      `SELECT id, time_updated FROM ${layout.sessionsTable}`,
    )
    .all();
}

/** Every text of `sessions`, session by session in the order each reads in. */
function textRowsOf(
  db: Database,
  layout: OpencodeLayout,
  sessions: readonly SessionStamp[],
): TextRow[] {
  if (sessions.length === 0) return [];
  return db
    .query<TextRow, { $ids: string }>(
      `SELECT t.session_id AS session_id, CAST(t.text AS TEXT) AS text
       FROM (${layout.textRows("'%'")}) t
       WHERE t.session_id IN (SELECT value FROM json_each($ids))
         AND t.text IS NOT NULL
       ORDER BY t.session_id, t.message_order, t.part_order`,
    )
    .all({ $ids: JSON.stringify(sessions.map((session) => session.id)) });
}
