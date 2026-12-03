import { Database } from "bun:sqlite";
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseTerm } from "../../domain/search";
import type { SessionSource } from "../session-source";
import { createOpencodeSource } from "./index";

/** OpenCode databases built as OpenCode leaves them, read through the source. */

const scratchDir = mkdtempSync(join(tmpdir(), "opencode-source-"));
afterAll(() => rmSync(scratchDir, { recursive: true, force: true }));

let databaseCount = 0;

/** The file of a new database holding OpenCode 1's tables, which `build` fills and may add OpenCode 2's tables to. */
function openCodeFile(build: (db: Database) => void): string {
  const file = join(scratchDir, `opencode-${databaseCount++}.db`);
  const db = new Database(file, { create: true });
  db.run(`CREATE TABLE session (
    id TEXT PRIMARY KEY, directory TEXT NOT NULL, title TEXT,
    time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL,
    time_archived INTEGER)`);
  db.run(`CREATE TABLE message (
    id TEXT PRIMARY KEY, session_id TEXT NOT NULL,
    time_created INTEGER NOT NULL, data TEXT NOT NULL)`);
  db.run(`CREATE TABLE part (
    id TEXT PRIMARY KEY, message_id TEXT NOT NULL, session_id TEXT NOT NULL,
    time_created INTEGER NOT NULL, data TEXT NOT NULL)`);
  build(db);
  db.close();
  return file;
}

/** A source over the database `build` fills, searched through an index in a cache file of its own. */
function openCodeDatabase(build: (db: Database) => void) {
  const file = openCodeFile(build);
  return createOpencodeSource(file, `${file}-cache.sqlite`);
}

function v1Session(
  db: Database,
  id: string,
  options: { title?: string | null; archived?: number | null } = {},
) {
  db.run("INSERT INTO session VALUES (?, '/work/proj', ?, 1000, 5000, ?)", [
    id,
    options.title ?? null,
    options.archived ?? null,
  ]);
}

function v1Message(
  db: Database,
  sessionId: string,
  id: string,
  time: number,
  role: "user" | "assistant",
  parts: readonly object[],
) {
  db.run("INSERT INTO message VALUES (?, ?, ?, ?)", [
    id,
    sessionId,
    time,
    JSON.stringify({ role }),
  ]);
  parts.forEach((part, index) => {
    db.run("INSERT INTO part VALUES (?, ?, ?, ?, ?)", [
      `${id}-part-${index}`,
      id,
      sessionId,
      time + index,
      JSON.stringify(part),
    ]);
  });
}

const text = (value: string) => ({ type: "text", text: value });

/** A database of OpenCode 1 with the sessions the tests below ask about. */
function wombatDatabase() {
  return openCodeDatabase((db) => {
    v1Session(db, "ses_a", { title: "Wombats" });
    // Written before the earliest user message, so a read in row order is wrong.
    v1Message(db, "ses_a", "msg_late", 300, "user", [text("a later question")]);
    v1Message(db, "ses_a", "msg_user", 100, "user", [
      { type: "reasoning", text: "not text" },
      text("find the wombat"),
      text("and its burrow"),
    ]);
    v1Message(db, "ses_a", "msg_reply", 200, "assistant", [
      text("the wombat is near the pineapple"),
      {
        type: "tool",
        tool: "read",
        state: { input: { filePath: "/burrow" }, output: "dirt" },
      },
    ]);

    v1Session(db, "ses_archived", { archived: 4000 });
    v1Message(db, "ses_archived", "msg_arch", 100, "user", [
      text("archived wombat"),
    ]);

    v1Session(db, "ses_silent");
    v1Message(db, "ses_silent", "msg_silent", 100, "assistant", [
      text("only the assistant spoke"),
    ]);
  });
}

test("list shows each session by its earliest user text", async () => {
  const sessions = await wombatDatabase().discoverSessions();

  expect(
    sessions.map(({ id, title, firstMessage, cwd }) => ({
      id,
      title,
      firstMessage,
      cwd,
    })),
  ).toEqual([
    {
      id: "ses_a",
      title: "Wombats",
      firstMessage: "find the wombat",
      cwd: "/work/proj",
    },
  ]);
});

