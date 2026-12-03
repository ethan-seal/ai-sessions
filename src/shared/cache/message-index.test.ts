import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import {
  appendFileSync,
  mkdtempSync,
  rmSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  openKeyedIndex,
  openMessageIndex,
  refreshIndex,
  type TextOf,
} from "./message-index";
import { type DumpedRow, dumpRows } from "./message-index-fixture";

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

/** `lineText` that records the lines it is given. */
function recording(): { textOf: TextOf; lines: string[] } {
  const lines: string[] = [];
  return {
    lines,
    textOf: (line) => {
      lines.push(line);
      return lineText(line);
    },
  };
}

/** `count` lines `line 1` … `line <count>`, each ended by a newline. */
const numbered = (count: number, first = 1) =>
  Array.from({ length: count }, (_, i) => `line ${first + i}\n`).join("");

test("a file that grew is read from its last row's line only", async () => {
  const path = join(scratch, "session.jsonl");
  const cacheFile = join(scratch, "index.sqlite");
  const { textOf, lines } = recording();
  const index = openMessageIndex(cacheFile, 1, textOf);
  if (!index) throw new Error("index did not open");
  writeFileSync(path, numbered(50));
  await index.refresh([path]);

  lines.length = 0;
  appendFileSync(path, numbered(2, 51));
  await index.refresh([path]);
  expect(lines.filter((line) => line !== "")).toEqual([
    "line 50",
    "line 51",
    "line 52",
  ]);
  const rows = dumpRows(cacheFile);
  expect(rows).toHaveLength(52);
  expect(rows).toEqual(await freshRows(path));
});

test("a file whose last row's line holds a NUL is read from that line only", async () => {
  const path = join(scratch, "session.jsonl");
  const cacheFile = join(scratch, "index.sqlite");
  const { textOf, lines } = recording();
  const index = openMessageIndex(cacheFile, 1, textOf);
  if (!index) throw new Error("index did not open");
  writeFileSync(path, `${numbered(5)}nul\0line\n`);
  await index.refresh([path]);

  lines.length = 0;
  appendFileSync(path, "after\n");
  await index.refresh([path]);
  expect(lines.filter((line) => line !== "")).toEqual(["nul\0line", "after"]);
  const rows = dumpRows(cacheFile);
  expect(rows.map((row) => row.text)).toEqual([
    "line 1",
    "line 2",
    "line 3",
    "line 4",
    "line 5",
    "nul\uFFFDline",
    "after",
  ]);
  expect(rows).toEqual(await freshRows(path));
});

test("a file indexed with no rows is indexed whole when it grows", async () => {
  const path = join(scratch, "session.jsonl");
  const cacheFile = join(scratch, "index.sqlite");
  const { textOf, lines } = recording();
  const index = openMessageIndex(cacheFile, 1, textOf);
  if (!index) throw new Error("index did not open");
  writeFileSync(path, "# one\n# two\n");
  await index.refresh([path]);
  expect(dumpRows(cacheFile)).toEqual([]);

  lines.length = 0;
  appendFileSync(path, "alpha\n");
  await index.refresh([path]);
  expect(lines.filter((line) => line !== "")).toEqual([
    "# one",
    "# two",
    "alpha",
  ]);
  expect(dumpRows(cacheFile)).toEqual(await freshRows(path));
});

test("extend writes nothing when the file was refreshed after its tail was read", async () => {
  const path = join(scratch, "session.jsonl");
  const cacheFile = join(scratch, "index.sqlite");
  const keyed = openKeyedIndex(cacheFile, 1);
  const index = openMessageIndex(cacheFile, 1, lineText);
  if (!keyed || !index) throw new Error("index did not open");
  writeFileSync(path, numbered(3));
  await index.refresh([path]);
  const tail = keyed.tail(path);
  if (!tail) throw new Error("no tail");
  expect(tail).toMatchObject({ place: 2, locator: 14, text: "line 3" });

  appendFileSync(path, numbered(1, 4));
  await index.refresh([path]);
  const refreshed = dumpRows(cacheFile);
  keyed.extend(path, tail, "0:0", [
    { text: "intruder", locator: tail.locator },
  ]);
  expect(dumpRows(cacheFile)).toEqual(refreshed);
  expect(refreshed).toEqual(await freshRows(path));
  expect(keyed.tail(path)?.stamp).not.toBe("0:0");
});

