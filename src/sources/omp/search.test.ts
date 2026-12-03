import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseTerm } from "../../domain/search";
import {
  type MessageIndex,
  openMessageIndex,
} from "../../shared/cache/message-index";
import { dumpRows } from "../../shared/cache/message-index-fixture";
import type { SummaryStore } from "../../shared/cache/summary-store";
import { historySeeds } from "../../shared/generated-history";
import { ompHistory } from "./generated-history";
import {
  createOmpSource,
  MESSAGE_INDEX_VERSION,
  ompSearchedText,
  parseOmpFile,
  searchOmpSessions,
} from "./index";

/** A store that parses every file, so that searching depends on nothing but the files and the index. */
const scanStore: SummaryStore = {
  summary: parseOmpFile,
  prune: () => {},
};

function openIndex(cacheFile: string): MessageIndex {
  const index = openMessageIndex(
    cacheFile,
    MESSAGE_INDEX_VERSION,
    ompSearchedText,
  );
  if (!index) throw new Error("index did not open");
  return index;
}

/** An index that serves what it holds, as one does when a file changes after the refresh that built its rows. */
function withoutRefresh(index: MessageIndex): MessageIndex {
  return {
    refresh: async () => {},
    candidates: (term) => index.candidates(term),
  };
}

function viaIndex(sessionsDir: string, term: string, index: MessageIndex) {
  return searchOmpSessions(sessionsDir, parseTerm(term), scanStore, index);
}

function viaScan(sessionsDir: string, term: string) {
  return searchOmpSessions(sessionsDir, parseTerm(term), scanStore, null);
}

function withScratch(body: (scratch: string) => Promise<void>) {
  return async () => {
    const scratch = mkdtempSync(join(tmpdir(), "omp-search-"));
    try {
      await body(scratch);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  };
}

const jsonl = (records: readonly unknown[]) =>
  `${records.map((record) => JSON.stringify(record)).join("\n")}\n`;

const sessionRecord = (id: string) => ({
  type: "session",
  id,
  timestamp: "2026-01-01T00:00:00.000Z",
  cwd: "/work/x",
});

const userRecord = (content: unknown) => ({
  type: "message",
  timestamp: "2026-01-01T00:00:01.000Z",
  message: { role: "user", content },
});

/** The records of a session `id` whose first message holds `word`. */
function sessionFile(id: string, word: string): string {
  return jsonl([sessionRecord(id), userRecord([{ type: "text", text: word }])]);
}

/** A sessions directory of one project, with a session file per entry of `files`. */
function writeProject(scratch: string, files: Record<string, string>) {
  const sessionsDir = join(scratch, "sessions");
  const folder = join(sessionsDir, "-x");
  mkdirSync(folder, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(folder, `${name}.jsonl`), content);
  }
  return {
    sessionsDir,
    paths: Object.keys(files).map((name) => join(folder, `${name}.jsonl`)),
    pathOf: (name: string) => join(folder, `${name}.jsonl`),
  };
}

const ids = (results: { session: { id: string } }[]) =>
  results.map((result) => result.session.id);

/** Terms that hit generated records in the ways that need care: escapes, quotes, the text after a NUL, and none. */
const FIXED_TERMS = [
  "%",
  "_",
  '"',
  "'",
  'say "quoted"',
  "back\\slash",
  "a_b",
  "100%",
  "src/shared",
  "../relative",
  "\\balpha",
  "file\\b",
  "\\bdelta\\b",
  "byte",
  "nul",
  "nul\u0000byte",
  "\u0000",
  "bash",
  "null",
  "{}",
  '"path":',
  '"path": ',
  "e",
  "zzzzqq",
];

