import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseTerm } from "../../domain/search";
import { historySeeds } from "../../shared/generated-history";
import type { SessionSource } from "../session-source";
import { codexHistory } from "./generated-history";
import { createCodexSource, parseCodexFile } from "./index";

let scratchDir: string;
let sessionsDir: string;
let cacheDir: string;
let cacheFile: string;
/** A path where no state database exists, so discovery reads the rollout files. */
let noStateDb: string;

beforeEach(() => {
  scratchDir = mkdtempSync(join(tmpdir(), "codex-parse-"));
  sessionsDir = join(scratchDir, "sessions");
  cacheDir = join(scratchDir, "cache");
  mkdirSync(join(sessionsDir, "2026", "11", "22"), { recursive: true });
  mkdirSync(cacheDir);
  cacheFile = join(cacheDir, "codex.sqlite");
  noStateDb = join(scratchDir, "state_5.sqlite");
});

afterEach(() => {
  rmSync(scratchDir, { recursive: true, force: true });
});

function jsonl(records: readonly unknown[]): string {
  return records.map((record) => `${JSON.stringify(record)}\n`).join("");
}

async function parseGeneratedFile(content: string, mode = 0o644) {
  const filePath = join(scratchDir, "rollout-x.jsonl");
  writeFileSync(filePath, content, { mode });
  chmodSync(filePath, mode);
  return await parseCodexFile(filePath);
}

test.skipIf(process.getuid?.() === 0)(
  "an unreadable file is not a file with no session",
  async () => {
    expect(await parseGeneratedFile("", 0o000)).toEqual({ kind: "unreadable" });
  },
);

test("a missing file is unreadable", async () => {
  expect(await parseCodexFile(join(scratchDir, "no-such-file.jsonl"))).toEqual({
    kind: "unreadable",
  });
});

test("an empty file has no session", async () => {
  expect(await parseGeneratedFile("")).toEqual({ kind: "no-session" });
});

test("a file with records but no user text has no session", async () => {
  expect(
    await parseGeneratedFile(
      jsonl([
        {
          timestamp: "2026-11-22T21:04:35.805Z",
          type: "session_meta",
          payload: { id: "x", cwd: "/work" },
        },
      ]),
    ),
  ).toEqual({ kind: "no-session" });
});

test("a rollout file gives its session without a project directory", async () => {
  const summary = await parseGeneratedFile(
    jsonl([
      {
        timestamp: "2026-11-22T21:04:35.805Z",
        type: "session_meta",
        payload: { id: "x", cwd: "/work" },
      },
      {
        timestamp: "2026-11-22T21:04:36.805Z",
        type: "event_msg",
        payload: { type: "user_message", message: "Hello there" },
      },
    ]),
  );
  expect(summary).toMatchObject({
    kind: "session",
    session: { id: "x", cwd: "/work", firstMessage: "Hello there" },
  });
  expect(summary.kind === "session" && "projectDir" in summary.session).toBe(
    false,
  );
});
function rolloutRecords(id: string, message: string): string {
  return jsonl([
    {
      timestamp: "2026-11-22T21:04:35.805Z",
      type: "session_meta",
      payload: { id, cwd: "/work" },
    },
    {
      timestamp: "2026-11-22T21:04:36.805Z",
      type: "event_msg",
      payload: { type: "user_message", message },
    },
  ]);
}

function rolloutPath(name: string): string {
  return join(sessionsDir, "2026", "11", "22", `rollout-${name}.jsonl`);
}

function writeRollout(name: string, message: string): string {
  const path = rolloutPath(name);
  writeFileSync(path, rolloutRecords(`id-${name}`, message));
  return path;
}

function codexSource(): SessionSource {
  return createCodexSource(sessionsDir, noStateDb, cacheFile);
}

/** Runs `body` on the cache file's `summaries` table, through a connection of its own. */
function withCacheRows<T>(body: (db: Database) => T): T {
  const db = new Database(cacheFile);
  try {
    return body(db);
  } finally {
    db.close();
  }
}

