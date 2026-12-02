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
import type { SummaryStore } from "../../shared/cache/summary-store";
import { historySeeds } from "../../shared/generated-history";
import { claudeHistory } from "./generated-history";
import {
  createClaudeSource,
  getClaudeJsonlPaths,
  MESSAGE_INDEX_VERSION,
  parseClaudeSession,
  searchClaudeSessions,
  searchedText,
} from "./index";

/** A store that parses every file, so that searching depends on nothing but the files and the index. */
const scanStore: SummaryStore = {
  summary: parseClaudeSession,
  prune: () => {},
};

function openIndex(cacheFile: string): MessageIndex {
  const index = openMessageIndex(
    cacheFile,
    MESSAGE_INDEX_VERSION,
    searchedText,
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

function viaIndex(projectsDir: string, term: string, index: MessageIndex) {
  return searchClaudeSessions(projectsDir, parseTerm(term), scanStore, index);
}

function viaScan(projectsDir: string, term: string) {
  return searchClaudeSessions(projectsDir, parseTerm(term), scanStore, null);
}

function withScratch(body: (scratch: string) => Promise<void>) {
  return async () => {
    const scratch = mkdtempSync(join(tmpdir(), "claude-search-"));
    try {
      await body(scratch);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  };
}

/** A projects directory of one folder, with a session file per entry of `files`. */
function writeProject(scratch: string, files: Record<string, string>) {
  const projectsDir = join(scratch, "projects");
  const folder = join(projectsDir, "-x");
  mkdirSync(folder, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(folder, `${name}.jsonl`), content);
  }
  return {
    projectsDir,
    pathOf: (name: string) => join(folder, `${name}.jsonl`),
  };
}

function userRecord(sessionId: string, content: unknown): string {
  return `${JSON.stringify({
    type: "user",
    sessionId,
    timestamp: "2026-01-01T00:00:00.000Z",
    message: { role: "user", content },
  })}\n`;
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
  "\\bfirst",
  "line\\b",
  "\\bdelta\\b",
  "byte",
  "nul",
  "bash",
  "null",
  "{}",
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
  projectsDir: string,
  random: () => number,
  count: number,
): string[] {
  const texts = readdirSync(projectsDir, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".jsonl"))
    .flatMap((name) =>
      readFileSync(join(projectsDir, name), "utf8")
        .split("\n")
        .flatMap((line) => searchedText(line)?.split("\n") ?? []),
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
// and each is given a timeout that a loaded machine still meets (about 2 s alone).
const SEEDED_SEARCH_TIMEOUT_MS = 60_000;
for (const seed of historySeeds().slice(0, 6)) {
  test(
    `index search equals scan search after every step (SEED=${seed})`,
    withScratch(async (scratch) => {
      const history = claudeHistory(seed);
      try {
        const index = openIndex(join(scratch, "sessions.sqlite"));
        const random = randoms(seed);
        let found = 0;
        for (const step of history.steps) {
          const state = step();
          const terms = [
            ...FIXED_TERMS,
            ...state.words.map((planted) => planted.word.toUpperCase()),
            ...substringTerms(history.projectsDir, random, 8),
          ];
          for (const term of terms) {
            const expected = await viaScan(history.projectsDir, term);
            found += expected.length;
            expect({
              step: state.description,
              term,
              results: await viaIndex(history.projectsDir, term, index),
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

test(
  "a file whose stamp is current is answered from its rows",
  withScratch(async (scratch) => {
    const { projectsDir, pathOf } = writeProject(scratch, {
      s1: userRecord("s1", "zebra"),
    });
    const cacheFile = join(scratch, "sessions.sqlite");
    const index = openIndex(cacheFile);
    expect(ids(await viaIndex(projectsDir, "zebra", index))).toEqual(["s1"]);

    const db = new Database(cacheFile);
    db.run("UPDATE messages SET text = 'nothing'");
    db.close();
    expect(await viaIndex(projectsDir, "zebra", withoutRefresh(index))).toEqual(
      [],
    );
    // The scan finds it, so only the rows hid it.
    expect(ids(await viaScan(projectsDir, "zebra"))).toEqual(["s1"]);
    expect(readFileSync(pathOf("s1"), "utf8")).toContain("zebra");
  }),
);

test(
  "a file appended after the refresh gives the scan's result",
  withScratch(async (scratch) => {
    const { projectsDir, pathOf } = writeProject(scratch, {
      s1: userRecord("s1", "zebra"),
      s2: userRecord("s2", "other"),
    });
    const index = openIndex(join(scratch, "sessions.sqlite"));
    await index.refresh(await getClaudeJsonlPaths(projectsDir));

    appendFileSync(pathOf("s1"), userRecord("s1", "yak"));
    const stale = withoutRefresh(index);
    expect(ids(await viaIndex(projectsDir, "yak", stale))).toEqual(["s1"]);
    expect(ids(await viaIndex(projectsDir, "zebra", stale))).toEqual(["s1"]);
    expect(ids(await viaIndex(projectsDir, "other", stale))).toEqual(["s2"]);
  }),
);

test(
  "a file appended while the search's own refresh reads it gives the scan's result",
  withScratch(async (scratch) => {
    const { projectsDir, pathOf } = writeProject(scratch, {
      s1: userRecord("s1", "zebra"),
      s2: userRecord("s2", "other"),
    });
    // The refresh reads a file's bytes, then asks for the text of each line: the file grows in between.
    let appended = false;
    const index = openMessageIndex(
      join(scratch, "sessions.sqlite"),
      MESSAGE_INDEX_VERSION,
      (line) => {
        if (!appended) {
          appended = true;
          appendFileSync(pathOf("s1"), userRecord("s1", "yak"));
        }
        return searchedText(line);
      },
    );
    if (!index) throw new Error("index did not open");

    expect(ids(await viaIndex(projectsDir, "yak", index))).toEqual(["s1"]);
    expect(appended).toBe(true);
    expect(ids(await viaIndex(projectsDir, "zebra", index))).toEqual(["s1"]);
    expect(ids(await viaIndex(projectsDir, "other", index))).toEqual(["s2"]);
  }),
);

test(
  "a file rewritten after the refresh gives the scan's result",
  withScratch(async (scratch) => {
    const { projectsDir, pathOf } = writeProject(scratch, {
      s1: userRecord("s1", "zebra"),
    });
    const index = openIndex(join(scratch, "sessions.sqlite"));
    await index.refresh(await getClaudeJsonlPaths(projectsDir));

    writeFileSync(pathOf("s1"), userRecord("s1", "zibra"));
    const later = new Date(Date.now() + 10_000);
    utimesSync(pathOf("s1"), later, later);
    const stale = withoutRefresh(index);
    expect(await viaIndex(projectsDir, "zebra", stale)).toEqual([]);
    expect(ids(await viaIndex(projectsDir, "zibra", stale))).toEqual(["s1"]);
  }),
);

test(
  "rows written by a slower refresh, from an older read of the file, give the scan's result",
  withScratch(async (scratch) => {
    const { projectsDir, pathOf } = writeProject(scratch, {
      s1: userRecord("s1", "zebra"),
    });
    const cacheFile = join(scratch, "sessions.sqlite");
    const index = openIndex(cacheFile);
    const paths = await getClaudeJsonlPaths(projectsDir);
    await index.refresh(paths);

    const db = new Database(cacheFile);
    const olderFiles = db
      .query<
        {
          id: number;
          path: string;
          size: number;
          mtime_ns: string;
          version: number;
        },
        []
      >("SELECT id, path, size, mtime_ns, version FROM message_files")
      .all();
    const olderRows = db
      .query<{ rowid: number; text: string; line_offset: number }, []>(
        "SELECT rowid, text, line_offset FROM messages",
      )
      .all();

    appendFileSync(pathOf("s1"), userRecord("s1", "yak"));
    await index.refresh(paths);
    // The slower refresh finishes last and replaces the newer rows with its own.
    db.run("DELETE FROM messages");
    db.run("DELETE FROM message_files");
    for (const file of olderFiles) {
      db.query(
        "INSERT INTO message_files (id, path, size, mtime_ns, version) VALUES (?, ?, ?, ?, ?)",
      ).run(file.id, file.path, file.size, file.mtime_ns, file.version);
    }
    for (const row of olderRows) {
      db.query(
        "INSERT INTO messages (rowid, text, line_offset) VALUES (?, ?, ?)",
      ).run(row.rowid, row.text, row.line_offset);
    }
    db.close();

    const stale = withoutRefresh(index);
    expect(ids(await viaIndex(projectsDir, "yak", stale))).toEqual(["s1"]);
    expect(ids(await viaIndex(projectsDir, "zebra", stale))).toEqual(["s1"]);
  }),
);

test(
  "rows built under another version give the scan's result",
  withScratch(async (scratch) => {
    const { projectsDir } = writeProject(scratch, {
      s1: userRecord("s1", "zebra"),
    });
    const cacheFile = join(scratch, "sessions.sqlite");
    const index = openIndex(cacheFile);
    await index.refresh(await getClaudeJsonlPaths(projectsDir));

    const db = new Database(cacheFile);
    db.run("UPDATE message_files SET version = version + 1");
    db.run("UPDATE messages SET text = 'nothing'");
    db.close();
    expect(
      ids(await viaIndex(projectsDir, "zebra", withoutRefresh(index))),
    ).toEqual(["s1"]);
  }),
);

test(
  "a term with a non-ASCII character is scanned, whatever the rows say",
  withScratch(async (scratch) => {
    const { projectsDir } = writeProject(scratch, {
      s1: userRecord("s1", "na\u00efve caf\u00e9"),
      s2: userRecord("s2", "plain"),
    });
    const cacheFile = join(scratch, "sessions.sqlite");
    const index = openIndex(cacheFile);
    expect(ids(await viaIndex(projectsDir, "plain", index))).toEqual(["s2"]);

    const db = new Database(cacheFile);
    db.run("UPDATE messages SET text = 'nothing'");
    db.close();
    for (const term of ["caf\u00e9", "CAF\u00c9", "\\bna\u00efve"]) {
      expect(ids(await viaIndex(projectsDir, term, index))).toEqual(["s1"]);
      expect(await viaIndex(projectsDir, term, index)).toEqual(
        await viaScan(projectsDir, term),
      );
    }
  }),
);

test(
  "a cache that cannot be a database gives the scan's result",
  withScratch(async (scratch) => {
    const { projectsDir } = writeProject(scratch, {
      s1: userRecord("s1", "zebra"),
      s2: userRecord("s2", [{ type: "text", text: "Zebra crossing" }]),
    });
    const notDatabase = join(scratch, "not-a-database");
    writeFileSync(
      notDatabase,
      "this is not a sqlite file, but long enough\n".repeat(50),
    );
    for (const cacheFile of [scratch, notDatabase]) {
      const source = createClaudeSource(projectsDir, cacheFile);
      expect(await source.search(parseTerm("zebra"))).toEqual(
        await viaScan(projectsDir, "zebra"),
      );
    }
  }),
);

test(
  "searching through the source keeps results in file order and finds every match",
  withScratch(async (scratch) => {
    const { projectsDir } = writeProject(scratch, {
      s1: userRecord("s1", "zebra"),
      s2: userRecord("s2", "nothing"),
      s3: userRecord("s3", "ZEBRA"),
    });
    const source = createClaudeSource(
      projectsDir,
      join(scratch, "sessions.sqlite"),
    );
    const expected = await viaScan(projectsDir, "zebra");
    expect(ids(expected).length).toBe(2);
    expect(await source.search(parseTerm("zebra"))).toEqual(expected);
    // The second search is answered from the rows.
    expect(await source.search(parseTerm("zebra"))).toEqual(expected);
  }),
);