/** A seeded source of numbers in [0, 1). */
function randoms(seed: number): () => number {
  let state = Math.imul(seed + 1, 2654435761) >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

/** Substrings, in mixed case and sometimes between `\b`, of the text the generated files hold. */
function substringTerms(
  sessionsDir: string,
  random: () => number,
  count: number,
): string[] {
  const texts = readdirSync(sessionsDir, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".jsonl"))
    .flatMap((name) =>
      readFileSync(join(sessionsDir, name), "utf8")
        .split("\n")
        .flatMap((line) => ompSearchedText(line)?.split("\n") ?? []),
    )
    .filter((text) => text.length > 0);
  if (texts.length === 0) return [];
  return Array.from({ length: count }, () => {
    const text = texts[Math.floor(random() * texts.length)] ?? "";
    const length = 1 + Math.floor(random() * 12);
    const start = Math.floor(random() * Math.max(1, text.length - length + 1));
    const mixed = [...text.slice(start, start + length)]
      .map((char, i) => (i % 2 === 0 ? char.toUpperCase() : char))
      .join("");
    const boundaries = Math.floor(random() * 4);
    return `${boundaries & 1 ? "\\b" : ""}${mixed}${boundaries & 2 ? "\\b" : ""}`;
  });
}

// Each history is searched with dozens of terms at every step, so fewer histories are run than elsewhere,
// and each is given a timeout that a loaded machine still meets.
const SEEDED_SEARCH_TIMEOUT_MS = 60_000;
for (const seed of historySeeds().slice(0, 6)) {
  test(
    `index search equals scan search after every step (SEED=${seed})`,
    withScratch(async (scratch) => {
      const history = ompHistory(seed);
      try {
        const index = openIndex(join(scratch, "omp.sqlite"));
        const random = randoms(seed);
        let found = 0;
        for (const step of history.steps) {
          const state = step();
          const terms = [
            ...FIXED_TERMS,
            ...state.words.map((planted) => planted.word.toUpperCase()),
            ...substringTerms(history.sessionsDir, random, 8),
          ];
          for (const term of terms) {
            const expected = await viaScan(history.sessionsDir, term);
            found += expected.length;
            expect({
              step: state.description,
              term,
              results: await viaIndex(history.sessionsDir, term, index),
            }).toEqual({
              step: state.description,
              term,
              results: expected,
            });
          }
        }
        expect(found).toBeGreaterThan(0);
      } finally {
        history.dispose();
      }
    }),
    SEEDED_SEARCH_TIMEOUT_MS,
  );
}

test("the indexed text of every record kind is pinned; changing it needs a new version", () => {
  const lines = [
    { type: "title", title: "A title" },
    sessionRecord("s1"),
    { type: "model_change", model: "m" },
    { type: "custom", customType: "x", data: { reminder: "hidden" } },
    { type: "custom_message", customType: "x", content: "hidden" },
    {
      type: "message",
      message: { role: "developer", content: "hidden" },
    },
    userRecord("What's up\nsecond"),
    userRecord([
      { type: "text", text: "a" },
      { type: "image" },
      { type: "text", text: "b" },
    ]),
    {
      type: "message",
      message: {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "hidden" },
          { type: "text", text: "reply" },
          {
            type: "toolCall",
            id: "t1",
            name: "read",
            arguments: { path: "a b/c.ts", n: 1 },
          },
          { type: "toolCall", id: "t2", name: "no_arguments" },
          { type: "toolCall", id: "t3", name: "empty", arguments: {} },
        ],
      },
    },
    {
      type: "message",
      message: {
        role: "toolResult",
        toolName: "read",
        content: [{ type: "text", text: "result" }],
      },
    },
    {
      type: "message",
      message: { role: "bashExecution", command: "ls -la", output: "out\n" },
    },
    {
      type: "message",
      message: {
        role: "assistant",
        content: [{ type: "thinking", thinking: "hidden" }],
      },
    },
    userRecord("x\u0000y"),
  ].map((record) => JSON.stringify(record));

  expect({
    version: MESSAGE_INDEX_VERSION,
    texts: [...lines, "not json", ""].map(ompSearchedText),
  }).toEqual({
    version: 1,
    texts: [
      null,
      null,
      null,
      null,
      null,
      null,
      "What's up\nsecond",
      "a\nb",
      'reply\n{"path":"a b/c.ts","n":1}\n{}',
      "result",
      "ls -la\nout",
      null,
      "x\u0000y",
      null,
      null,
    ],
  });
});