function cachedPaths(): string[] {
  return withCacheRows((db) =>
    db
      .query<{ path: string }, []>("SELECT path FROM summaries ORDER BY path")
      .all()
      .map((row) => row.path),
  );
}

/** Replaces the first message a cache row holds, so the list shows whether it was served from the row. */
function plantInRow(firstMessage: string): void {
  withCacheRows((db) =>
    db
      .query(
        "UPDATE summaries SET session = json_set(session, '$.firstMessage', ?)",
      )
      .run(firstMessage),
  );
}

async function firstMessages(source: SessionSource): Promise<string[]> {
  return (await source.discoverSessions()).map((s) => s.firstMessage);
}

/** Moves the file's mtime on, so a rewrite shows however coarse the filesystem's clock is. */
function touchLater(path: string): void {
  const later = new Date(Date.now() + 60_000);
  utimesSync(path, later, later);
}

test("a rollout that was not changed is served from its row", async () => {
  writeRollout("a", "What does the tree do?");
  const source = codexSource();
  expect(await firstMessages(source)).toEqual(["What does the tree do?"]);

  plantInRow("from the cache");
  expect(await firstMessages(source)).toEqual(["from the cache"]);
});

test("a rollout appended after its row was written is read again", async () => {
  const path = writeRollout("a", "What does the tree do?");
  const source = codexSource();
  await source.discoverSessions();
  plantInRow("from the cache");

  appendFileSync(
    path,
    jsonl([
      {
        timestamp: "2026-11-22T21:09:00.000Z",
        type: "event_msg",
        payload: { type: "agent_message", message: "One more." },
      },
    ]),
  );
  const [session] = await source.discoverSessions();

  expect(session?.firstMessage).toBe("What does the tree do?");
  expect(session?.lastActiveAt).toBe("2026-11-22T21:09:00.000Z");
});

test("a rollout rewritten at the same size is read again", async () => {
  const path = writeRollout("a", "What does the tree do?");
  const source = codexSource();
  expect(await firstMessages(source)).toEqual(["What does the tree do?"]);

  const before = readFileSync(path, "utf-8");
  const after = before.replace("the tree", "the free");
  expect(after).toHaveLength(before.length);
  writeFileSync(path, after);
  touchLater(path);

  expect(await firstMessages(source)).toEqual(["What does the free do?"]);
});

test("a row from another version is read again", async () => {
  writeRollout("a", "What does the tree do?");
  const source = codexSource();
  await source.discoverSessions();
  plantInRow("from the cache");
  withCacheRows((db) => db.run("UPDATE summaries SET version = version + 1"));

  expect(await firstMessages(source)).toEqual(["What does the tree do?"]);
});

test("a deleted rollout's row is dropped by a list without the database", async () => {
  writeRollout("a", "First");
  const gone = writeRollout("b", "Second");
  const source = codexSource();
  await source.discoverSessions();
  expect(cachedPaths()).toHaveLength(2);
  unlinkSync(gone);

  expect(await firstMessages(source)).toEqual(["First"]);
  expect(cachedPaths()).toEqual([rolloutPath("a")]);
});

test("a sessions directory that cannot be listed drops no rows", async () => {
  writeRollout("a", "First");
  const source = codexSource();
  await source.discoverSessions();
  const moved = `${sessionsDir}-moved`;
  renameSync(sessionsDir, moved);
  try {
    expect(await source.discoverSessions()).toEqual([]);
    expect(cachedPaths()).toHaveLength(1);
  } finally {
    renameSync(moved, sessionsDir);
  }
});

test("a cache path that is a directory gives the same list and no error", async () => {
  writeRollout("a", "First");
  const expected = await codexSource().discoverSessions();
  expect(expected).toHaveLength(1);

  const source = createCodexSource(sessionsDir, noStateDb, cacheDir);
  expect(await source.discoverSessions()).toEqual(expected);
  expect(await source.discoverSessions()).toEqual(expected);
});

