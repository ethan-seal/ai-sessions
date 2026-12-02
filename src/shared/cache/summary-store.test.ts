import { expect, test } from "bun:test";
import {
  appendFileSync,
  chmodSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type FileSummary,
  openSummaryStore,
  parseSessionFile,
  type SessionFacts,
  summarizeListed,
  withProjectDir,
} from "./summary-store";

const NO_SESSION: FileSummary = { kind: "no-session" };

function factsFor(path: string): SessionFacts {
  return {
    id: "s1",
    source: "claude",
    cwd: "/x",
    title: "",
    firstMessage: "hello",
    startedAt: "",
    lastActiveAt: "",
    backingRef: path,
    skillEval: false,
  };
}

/** A scratch directory holding a cache file and one session file. */
function withScratch(
  body: (scratch: { cacheFile: string; path: string }) => Promise<void>,
) {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), "claude-store-"));
    try {
      const path = join(dir, "session.jsonl");
      writeFileSync(path, "first\n");
      await body({ cacheFile: join(dir, "sessions.sqlite"), path });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

/** A parser that counts its calls and gives `result`, after running `during` on each call. */
function countingParser(
  result: (path: string) => FileSummary,
  during?: (path: string) => void,
) {
  const calls: string[] = [];
  return {
    calls,
    parse: async (path: string): Promise<FileSummary> => {
      calls.push(path);
      during?.(path);
      return result(path);
    },
  };
}

test(
  "an unchanged file is parsed once",
  withScratch(async ({ cacheFile, path }) => {
    const parser = countingParser((p) => ({
      kind: "session",
      session: factsFor(p),
    }));
    const store = openSummaryStore(cacheFile, parser.parse, 1);
    const first = await store.summary(path);
    expect(await store.summary(path)).toEqual(first);
    // A later run sees the same row.
    const later = openSummaryStore(cacheFile, parser.parse, 1);
    expect(await later.summary(path)).toEqual(first);
    expect(parser.calls).toEqual([path]);
  }),
);

test(
  "a file with no session is parsed once",
  withScratch(async ({ cacheFile, path }) => {
    const parser = countingParser(() => NO_SESSION);
    const store = openSummaryStore(cacheFile, parser.parse, 1);
    expect(await store.summary(path)).toEqual(NO_SESSION);
    expect(await store.summary(path)).toEqual(NO_SESSION);
    expect(parser.calls).toEqual([path]);
  }),
);

test(
  "a file that grew is parsed again",
  withScratch(async ({ cacheFile, path }) => {
    const parser = countingParser(() => NO_SESSION);
    const store = openSummaryStore(cacheFile, parser.parse, 1);
    await store.summary(path);
    appendFileSync(path, "second\n");
    await store.summary(path);
    expect(parser.calls).toEqual([path, path]);
  }),
);

test(
  "a file appended while it is being parsed is parsed again on the next run",
  withScratch(async ({ cacheFile, path }) => {
    let appended = false;
    const parser = countingParser(
      () => NO_SESSION,
      () => {
        if (appended) return;
        appended = true;
        appendFileSync(path, "second\n");
      },
    );
    const store = openSummaryStore(cacheFile, parser.parse, 1);
    await store.summary(path);
    await store.summary(path);
    expect(parser.calls).toEqual([path, path]);
    // The second parse started after the append, so the row is now current.
    await store.summary(path);
    expect(parser.calls).toEqual([path, path]);
  }),
);

test(
  "a row written by another version is parsed again, even one written after the cache was opened",
  withScratch(async ({ cacheFile, path }) => {
    const parser = countingParser(() => NO_SESSION);
    const older = openSummaryStore(cacheFile, parser.parse, 1);
    const newer = openSummaryStore(cacheFile, parser.parse, 2);
    await newer.summary(path);
    expect(parser.calls).toEqual([path]);
    await older.summary(path);
    expect(parser.calls).toEqual([path, path]);
  }),
);

test(
  "a file that could not be read is not stored",
  withScratch(async ({ cacheFile, path }) => {
    let result: FileSummary = { kind: "unreadable" };
    const parser = countingParser(() => result);
    const store = openSummaryStore(cacheFile, parser.parse, 1);
    expect(await store.summary(path)).toEqual({ kind: "unreadable" });
    result = { kind: "session", session: factsFor(path) };
    expect(await store.summary(path)).toEqual(result);
    expect(parser.calls).toEqual([path, path]);
  }),
);

test(
  "pruned paths are parsed again, kept ones are not",
  withScratch(async ({ cacheFile, path }) => {
    const other = `${path}.other`;
    writeFileSync(other, "other\n");
    const parser = countingParser(() => NO_SESSION);
    const store = openSummaryStore(cacheFile, parser.parse, 1);
    await store.summary(path);
    await store.summary(other);
    store.prune([path]);
    await store.summary(path);
    await store.summary(other);
    expect(parser.calls).toEqual([path, other, other]);
  }),
);

test(
  "a store whose database cannot be used parses every time and never throws",
  withScratch(async ({ cacheFile, path }) => {
    const parser = countingParser(() => NO_SESSION);
    // `cacheFile` is a regular file, so no database can live below it.
    writeFileSync(cacheFile, "");
    const store = openSummaryStore(join(cacheFile, "inside"), parser.parse, 1);
    await store.summary(path);
    await store.summary(path);
    store.prune([]);
    expect(parser.calls).toEqual([path, path]);
  }),
);

const projectDirOf = (cwd: string, backingRef: string) =>
  `${cwd}@${backingRef}`;

test("withProjectDir gives a non-session summary as it is", () => {
  expect(withProjectDir({ kind: "unreadable" }, projectDirOf)).toEqual({
    kind: "unreadable",
  });
  expect(withProjectDir(NO_SESSION, projectDirOf)).toEqual(NO_SESSION);
});

test("withProjectDir sets projectDir from the cwd and the backing file", () => {
  const facts = factsFor("/a/s.jsonl");
  expect(
    withProjectDir({ kind: "session", session: facts }, projectDirOf),
  ).toEqual({
    kind: "session",
    session: { ...facts, projectDir: "/x@/a/s.jsonl" },
  });
});

test(
  "summarizeListed drops the rows of files no longer listed",
  withScratch(async ({ cacheFile, path }) => {
    const gone = `${path}.gone`;
    writeFileSync(gone, "gone\n");
    const parser = countingParser((p) => ({
      kind: "session",
      session: factsFor(p),
    }));
    const store = openSummaryStore(cacheFile, parser.parse, 1);
    const dir = join(cacheFile, "..");
    const both = await summarizeListed(store, dir, [path, gone], projectDirOf);
    expect(both.map((s) => s.projectDir)).toEqual([`/x@${path}`, `/x@${gone}`]);
    await summarizeListed(store, dir, [path], projectDirOf);
    await store.summary(gone);
    expect(parser.calls).toEqual([path, gone, gone]);
  }),
);

test(
  "summarizeListed keeps every row when the directory cannot be listed",
  withScratch(async ({ cacheFile, path }) => {
    const parser = countingParser((p) => ({
      kind: "session",
      session: factsFor(p),
    }));
    const store = openSummaryStore(cacheFile, parser.parse, 1);
    await store.summary(path);
    const missing = join(cacheFile, "..", "missing");
    expect(await summarizeListed(store, missing, [], projectDirOf)).toEqual([]);
    await store.summary(path);
    expect(parser.calls).toEqual([path]);
  }),
);

/** The records as they are, summarized as a session once there are any. */
const summarizeRecords = (path: string, records: readonly unknown[]) =>
  records.length === 0 ? null : factsFor(path);
const asRecord = (value: unknown) => value;

test(
  "parseSessionFile gives unreadable for a missing file",
  withScratch(async ({ path }) => {
    expect(
      await parseSessionFile(`${path}.missing`, asRecord, summarizeRecords),
    ).toEqual({ kind: "unreadable" });
  }),
);

test.skipIf(process.getuid?.() === 0)(
  "parseSessionFile gives unreadable for a file that cannot be read",
  withScratch(async ({ path }) => {
    chmodSync(path, 0o000);
    expect(await parseSessionFile(path, asRecord, summarizeRecords)).toEqual({
      kind: "unreadable",
    });
  }),
);

test(
  "parseSessionFile gives no-session for an empty file or when summarize gives null",
  withScratch(async ({ path }) => {
    writeFileSync(path, "");
    expect(await parseSessionFile(path, asRecord, summarizeRecords)).toEqual(
      NO_SESSION,
    );
    writeFileSync(path, '{"a":1}\n');
    expect(await parseSessionFile(path, asRecord, () => null)).toEqual(
      NO_SESSION,
    );
  }),
);

test(
  "parseSessionFile gives the session summarize gives, from the records of the file",
  withScratch(async ({ path }) => {
    writeFileSync(path, '{"a":1}\nnot json\n{"a":2}\n');
    let seen: readonly unknown[] = [];
    const result = await parseSessionFile(path, asRecord, (p, records) => {
      seen = records;
      return factsFor(p);
    });
    expect(result).toEqual({ kind: "session", session: factsFor(path) });
    expect(seen).toEqual([{ a: 1 }, { a: 2 }]);
  }),
);