test("search finds text by the role that wrote it, in sessions that are not archived", async () => {
  const source = wombatDatabase();
  const hit = async (term: string) =>
    (await source.search(parseTerm(term))).map(
      ({ session, matchRole, matchedText }) => ({
        id: session.id,
        matchRole,
        matchedText,
      }),
    );

  expect(await hit("pineapple")).toEqual([
    {
      id: "ses_a",
      matchRole: "assistant",
      matchedText: "the wombat is near the pineapple",
    },
  ]);
  expect(await hit("burrow")).toEqual([
    { id: "ses_a", matchRole: "user", matchedText: "and its burrow" },
  ]);
  expect(await hit("not text")).toEqual([]);
  expect(await hit("archived")).toEqual([]);
});

test("show lists a session's text and tool calls in order", async () => {
  const source = wombatDatabase();
  const [session] = await source.discoverSessions();
  if (!session) throw new Error("no session");

  const { entries } = await source.loadTranscript(session);

  expect(
    entries.map(({ role, text, toolName, timestamp }) => ({
      role,
      text,
      toolName,
      at: Date.parse(timestamp),
    })),
  ).toEqual([
    {
      role: "user",
      text: "find the wombat\nand its burrow",
      toolName: undefined,
      at: 100,
    },
    {
      role: "assistant",
      text: "the wombat is near the pineapple",
      toolName: undefined,
      at: 200,
    },
    {
      role: "tool_call",
      text: JSON.stringify({ filePath: "/burrow" }, null, 2),
      toolName: "read",
      at: 200,
    },
    { role: "tool_result", text: "dirt", toolName: undefined, at: 200 },
    {
      role: "user",
      text: "a later question",
      toolName: undefined,
      at: 300,
    },
  ]);
});

/** OpenCode 2's tables, and the `kv` row that says whether it has migrated OpenCode 1's rows into them. */
function addV2Tables(db: Database, migrationPhase: string) {
  db.run(`CREATE TABLE kv (
    key TEXT PRIMARY KEY, value TEXT NOT NULL,
    time_created INTEGER NOT NULL DEFAULT 0, time_updated INTEGER NOT NULL DEFAULT 0)`);
  db.run("INSERT INTO kv (key, value) VALUES ('migration.v1-v2', ?)", [
    JSON.stringify({ phase: migrationPhase }),
  ]);
  db.run(`CREATE TABLE session_v2 (
    id TEXT PRIMARY KEY, directory TEXT NOT NULL, title TEXT,
    time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL,
    time_archived INTEGER)`);
  db.run(`CREATE TABLE session_message (
    id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL,
    seq INTEGER NOT NULL, time_created INTEGER NOT NULL, data TEXT NOT NULL)`);
  db.run(`CREATE TABLE session_part (
    message_id TEXT NOT NULL, session_id TEXT NOT NULL, ordinal INTEGER NOT NULL,
    type TEXT NOT NULL, call_id TEXT, time_created INTEGER NOT NULL,
    data TEXT NOT NULL, PRIMARY KEY (message_id, ordinal))`);
}

function v2Session(
  db: Database,
  id: string,
  options: { archived?: number | null } = {},
) {
  db.run("INSERT INTO session_v2 VALUES (?, '/work/v2', NULL, 1000, 5000, ?)", [
    id,
    options.archived ?? null,
  ]);
}

function v2Message(
  db: Database,
  sessionId: string,
  seq: number,
  type: "user" | "assistant",
  data: object,
  parts: readonly object[] = [],
) {
  const id = `${sessionId}-msg-${seq}`;
  db.run("INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?)", [
    id,
    sessionId,
    type,
    seq,
    seq * 100,
    JSON.stringify(data),
  ]);
  parts.forEach((part, ordinal) => {
    db.run("INSERT INTO session_part VALUES (?, ?, ?, ?, NULL, ?, ?)", [
      id,
      sessionId,
      ordinal,
      (part as { type: string }).type,
      seq * 100,
      JSON.stringify(part),
    ]);
  });
}

const readTool = {
  type: "tool",
  id: "call_1",
  name: "read",
  state: {
    status: "completed",
    input: { path: "/a" },
    content: [{ type: "text", text: "file a" }],
  },
};
const failedTool = {
  type: "tool",
  id: "call_2",
  name: "bash",
  state: {
    status: "error",
    input: { cmd: "ls" },
    error: { type: "tool.execution", message: "boom" },
  },
};

