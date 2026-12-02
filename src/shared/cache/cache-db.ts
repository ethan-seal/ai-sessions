import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { stat } from "node:fs/promises";
import { dirname } from "node:path";

const BUSY_TIMEOUT_MS = 5000;

/** Opens (creating it if needed) the cache database at `file`; throws when it cannot be used. */
export function openDatabase(file: string): Database {
  mkdirSync(dirname(file), { recursive: true });
  const db = new Database(file, { create: true });
  db.run(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
  db.run("PRAGMA journal_mode = WAL");
  db.run("PRAGMA synchronous = NORMAL");
  return db;
}

/** A file's size and nanosecond mtime: what a cached row says it was built from. */
export interface Stamp {
  size: number;
  mtimeNs: string;
}

/** The file's size and nanosecond mtime, or null if it cannot be statted. */
export async function stampOf(path: string): Promise<Stamp | null> {
  try {
    const stats = await stat(path, { bigint: true });
    return { size: Number(stats.size), mtimeNs: stats.mtimeNs.toString() };
  } catch {
    return null;
  }
}