test(
  "a file whose stamp is current is answered from its rows",
  withScratch(async (scratch) => {
    const { sessionsDir, pathOf } = writeProject(scratch, {
      s1: sessionFile("s1", "zebra"),
    });
    const cacheFile = join(scratch, "omp.sqlite");
    const index = openIndex(cacheFile);
    expect(ids(await viaIndex(sessionsDir, "zebra", index))).toEqual(["s1"]);

    const db = new Database(cacheFile);
    db.run("UPDATE messages SET text = 'nothing'");
    db.close();
    expect(await viaIndex(sessionsDir, "zebra", withoutRefresh(index))).toEqual(
      [],
    );
    // The scan finds it, so only the rows hid it.
    expect(ids(await viaScan(sessionsDir, "zebra"))).toEqual(["s1"]);
    expect(readFileSync(pathOf("s1"), "utf8")).toContain("zebra");
  }),
);

test(
  "a file appended after the refresh gives the scan's result",
  withScratch(async (scratch) => {
    const { sessionsDir, paths, pathOf } = writeProject(scratch, {
      s1: sessionFile("s1", "zebra"),
      s2: sessionFile("s2", "other"),
    });
    const index = openIndex(join(scratch, "omp.sqlite"));
    await index.refresh(paths);

    appendFileSync(
      pathOf("s1"),
      jsonl([userRecord([{ type: "text", text: "yak" }])]),
    );
    const stale = withoutRefresh(index);
    expect(ids(await viaIndex(sessionsDir, "yak", stale))).toEqual(["s1"]);
    expect(ids(await viaIndex(sessionsDir, "zebra", stale))).toEqual(["s1"]);
    expect(ids(await viaIndex(sessionsDir, "other", stale))).toEqual(["s2"]);
  }),
);

test(
  "a file rewritten after the refresh gives the scan's result",
  withScratch(async (scratch) => {
    const { sessionsDir, paths, pathOf } = writeProject(scratch, {
      s1: sessionFile("s1", "zebra"),
    });
    const index = openIndex(join(scratch, "omp.sqlite"));
    await index.refresh(paths);

    writeFileSync(pathOf("s1"), sessionFile("s1", "zibra"));
    const later = new Date(Date.now() + 10_000);
    utimesSync(pathOf("s1"), later, later);
    const stale = withoutRefresh(index);
    expect(await viaIndex(sessionsDir, "zebra", stale)).toEqual([]);
    expect(ids(await viaIndex(sessionsDir, "zibra", stale))).toEqual(["s1"]);
  }),
);

test(
  "rows built under another version give the scan's result",
  withScratch(async (scratch) => {
    const { sessionsDir, paths } = writeProject(scratch, {
      s1: sessionFile("s1", "zebra"),
    });
    const cacheFile = join(scratch, "omp.sqlite");
    const index = openIndex(cacheFile);
    await index.refresh(paths);

    const db = new Database(cacheFile);
    db.run("UPDATE message_files SET version = version + 1");
    db.run("UPDATE messages SET text = 'nothing'");
    db.close();
    expect(
      ids(await viaIndex(sessionsDir, "zebra", withoutRefresh(index))),
    ).toEqual(["s1"]);
  }),
);

test(
  "a term with a non-ASCII character is scanned, whatever the rows say",
  withScratch(async (scratch) => {
    const { sessionsDir } = writeProject(scratch, {
      s1: sessionFile("s1", "na\u00efve caf\u00e9"),
      s2: sessionFile("s2", "plain"),
    });
    const cacheFile = join(scratch, "omp.sqlite");
    const index = openIndex(cacheFile);
    expect(ids(await viaIndex(sessionsDir, "plain", index))).toEqual(["s2"]);

    const db = new Database(cacheFile);
    db.run("UPDATE messages SET text = 'nothing'");
    db.close();
    for (const term of ["caf\u00e9", "CAF\u00c9", "\\bna\u00efve"]) {
      expect(ids(await viaIndex(sessionsDir, term, index))).toEqual(["s1"]);
      expect(await viaIndex(sessionsDir, term, index)).toEqual(
        await viaScan(sessionsDir, term),
      );
    }
  }),
);

test(
  "text after a NUL is found through the index",
  withScratch(async (scratch) => {
    const { sessionsDir } = writeProject(scratch, {
      s1: sessionFile("s1", "before\u0000after"),
    });
    const index = openIndex(join(scratch, "omp.sqlite"));
    expect(ids(await viaIndex(sessionsDir, "after", index))).toEqual(["s1"]);
    expect(await viaIndex(sessionsDir, "after", index)).toEqual(
      await viaScan(sessionsDir, "after"),
    );
  }),
);

