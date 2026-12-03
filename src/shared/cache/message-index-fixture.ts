import { Database } from "bun:sqlite";

/** One row of the index as stored, with the key of its file. */
export interface DumpedRow {
  key: string;
  rowid: number;
  offset: number;
  text: string;
}

/** Every row of the index, read straight from the database. */
export function dumpRows(cacheFile: string): DumpedRow[] {
  const db = new Database(cacheFile, { readonly: true });
  try {
    return db
      .query<DumpedRow, []>(
        `SELECT f.key AS key, m.rowid AS rowid, m.locator AS offset, m.text AS text
         FROM messages m JOIN message_files f ON f.id = m.rowid / 16777216
         ORDER BY m.rowid`,
      )
      .all();
  } finally {
    db.close();
  }
}