/** A database OpenCode 2 has migrated, in which its own tables are newer than the rows left in OpenCode 1's. */
function migratedDatabase(migrationPhase = "completed") {
  return openCodeDatabase((db) => {
    addV2Tables(db, migrationPhase);

    v2Session(db, "ses_new");
    v2Message(db, "ses_new", 1, "user", { text: "hello kiwi" });
    v2Message(db, "ses_new", 2, "assistant", {
      content: [text("migrated reply mango"), readTool],
    });
    v2Message(db, "ses_new", 3, "assistant", { content: [] }, [
      text("fresh reply papaya"),
      failedTool,
    ]);
    v2Message(db, "ses_new", 4, "user", { text: "thanks, quince" });

    v2Session(db, "ses_archived", { archived: 4000 });
    v2Message(db, "ses_archived", 1, "user", { text: "archived guava" });

    // OpenCode 1's rows, as they were when OpenCode 2 copied them.
    v1Session(db, "ses_new", { title: "stale title" });
    v1Message(db, "ses_new", "old_msg", 100, "user", [text("stale kiwi")]);
    v1Session(db, "ses_v1_only");
    v1Message(db, "ses_v1_only", "old_only", 100, "user", [
      text("stale durian"),
    ]);
  });
}

test("a migrated database lists the sessions OpenCode 2 holds and not archived ones or v1 leftovers", async () => {
  const sessions = await migratedDatabase().discoverSessions();

  expect(
    sessions.map(({ id, title, firstMessage, cwd }) => ({
      id,
      title,
      firstMessage,
      cwd,
    })),
  ).toEqual([
    { id: "ses_new", title: "", firstMessage: "hello kiwi", cwd: "/work/v2" },
  ]);
});

test("a migrated database is searched in user text, migrated assistant text and session_part text", async () => {
  const source = migratedDatabase();
  const hit = async (term: string) =>
    (await source.search(parseTerm(term))).map(
      ({ session, matchRole, matchedText }) => ({
        id: session.id,
        matchRole,
        matchedText,
      }),
    );

  expect(await hit("quince")).toEqual([
    { id: "ses_new", matchRole: "user", matchedText: "thanks, quince" },
  ]);
  expect(await hit("mango")).toEqual([
    {
      id: "ses_new",
      matchRole: "assistant",
      matchedText: "migrated reply mango",
    },
  ]);
  expect(await hit("papaya")).toEqual([
    {
      id: "ses_new",
      matchRole: "assistant",
      matchedText: "fresh reply papaya",
    },
  ]);
  expect(await hit("guava")).toEqual([]);
  expect(await hit("durian")).toEqual([]);
  expect(await hit("stale")).toEqual([]);
});

test("a term JSON escapes is still found in a migrated database", async () => {
  const source = openCodeDatabase((db) => {
    addV2Tables(db, "completed");
    v2Session(db, "ses_quote");
    v2Message(db, "ses_quote", 1, "user", { text: 'say "hi"\nthere' });
  });

  const [hit] = await source.search(parseTerm('say "hi"'));

  expect(hit?.session.id).toBe("ses_quote");
});

test("show lists a migrated session's text and both kinds of tool call in order", async () => {
  const source = migratedDatabase();
  const [session] = await source.discoverSessions();
  if (!session) throw new Error("no session");

  const { entries } = await source.loadTranscript(session);

  expect(
    entries.map(({ role, text, toolName }) => ({ role, text, toolName })),
  ).toEqual([
    { role: "user", text: "hello kiwi", toolName: undefined },
    { role: "assistant", text: "migrated reply mango", toolName: undefined },
    {
      role: "tool_call",
      text: JSON.stringify({ path: "/a" }, null, 2),
      toolName: "read",
    },
    { role: "tool_result", text: "file a", toolName: undefined },
    { role: "assistant", text: "fresh reply papaya", toolName: undefined },
    {
      role: "tool_call",
      text: JSON.stringify({ cmd: "ls" }, null, 2),
      toolName: "bash",
    },
    { role: "tool_result", text: "boom", toolName: undefined },
    { role: "user", text: "thanks, quince", toolName: undefined },
  ]);
});