test(
  "a cache that cannot be a database gives the scan's result",
  withScratch(async (scratch) => {
    const { sessionsDir } = writeProject(scratch, {
      s1: sessionFile("s1", "zebra"),
      s2: sessionFile("s2", "Zebra crossing"),
    });
    const notDatabase = join(scratch, "not-a-database");
    writeFileSync(
      notDatabase,
      "this is not a sqlite file, but long enough\n".repeat(50),
    );
    for (const cacheFile of [scratch, notDatabase]) {
      const source = createOmpSource(sessionsDir, cacheFile);
      expect(await source.search(parseTerm("zebra"))).toEqual(
        await viaScan(sessionsDir, "zebra"),
      );
    }
  }),
);

test(
  "searching through the source keeps results in file order and finds every match",
  withScratch(async (scratch) => {
    const { sessionsDir } = writeProject(scratch, {
      s1: sessionFile("s1", "zebra"),
      s2: sessionFile("s2", "nothing"),
      s3: sessionFile("s3", "ZEBRA"),
    });
    const source = createOmpSource(sessionsDir, join(scratch, "omp.sqlite"));
    const expected = await viaScan(sessionsDir, "zebra");
    expect(ids(expected).length).toBe(2);
    expect(await source.search(parseTerm("zebra"))).toEqual(expected);
    // The second search is answered from the rows.
    expect(await source.search(parseTerm("zebra"))).toEqual(expected);
  }),
);

/** The rows a fresh index of `path` holds. */
async function freshRows(scratch: string, path: string) {
  const cacheFile = join(scratch, "fresh.sqlite");
  rmSync(cacheFile, { force: true });
  await openIndex(cacheFile).refresh([path]);
  return dumpRows(cacheFile);
}

test(
  "a title rewritten at the same size and then appended to is read from the last row on",
  withScratch(async (scratch) => {
    const path = join(scratch, "session.jsonl");
    const cacheFile = join(scratch, "omp.sqlite");
    const read: string[] = [];
    const index = openMessageIndex(cacheFile, MESSAGE_INDEX_VERSION, (line) => {
      read.push(line);
      return ompSearchedText(line);
    });
    if (!index) throw new Error("index did not open");
    const title = (text: string) => ({ type: "title", title: text });
    const first = userRecord("alpha");
    const second = userRecord("bravo");
    writeFileSync(path, jsonl([title("Old"), sessionRecord("s1"), first]));
    await index.refresh([path]);

    writeFileSync(path, jsonl([title("New"), sessionRecord("s1"), first]));
    appendFileSync(path, jsonl([second]));
    read.length = 0;
    await index.refresh([path]);
    expect(read.filter((line) => line !== "")).toEqual([
      JSON.stringify(first),
      JSON.stringify(second),
    ]);
    const rows = dumpRows(cacheFile);
    expect(rows.map((row) => row.text)).toEqual(["alpha", "bravo"]);
    expect(rows).toEqual(await freshRows(scratch, path));
  }),
);

test(
  "a title rewritten at a new size and then appended to is indexed whole",
  withScratch(async (scratch) => {
    const path = join(scratch, "session.jsonl");
    const cacheFile = join(scratch, "omp.sqlite");
    const read: string[] = [];
    const index = openMessageIndex(cacheFile, MESSAGE_INDEX_VERSION, (line) => {
      read.push(line);
      return ompSearchedText(line);
    });
    if (!index) throw new Error("index did not open");
    const title = (text: string) => ({ type: "title", title: text });
    const first = userRecord("alpha");
    const second = userRecord("bravo");
    writeFileSync(path, jsonl([title("Old"), sessionRecord("s1"), first]));
    await index.refresh([path]);

    writeFileSync(
      path,
      jsonl([title("A much longer title"), sessionRecord("s1"), first, second]),
    );
    read.length = 0;
    await index.refresh([path]);
    // Every line is read: the file is indexed whole.
    expect(read).toEqual(
      expect.arrayContaining(readFileSync(path, "utf8").trimEnd().split("\n")),
    );
    const rows = dumpRows(cacheFile);
    expect(rows.map((row) => row.text)).toEqual(["alpha", "bravo"]);
    expect(rows).toEqual(await freshRows(scratch, path));
  }),
);
