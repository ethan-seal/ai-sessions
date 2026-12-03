import { Database } from "bun:sqlite";
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseTerm } from "../../domain/search";
import { createOpencodeSource } from "./index";

/** OpenCode databases built as OpenCode leaves them, read through the source. */

const scratchDir = mkdtempSync(join(tmpdir(), "opencode-source-"));
afterAll(() => rmSync(scratchDir, { recursive: true, force: true }));

let databaseCount = 0;

/** A new database file holding OpenCode 1's tables, which `build` fills. */
function v1Database(build: (db: Database) => void) {
  const file = join(scratchDir, `v1-${databaseCount++}.db`);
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
  return createOpencodeSource(file);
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
  return v1Database((db) => {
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