test("a database whose migration has not completed is read from OpenCode 1's tables", async () => {
  const source = migratedDatabase("running");

  const sessions = await source.discoverSessions();

  expect(
    sessions.map(({ id, firstMessage }) => `${id}: ${firstMessage}`).sort(),
  ).toEqual(["ses_new: stale kiwi", "ses_v1_only: stale durian"]);
  expect(await source.search(parseTerm("mango"))).toEqual([]);
  expect((await source.search(parseTerm("durian"))).length).toBe(1);
});

/** What a search finds, by session. */
async function foundBy(source: SessionSource, term: string) {
  return (await source.search(parseTerm(term)))
    .map(({ session, matchRole, matchedText }) => ({
      id: session.id,
      matchRole,
      matchedText,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** The session ids the index at `cacheFile` holds. */
function indexedKeys(cacheFile: string): string[] {
  const db = new Database(cacheFile, { readonly: true });
  try {
    return db
      .query<{ key: string }, []>("SELECT key FROM message_files ORDER BY key")
      .all()
      .map(({ key }) => key);
  } finally {
    db.close();
  }
}

test("search through the index finds the sessions the scan finds as sessions are added, changed, archived and deleted", async () => {
  const file = openCodeFile((db) => {
    addV2Tables(db, "completed");
    v2Session(db, "ses_a");
    v2Message(db, "ses_a", 1, "user", { text: "alpha walnut" });
    v2Session(db, "ses_b");
    v2Message(db, "ses_b", 1, "user", { text: "beta pecan" });
    v2Session(db, "ses_c");
    v2Message(db, "ses_c", 1, "user", { text: "gamma" });
    v2Message(db, "ses_c", 2, "assistant", { content: [text("reply walnut")] });
  });
  const cacheFile = `${file}-cache.sqlite`;
  const indexed = createOpencodeSource(file, cacheFile);
  // A cache that cannot be opened leaves the source scanning.
  const scanned = createOpencodeSource(file, join(file, "cache.sqlite"));
  const terms = ["walnut", "pecan", "hazel", "reply", "ALPHA", "w_lnut"];
  const ids = async (term: string) =>
    (await foundBy(indexed, term)).map(({ id }) => id);
  const expectSameAsScan = async () => {
    for (const term of terms) {
      expect(await foundBy(indexed, term)).toEqual(
        await foundBy(scanned, term),
      );
    }
  };
  const change = (edit: (db: Database) => void) => {
    const db = new Database(file);
    edit(db);
    db.close();
  };

  await expectSameAsScan();
  expect(await ids("walnut")).toEqual(["ses_a", "ses_c"]);
  expect(indexedKeys(cacheFile)).toEqual(["ses_a", "ses_b", "ses_c"]);

  change((db) => {
    v2Session(db, "ses_d");
    v2Message(db, "ses_d", 1, "user", { text: "delta hazel walnut" });
  });
  await expectSameAsScan();
  expect(await ids("walnut")).toEqual(["ses_a", "ses_c", "ses_d"]);
  expect(await ids("hazel")).toEqual(["ses_d"]);

  change((db) => {
    db.run("UPDATE session_message SET data = ? WHERE id = 'ses_b-msg-1'", [
      JSON.stringify({ text: "beta walnut" }),
    ]);
    db.run("UPDATE session_v2 SET time_updated = 7000 WHERE id = 'ses_b'");
  });
  await expectSameAsScan();
  expect(await ids("pecan")).toEqual([]);
  expect(await ids("walnut")).toEqual(["ses_a", "ses_b", "ses_c", "ses_d"]);

  // Archiving does not have to touch `time_updated`.
  change((db) =>
    db.run("UPDATE session_v2 SET time_archived = 8000 WHERE id = 'ses_a'"),
  );
  await expectSameAsScan();
  expect(await ids("walnut")).toEqual(["ses_b", "ses_c", "ses_d"]);
  change((db) =>
    db.run("UPDATE session_v2 SET time_archived = NULL WHERE id = 'ses_a'"),
  );
  expect(await ids("alpha")).toEqual(["ses_a"]);

  change((db) => {
    db.run("DELETE FROM session_v2 WHERE id = 'ses_c'");
    db.run("DELETE FROM session_message WHERE session_id = 'ses_c'");
  });
  await expectSameAsScan();
  expect(await ids("walnut")).toEqual(["ses_a", "ses_b", "ses_d"]);
  expect(indexedKeys(cacheFile)).toEqual(["ses_a", "ses_b", "ses_d"]);
});