test("a file rewritten no larger than the size its tail was read with is indexed whole", async () => {
  const path = join(scratch, "session.jsonl");
  const cacheFile = join(scratch, "index.sqlite");
  const keyed = openKeyedIndex(cacheFile, 1);
  const index = openMessageIndex(cacheFile, 1, lineText);
  if (!keyed || !index) throw new Error("index did not open");
  writeFileSync(path, "alpha\nbravo\n");
  await index.refresh([path]);
  appendFileSync(path, "charlie\n");

  // After `refreshIndex` stats the grown file and reads its tail, the file is replaced by one of the tail's size.
  const rewriting = {
    ...keyed,
    tail: (key: string) => {
      const tail = keyed.tail(key);
      writeFileSync(path, "ALPHA\nbravo\n");
      return tail;
    },
  };
  await refreshIndex(rewriting, [path], 1, lineText);
  const rows = dumpRows(cacheFile);
  expect(rows.map((row) => row.text)).toEqual(["ALPHA", "bravo"]);
  expect(rows).toEqual(await freshRows(path));
});

test("a file whose appended line makes textOf throw is left unindexed", async () => {
  const path = join(scratch, "session.jsonl");
  const cacheFile = join(scratch, "index.sqlite");
  const index = openMessageIndex(cacheFile, 1, (line) => {
    if (line === "explode") throw new Error("bad record");
    return lineText(line);
  });
  if (!index) throw new Error("index did not open");
  writeFileSync(path, numbered(3));
  await index.refresh([path]);
  expect(dumpRows(cacheFile)).toHaveLength(3);

  appendFileSync(path, "explode\n");
  await index.refresh([path]);
  expect(dumpRows(cacheFile)).toEqual([]);
});

test("a file whose last row's line makes textOf throw is indexed whole again", async () => {
  const path = join(scratch, "session.jsonl");
  const cacheFile = join(scratch, "index.sqlite");
  let explode = false;
  const lines: string[] = [];
  const index = openMessageIndex(cacheFile, 1, (line) => {
    lines.push(line);
    if (explode && line === "line 3") throw new Error("bad record");
    return lineText(line);
  });
  if (!index) throw new Error("index did not open");
  writeFileSync(path, numbered(3));
  await index.refresh([path]);

  explode = true;
  lines.length = 0;
  appendFileSync(path, numbered(1, 4));
  await index.refresh([path]);
  // The extension stops at the throwing line, and the whole file is tried after it.
  expect(lines.filter((line) => line !== "")).toEqual([
    "line 3",
    "line 1",
    "line 2",
    "line 3",
  ]);
  expect(dumpRows(cacheFile)).toEqual([]);
});

test("an appended line that starts with a byte order mark is indexed as a fresh index does", async () => {
  const path = join(scratch, "session.jsonl");
  const cacheFile = join(scratch, "index.sqlite");
  const index = openMessageIndex(cacheFile, 1, lineText);
  if (!index) throw new Error("index did not open");
  writeFileSync(path, numbered(2));
  await index.refresh([path]);

  appendFileSync(path, "\uFEFFline 3\nline 4\n");
  await index.refresh([path]);
  const rows = dumpRows(cacheFile);
  expect(rows.map((row) => row.text)).toEqual([
    "line 1",
    "line 2",
    "\uFEFFline 3",
    "line 4",
  ]);
  expect(rows).toEqual(await freshRows(path));
});

test("a file deleted after its stat leaves the other files refreshed", async () => {
  const doomed = join(scratch, "doomed.jsonl");
  const grown = join(scratch, "grown.jsonl");
  const cacheFile = join(scratch, "index.sqlite");
  const keyed = openKeyedIndex(cacheFile, 1);
  const index = openMessageIndex(cacheFile, 1, lineText);
  if (!keyed || !index) throw new Error("index did not open");
  writeFileSync(doomed, numbered(2));
  writeFileSync(grown, numbered(2));
  await index.refresh([doomed, grown]);
  const before = dumpRows(cacheFile).filter((row) => row.key === doomed);
  appendFileSync(doomed, numbered(1, 3));
  appendFileSync(grown, numbered(1, 3));

  const deleting = {
    ...keyed,
    tail: (key: string) => {
      const tail = keyed.tail(key);
      if (key === doomed) rmSync(doomed);
      return tail;
    },
  };
  await refreshIndex(deleting, [doomed, grown], 1, lineText);
  const rows = dumpRows(cacheFile);
  expect(rows.filter((row) => row.key === doomed)).toEqual(before);
  expect(
    rows.filter((row) => row.key === grown).map((row) => row.text),
  ).toEqual(["line 1", "line 2", "line 3"]);
});
