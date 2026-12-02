import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseTerm } from "../../domain/search";
import {
  indexCanAnswer,
  openMessageIndex,
} from "../../shared/cache/message-index";
import { historySeeds } from "../../shared/generated-history";
import { claudeHistory } from "./generated-history";
import { getClaudeJsonlPaths, searchedText } from "./index";

interface DumpedRow {
  path: string;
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
        `SELECT f.path AS path, m.rowid AS rowid, m.line_offset AS offset, m.text AS text
         FROM messages m JOIN message_files f ON f.id = m.rowid / 16777216
         ORDER BY m.rowid`,
      )
      .all();
  } finally {
    db.close();
  }
}

/** The rows a file should have, worked out here from its bytes: `\n` ends a line, and every generated line is ASCII or escaped JSON. */
function expectedRows(path: string): { offset: number; text: string }[] {
  let offset = 0;
  return readFileSync(path, "utf8")
    .split("\n")
    .flatMap((line) => {
      const start = offset;
      offset += Buffer.byteLength(line) + 1;
      const text = searchedText(line);
      return text === null
        ? []
        : [{ offset: start, text: text.replaceAll("\0", "\uFFFD") }];
    });
}

function withScratch(body: (scratch: string) => Promise<void>) {
  return async () => {
    const scratch = mkdtempSync(join(tmpdir(), "claude-index-"));
    try {
      await body(scratch);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  };
}

const record = (content: unknown, type = "user") =>
  `${JSON.stringify({ type, message: { role: type, content } })}\n`;

for (const seed of historySeeds()) {
  test(
    `after a refresh each file's rows are its records' searched strings joined (SEED=${seed})`,
    withScratch(async (scratch) => {
      const cacheFile = join(scratch, "sessions.sqlite");
      const history = claudeHistory(seed);
      try {
        const index = openMessageIndex(cacheFile, 1, searchedText);
        if (!index) throw new Error("index did not open");
        let checked = 0;
        for (const step of history.steps) {
          const state = step();
          const paths = await getClaudeJsonlPaths(history.projectsDir);
          await index.refresh(paths);
          const expected = paths
            .toSorted()
            .flatMap((path) =>
              expectedRows(path).map((row) => ({ path, ...row })),
            );
          checked += expected.length;
          const byPathThenOffset = (a: DumpedRow, b: DumpedRow) =>
            a.path === b.path ? a.offset - b.offset : a.path < b.path ? -1 : 1;
          expect({
            step: state.description,
            rows: dumpRows(cacheFile)
              .sort(byPathThenOffset)
              .map(({ path, offset, text }) => ({ path, offset, text })),
          }).toEqual({
            step: state.description,
            rows: expected,
          });
        }
        expect(checked).toBeGreaterThan(0);
      } finally {
        history.dispose();
      }
    }),
  );
}

test(
  "after an append only that file's rows change",
  withScratch(async (scratch) => {
    const cacheFile = join(scratch, "sessions.sqlite");
    const first = join(scratch, "first.jsonl");
    const second = join(scratch, "second.jsonl");
    writeFileSync(first, record("alpha") + record("bravo"));
    writeFileSync(second, record("charlie"));
    const index = openMessageIndex(cacheFile, 1, searchedText);
    if (!index) throw new Error("index did not open");

    await index.refresh([first, second]);
    const before = dumpRows(cacheFile);
    const rowsOf = (rows: DumpedRow[], path: string) =>
      rows.filter((row) => row.path === path);
    expect(before.map((row) => row.text).sort()).toEqual([
      "alpha",
      "bravo",
      "charlie",
    ]);

    await index.refresh([first, second]);
    expect(dumpRows(cacheFile)).toEqual(before);

    appendFileSync(first, record("delta"));
    await index.refresh([first, second]);
    const after = dumpRows(cacheFile);
    expect(rowsOf(after, second)).toEqual(rowsOf(before, second));
    expect(rowsOf(after, first).map((row) => row.text)).toEqual([
      "alpha",
      "bravo",
      "delta",
    ]);
  }),
);

test(
  "a path no longer given loses its rows",
  withScratch(async (scratch) => {
    const cacheFile = join(scratch, "sessions.sqlite");
    const first = join(scratch, "first.jsonl");
    const second = join(scratch, "second.jsonl");
    writeFileSync(first, record("alpha"));
    writeFileSync(second, record("bravo"));
    const index = openMessageIndex(cacheFile, 1, searchedText);
    if (!index) throw new Error("index did not open");
    await index.refresh([first, second]);
    await index.refresh([second]);
    expect(dumpRows(cacheFile).map((row) => row.path)).toEqual([second]);
    expect([...(index.candidates(parseTerm("alpha"))?.keys() ?? [])]).toEqual([
      second,
    ]);
  }),
);

test(
  "a file indexed under another version is indexed again",
  withScratch(async (scratch) => {
    const cacheFile = join(scratch, "sessions.sqlite");
    const path = join(scratch, "first.jsonl");
    writeFileSync(path, record("alpha"));
    const version1 = openMessageIndex(cacheFile, 1, () => "one");
    const version2 = openMessageIndex(cacheFile, 2, () => "two");
    if (!version1 || !version2) throw new Error("index did not open");
    await version1.refresh([path]);
    expect(dumpRows(cacheFile).map((row) => row.text)).toEqual(["one"]);
    await version2.refresh([path]);
    expect(dumpRows(cacheFile).map((row) => row.text)).toEqual(["two"]);
    expect(version2.candidates(parseTerm("two"))?.get(path)?.version).toBe(2);
  }),
);

test(
  "a file whose records throw while indexing is left unindexed",
  withScratch(async (scratch) => {
    const cacheFile = join(scratch, "sessions.sqlite");
    const good = join(scratch, "good.jsonl");
    const bad = join(scratch, "bad.jsonl");
    writeFileSync(good, record("alpha"));
    writeFileSync(bad, record("alpha") + record("explode"));
    const index = openMessageIndex(cacheFile, 1, (line) => {
      if (line.includes("explode")) throw new Error("bad record");
      return searchedText(line);
    });
    if (!index) throw new Error("index did not open");
    await index.refresh([good, bad]);
    expect([...(index.candidates(parseTerm("alpha"))?.keys() ?? [])]).toEqual([
      good,
    ]);
  }),
);

test(
  "candidates give each file's stamp and the offsets of its matching rows in file order",
  withScratch(async (scratch) => {
    const cacheFile = join(scratch, "sessions.sqlite");
    const first = join(scratch, "first.jsonl");
    const second = join(scratch, "second.jsonl");
    const lines = [
      record("one Needle"),
      record("two"),
      record([{ type: "text", text: "three NEEDLE" }]),
      record("  \u00e9needle  "),
    ];
    writeFileSync(first, lines.join(""));
    writeFileSync(second, record("nothing here"));
    const index = openMessageIndex(cacheFile, 7, searchedText);
    if (!index) throw new Error("index did not open");
    await index.refresh([first, second]);

    const offsetOf = (i: number) =>
      Buffer.byteLength(lines.slice(0, i).join(""));
    const candidates = index.candidates(parseTerm("needle"));
    expect([...(candidates?.keys() ?? [])].sort()).toEqual([first, second]);
    expect(candidates?.get(first)?.offsets).toEqual([
      offsetOf(0),
      offsetOf(2),
      offsetOf(3),
    ]);
    expect(candidates?.get(first)?.size).toBe(
      Buffer.byteLength(lines.join("")),
    );
    expect(candidates?.get(first)?.version).toBe(7);
    expect(candidates?.get(second)?.offsets).toEqual([]);
  }),
);

test(
  "candidates read %, _ and backslash as themselves and ignore case",
  withScratch(async (scratch) => {
    const cacheFile = join(scratch, "sessions.sqlite");
    const path = join(scratch, "first.jsonl");
    const texts = [
      "100% sure",
      "snake_case",
      "a\\b path",
      "1000 sure",
      "snakeXcase",
    ];
    writeFileSync(path, texts.map((text) => record(text)).join(""));
    const index = openMessageIndex(cacheFile, 1, searchedText);
    if (!index) throw new Error("index did not open");
    await index.refresh([path]);

    const rowTexts = dumpRows(cacheFile).map((row) => row.text);
    const found = (term: string) =>
      (index.candidates(parseTerm(term))?.get(path)?.offsets ?? []).map(
        (offset) =>
          rowTexts[
            dumpRows(cacheFile).findIndex((row) => row.offset === offset)
          ],
      );
    expect(found("0% su")).toEqual(["100% sure"]);
    expect(found("SNAKE_CASE")).toEqual(["snake_case"]);
    expect(found("a\\b p")).toEqual(["a\\b path"]);
    expect(found("\\bSURE")).toEqual(["100% sure", "1000 sure"]);
  }),
);

test(
  "NUL in a record is stored as U+FFFD, so text after it can be found",
  withScratch(async (scratch) => {
    const cacheFile = join(scratch, "sessions.sqlite");
    const path = join(scratch, "first.jsonl");
    writeFileSync(path, record("before\u0000after"));
    const index = openMessageIndex(cacheFile, 1, searchedText);
    if (!index) throw new Error("index did not open");
    await index.refresh([path]);
    expect(dumpRows(cacheFile).map((row) => row.text)).toEqual([
      "before\uFFFDafter",
    ]);
    expect(index.candidates(parseTerm("after"))?.get(path)?.offsets).toEqual([
      0,
    ]);
  }),
);

test("only terms of ASCII characters are answered by the index", () => {
  expect(indexCanAnswer(parseTerm("\\bhello_world\\b"))).toBe(true);
  expect(indexCanAnswer(parseTerm("caf\u00e9"))).toBe(false);
  expect(indexCanAnswer(parseTerm("\u212a"))).toBe(false);
});

test("an index whose database cannot be used is not opened", () => {
  const scratch = mkdtempSync(join(tmpdir(), "claude-index-"));
  try {
    writeFileSync(join(scratch, "file"), "");
    expect(
      openMessageIndex(join(scratch, "file", "inside"), 1, () => null),
    ).toBeNull();
    mkdirSync(join(scratch, "dir"));
    expect(openMessageIndex(join(scratch, "dir"), 1, () => null)).toBeNull();
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
