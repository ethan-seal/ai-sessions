import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import {
  mkdtempSync,
  rmSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openMessageIndex } from "./message-index";

const MEGABYTE = 1024 * 1024;

let scratch: string;

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "message-index-"));
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** What indexing `paths` prints on stderr. */
async function noticeFor(paths: readonly string[]): Promise<string[]> {
  const index = openMessageIndex(join(scratch, "index.sqlite"), 1, () => null);
  if (!index) throw new Error("index did not open");
  const printed = spyOn(console, "error").mockImplementation(() => {});
  try {
    await index.refresh(paths);
    return printed.mock.calls.map((call) => call.join(" "));
  } finally {
    printed.mockRestore();
  }
}

/** `count` files of `size` bytes each; sparse, so large ones cost nothing to make. */
function makeFiles(count: number, size: number): string[] {
  return Array.from({ length: count }, (_, i) => {
    const path = join(scratch, `${i}.jsonl`);
    writeFileSync(path, "");
    truncateSync(path, size);
    return path;
  });
}

test("the indexing notice shows for two 60 MB files", async () => {
  expect(await noticeFor(makeFiles(2, 60 * MEGABYTE))).toEqual([
    "Indexing session history…",
  ]);
});

test("the indexing notice shows for more than 100 files", async () => {
  expect(await noticeFor(makeFiles(101, 10))).toEqual([
    "Indexing session history…",
  ]);
});

test("the indexing notice does not show for three small files", async () => {
  expect(await noticeFor(makeFiles(3, 1000))).toEqual([]);
});

test("the indexing notice does not show for 100 small files", async () => {
  expect(await noticeFor(makeFiles(100, 10))).toEqual([]);
});

interface DumpedRow {
  key: string;
  rowid: number;
  offset: number;
  text: string;
}

/** Every row of the index, read straight from the database. */
function dumpRows(cacheFile: string): DumpedRow[] {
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

/** A line is its own text; blank lines and lines starting with `#` have none. */
const lineText = (line: string): string | null =>
  line.trim() === "" || line.startsWith("#") ? null : line;

/** The rows a fresh index of `path` holds. */
async function freshRows(path: string): Promise<DumpedRow[]> {
  const cacheFile = join(scratch, "fresh.sqlite");
  rmSync(cacheFile, { force: true });
  const fresh = openMessageIndex(cacheFile, 1, lineText);
  if (!fresh) throw new Error("index did not open");
  await fresh.refresh([path]);
  return dumpRows(cacheFile);
}

/** Indexes `before`, rewrites the file as `after` (`mtime` seconds, when given), refreshes, and gives the rows beside a fresh index's. */
async function rowsAfterRewrite(
  before: string,
  after: string,
  mtime?: number,
): Promise<{ rows: DumpedRow[]; fresh: DumpedRow[] }> {
  const path = join(scratch, "session.jsonl");
  const cacheFile = join(scratch, "index.sqlite");
  const index = openMessageIndex(cacheFile, 1, lineText);
  if (!index) throw new Error("index did not open");
  writeFileSync(path, before);
  await index.refresh([path]);
  writeFileSync(path, after);
  if (mtime !== undefined) utimesSync(path, mtime, mtime);
  await index.refresh([path]);
  return { rows: dumpRows(cacheFile), fresh: await freshRows(path) };
}

test("a file that shrank is indexed whole again", async () => {
  const { rows, fresh } = await rowsAfterRewrite(
    "alpha\nbravo\ncharlie\n",
    "alpha\nbravo\n",
  );
  expect(rows.map((row) => row.text)).toEqual(["alpha", "bravo"]);
  expect(rows).toEqual(fresh);
});

test("a file that kept its size under a new mtime is indexed whole again", async () => {
  const { rows, fresh } = await rowsAfterRewrite(
    "alpha\nbravo\n",
    "alpha\nbrave\n",
    1_000_000_000,
  );
  expect(rows.map((row) => row.text)).toEqual(["alpha", "brave"]);
  expect(rows).toEqual(fresh);
});

test("a file that grew with a different last searchable message is indexed whole again", async () => {
  const { rows, fresh } = await rowsAfterRewrite(
    "alpha\nbravo\n",
    "alpha\nbrave\ncharlie\n",
  );
  expect(rows.map((row) => row.text)).toEqual(["alpha", "brave", "charlie"]);
  expect(rows).toEqual(fresh);
});

test("a file that ended without a newline and was then completed is indexed whole again", async () => {
  const { rows, fresh } = await rowsAfterRewrite(
    "alpha\nbravo",
    "alpha\nbravo delta\necho\n",
  );
  expect(rows.map((row) => row.text)).toEqual(["alpha", "bravo delta", "echo"]);
  expect(rows).toEqual(fresh);
});

test("a file whose first line was rewritten longer and then grown is indexed whole again", async () => {
  const { rows, fresh } = await rowsAfterRewrite(
    "# title\nalpha\nbravo\n",
    "# a much longer title\nalpha\nbravo\ncharlie\n",
  );
  expect(rows.map((row) => row.text)).toEqual(["alpha", "bravo", "charlie"]);
  expect(rows).toEqual(fresh);
});