test("with the database listing threads, list leaves the cache alone and search reads a rollout it does not list through a row", async () => {
  const listed = writeRollout("listed", "Listed prompt");
  writeRollout("unlisted", "Unlisted needle");
  const stateDb = join(scratchDir, "listing_state.sqlite");
  const db = new Database(stateDb);
  db.run(`CREATE TABLE threads (
    id TEXT, rollout_path TEXT, created_at_ms INTEGER, updated_at_ms INTEGER,
    created_at INTEGER, updated_at INTEGER, cwd TEXT, title TEXT,
    first_user_message TEXT, archived INTEGER)`);
  db.query("INSERT INTO threads VALUES (?, ?, 1, 2, 1, 2, ?, ?, ?, 0)").run(
    "id-listed",
    listed,
    "/work",
    "T",
    "Listed prompt",
  );
  db.close();
  const source = createCodexSource(sessionsDir, stateDb, cacheFile);

  expect(await firstMessages(source)).toEqual(["Listed prompt"]);
  expect(() => cachedPaths()).toThrow();

  const results = await source.search(parseTerm("needle"));
  expect(results.map((r) => r.session.id)).toEqual(["id-unlisted"]);
  expect(cachedPaths()).toEqual([rolloutPath("unlisted")]);
});

function byPath(a: { backingRef: string }, b: { backingRef: string }): number {
  return a.backingRef < b.backingRef ? -1 : 1;
}

for (const seed of historySeeds()) {
  test(`discovery equals the generated history after every step (SEED=${seed})`, async () => {
    const history = codexHistory(seed);
    try {
      const source = createCodexSource(
        history.sessionsDir,
        history.stateDb,
        cacheFile,
      );
      let stepNumber = 0;
      for (const step of history.steps) {
        const state = step();
        const found = [...(await source.discoverSessions())].sort(byPath);
        expect({ step: state.description, sessions: found }).toEqual({
          step: state.description,
          sessions: state.sessions,
        });

        const fresh = createCodexSource(
          history.sessionsDir,
          history.stateDb,
          join(cacheDir, `fresh-${stepNumber++}.sqlite`),
        );
        const unCached = [...(await fresh.discoverSessions())].sort(byPath);
        expect({ step: state.description, sessions: found }).toEqual({
          step: state.description,
          sessions: unCached,
        });
      }
    } finally {
      history.dispose();
    }
  });

  test(`search finds each planted word in its session and no hidden word (SEED=${seed})`, async () => {
    const history = codexHistory(seed);
    try {
      const source = createCodexSource(
        history.sessionsDir,
        history.stateDb,
        cacheFile,
      );
      let found = 0;
      let hidden = 0;
      let stepNumber = 0;
      for (const step of history.steps) {
        const state = step();
        const fresh = createCodexSource(
          history.sessionsDir,
          history.stateDb,
          join(cacheDir, `fresh-${stepNumber++}.sqlite`),
        );
        for (const planted of state.words) {
          found++;
          const term = parseTerm(planted.word);
          const results = await source.search(term);
          expect(results).toEqual(await fresh.search(term));
          expect({
            step: state.description,
            word: planted.word,
            results: results.map((result) => ({
              session: result.session,
              role: result.matchRole,
              previewHoldsWord: result.preview.includes(planted.word),
            })),
          }).toEqual({
            step: state.description,
            word: planted.word,
            results: [
              {
                session: planted.session,
                role: planted.role,
                previewHoldsWord: true,
              },
            ],
          });
        }
        for (const word of state.hiddenWords) {
          hidden++;
          expect({
            step: state.description,
            word,
            results: await source.search(parseTerm(word)),
          }).toEqual({ step: state.description, word, results: [] });
        }
      }
      expect(found).toBeGreaterThan(0);
      expect(hidden).toBeGreaterThan(0);
    } finally {
      history.dispose();
    }
  });
}
