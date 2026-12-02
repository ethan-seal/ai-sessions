import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseTerm } from "../../domain/search";
import { stampOf } from "./cache-db";
import {
  FIXTURE_VERSION,
  fixturePaths,
  fixtureText,
  parseFixtureFile,
} from "./cache-run-fixture";
import { openMessageIndex } from "./message-index";
import { openSummaryStore, summarizeListed } from "./summary-store";

const FIXTURE = join(import.meta.dir, "cache-run-fixture.ts");
const FILE_COUNT = 200;

interface RunOutput {
  sessions: unknown[];
  found: string[];
  parsed: number;
}

/** A scratch directory holding a cache file and a directory of generated session files. */
function withScratch(
  body: (scratch: { dir: string; cacheFile: string }) => Promise<void>,
) {
  return async () => {
    const root = mkdtempSync(join(tmpdir(), "cache-concurrency-"));
    try {
      const dir = join(root, "files");
      mkdirSync(dir);
      for (let i = 0; i < FILE_COUNT; i++) {
        const name = String(i).padStart(3, "0");
        writeFileSync(
          join(dir, `${name}.txt`),
          `first line of ${name}\n${i % 3 === 0 ? "wombat\n" : ""}last line\n`,
        );
      }
      await body({ dir, cacheFile: join(root, "cache", "sessions.sqlite") });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };
}

/** One run of the fixture, started now; `cacheFile` absent means a run without a cache. */
async function run(dir: string, cacheFile?: string): Promise<RunOutput> {
  const child = Bun.spawn(
    [
      process.execPath,
      FIXTURE,
      dir,
      "wombat",
      ...(cacheFile === undefined ? [] : [cacheFile]),
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  // Indexing more than 100 files says so on stderr, and nothing else may.
  expect({ code, err: err.replace("Indexing session history…\n", "") }).toEqual(
    {
      code: 0,
      err: "",
    },
  );
  return JSON.parse(out);
}

/** The cached runs print what a run without a cache prints; `parsed` says how much work it was. */
const printed = ({ sessions, found }: RunOutput) => ({ sessions, found });

/** What a store and an index opened on `cacheFile` now have to parse and to offer. */
async function whatTheCacheHolds(dir: string, cacheFile: string) {
  const paths = await fixturePaths(dir);
  const parsedPaths: string[] = [];
  const store = openSummaryStore(
    cacheFile,
    (path) => {
      parsedPaths.push(path);
      return parseFixtureFile(path);
    },
    FIXTURE_VERSION,
  );
  await summarizeListed(store, dir, paths, (cwd) => cwd);

  const index = openMessageIndex(cacheFile, FIXTURE_VERSION, fixtureText);
  if (!index) throw new Error("index did not open");
  const candidates = index.candidates(parseTerm("wombat"));
  const current = await Promise.all(
    paths.map(async (path) => {
      const stamp = await stampOf(path);
      const indexed = candidates?.get(path);
      return (
        stamp !== null &&
        indexed?.version === FIXTURE_VERSION &&
        indexed.size === stamp.size &&
        indexed.mtimeNs === stamp.mtimeNs
      );
    }),
  );
  return {
    parsed: parsedPaths.length,
    indexedFiles: current.filter(Boolean).length,
  };
}

/** Holds the write lock of the database at `file` for `ms` in another process, and resolves once it holds it. */
async function holdWriteLock(file: string, ms: number) {
  const holder = Bun.spawn(
    [
      process.execPath,
      "-e",
      // The lock is held for a real stretch of time by another process, which a fake clock cannot stand in for.
      `import { Database } from "bun:sqlite";
       const db = new Database(process.argv[1]);
       db.run("BEGIN IMMEDIATE");
       console.log("locked");
       setTimeout(() => { db.run("COMMIT"); db.close(); }, Number(process.argv[2]));`,
      file,
      String(ms),
    ],
    { stdout: "pipe", stderr: "inherit" },
  );
  const reader = holder.stdout.getReader();
  const first = await reader.read();
  expect(new TextDecoder().decode(first.value)).toBe("locked\n");
  reader.releaseLock();
  return holder;
}

test(
  "runs started together on one new cache file each print what a run without a cache prints",
  withScratch(async ({ dir, cacheFile }) => {
    const uncached = await run(dir);
    expect(uncached.found.length).toBeGreaterThan(0);
    expect(uncached.sessions).toHaveLength(FILE_COUNT);

    const runs = await Promise.all([1, 2, 3].map(() => run(dir, cacheFile)));
    for (const run of runs) expect(printed(run)).toEqual(printed(uncached));

    // Whatever the runs wrote, a later store and index parse nothing and know every file.
    expect(await whatTheCacheHolds(dir, cacheFile)).toEqual({
      parsed: 0,
      indexedFiles: FILE_COUNT,
    });
  }),
  60_000,
);

test(
  "a row is stored when the write lock clears while the write waits for it",
  withScratch(async ({ dir, cacheFile }) => {
    const paths = await fixturePaths(dir);
    const [first, second] = paths;
    if (!first || !second) throw new Error("no generated files");
    let parsed = 0;
    const store = openSummaryStore(
      cacheFile,
      (path) => {
        parsed += 1;
        return parseFixtureFile(path);
      },
      FIXTURE_VERSION,
    );
    // The first call creates the file; its row is not the one under test.
    await store.summary(first);

    const holder = await holdWriteLock(cacheFile, 300);
    await store.summary(second);
    await holder.exited;
    expect(parsed).toBe(2);

    let later = 0;
    const next = openSummaryStore(
      cacheFile,
      (path) => {
        later += 1;
        return parseFixtureFile(path);
      },
      FIXTURE_VERSION,
    );
    await next.summary(second);
    expect(later).toBe(0);
  }),
  30_000,
);

/** Overwrites the bytes of the cache file from `from` on, once its connections are closed and its log is folded in. */
function overwriteFrom(cacheFile: string, from: number): void {
  const db = new Database(cacheFile);
  db.run("PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
  const size = statSync(cacheFile).size;
  expect(size).toBeGreaterThan(from);
  const fd = openSync(cacheFile, "r+");
  writeSync(fd, Buffer.alloc(size - from, 0xab), 0, size - from, from);
  closeSync(fd);
}

const DAMAGES: Record<string, (cacheFile: string) => void> = {
  "a file that is not a database": (cacheFile) =>
    writeFileSync(cacheFile, "this is not a sqlite file\n".repeat(400)),
  "pages overwritten, the schema's among them": (cacheFile) =>
    overwriteFrom(cacheFile, 100),
};

for (const [damage, apply] of Object.entries(DAMAGES)) {
  test(
    `${damage} gives what a run without a cache gives, and the next run parses no file`,
    withScratch(async ({ dir, cacheFile }) => {
      const uncached = await run(dir);
      await run(dir, cacheFile);
      mkdirSync(dirname(cacheFile), { recursive: true });
      apply(cacheFile);

      const damaged = await run(dir, cacheFile);
      expect(printed(damaged)).toEqual(printed(uncached));
      const next = await run(dir, cacheFile);
      expect(printed(next)).toEqual(printed(uncached));
      expect(next.parsed).toBe(0);
    }),
    60_000,
  );
}

test(
  "pages overwritten under a run give what a run without a cache gives, and the file is rebuilt by the next",
  withScratch(async ({ dir, cacheFile }) => {
    const uncached = await run(dir);
    await run(dir, cacheFile);
    overwriteFrom(cacheFile, 4096);

    // The damage is met by a statement, not by opening: this run deletes the file and goes on without a cache.
    const damaged = await run(dir, cacheFile);
    expect(printed(damaged)).toEqual(printed(uncached));
    expect(damaged.parsed).toBe(FILE_COUNT);
    const rebuilt = await run(dir, cacheFile);
    expect(printed(rebuilt)).toEqual(printed(uncached));
    expect(rebuilt.parsed).toBe(FILE_COUNT);
    const next = await run(dir, cacheFile);
    expect(printed(next)).toEqual(printed(uncached));
    expect(next.parsed).toBe(0);
  }),
  60_000,
);
