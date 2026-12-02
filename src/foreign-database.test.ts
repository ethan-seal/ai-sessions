import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/**
 * Codex's and OpenCode's databases, as another program might leave them,
 * read through the CLI under a scratch `HOME`.
 */

const ENTRY = join(import.meta.dir, "index.ts");
const SESSION_ID = "11111111-2222-3333-4444-555555555555";
const DATABASE_TITLE = "Title from the database";

interface Scratch {
  home: string;
  codexDb: string;
  opencodeDb: string;
}

interface CliRun {
  code: number;
  stdout: string;
  stderr: string;
}

/** A scratch `HOME` holding one Codex rollout file and no database. */
async function inScratch(body: (scratch: Scratch) => Promise<void>) {
  const home = mkdtempSync(join(tmpdir(), "foreign-db-"));
  try {
    const rollout = rolloutPath(home);
    mkdirSync(dirname(rollout), { recursive: true });
    writeFileSync(
      rollout,
      [
        {
          timestamp: "2026-01-01T00:00:00.000Z",
          type: "session_meta",
          payload: {
            id: SESSION_ID,
            cwd: "/work/proj",
            timestamp: "2026-01-01T00:00:00.000Z",
          },
        },
        {
          timestamp: "2026-01-01T00:00:01.000Z",
          type: "response_item",
          payload: {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: "find the wombat" }],
          },
        },
      ]
        .map((record) => `${JSON.stringify(record)}\n`)
        .join(""),
    );
    await body({
      home,
      codexDb: join(home, "codex", "state_5.sqlite"),
      opencodeDb: join(home, ".local", "share", "opencode", "opencode.db"),
    });
  } finally {
    chmodSync(join(home, "codex"), 0o755);
    rmSync(home, { recursive: true, force: true });
  }
}

function withScratch(body: (scratch: Scratch) => Promise<void>) {
  return () => inScratch(body);
}

function rolloutPath(home: string): string {
  return join(
    home,
    "codex",
    "sessions",
    "2026",
    "01",
    "01",
    `rollout-2026-01-01T00-00-00-${SESSION_ID}.jsonl`,
  );
}

/** Codex's thread index, holding the session of the rollout under a title the rollout does not give. */
function writeCodexDb(
  scratch: Scratch,
  journalMode: "WAL" | "DELETE",
): Database {
  mkdirSync(dirname(scratch.codexDb), { recursive: true });
  const db = new Database(scratch.codexDb, { create: true });
  db.run(`PRAGMA journal_mode = ${journalMode}`);
  db.run(`CREATE TABLE threads (
    id TEXT, rollout_path TEXT, created_at_ms INTEGER, updated_at_ms INTEGER,
    created_at INTEGER, updated_at INTEGER, cwd TEXT, title TEXT,
    first_user_message TEXT, archived INTEGER)`);
  db.run(
    "INSERT INTO threads VALUES (?, ?, 0, 0, 1767225600, 1767225601, ?, ?, ?, 0)",
    [
      SESSION_ID,
      rolloutPath(scratch.home),
      "/work/proj",
      DATABASE_TITLE,
      "find the wombat",
    ],
  );
  return db;
}

/** A database file with a table `session`, as OpenCode's has. */
function writeOpencodeDb(scratch: Scratch): Database {
  mkdirSync(dirname(scratch.opencodeDb), { recursive: true });
  const db = new Database(scratch.opencodeDb, { create: true });
  db.run("CREATE TABLE session (id TEXT)");
  return db;
}

/** Locks every other connection out of `db` in exclusive locking mode, as a program that opened it so does, by writing to `table`. */
function lockExclusively(db: Database, table: string, column: string): void {
  db.run("PRAGMA locking_mode = EXCLUSIVE");
  db.run(`UPDATE ${table} SET ${column} = ${column}`);
}

async function cli(scratch: Scratch, ...args: string[]): Promise<CliRun> {
  const child = Bun.spawn([process.execPath, ENTRY, ...args], {
    env: {
      ...process.env,
      HOME: scratch.home,
      CODEX_HOME: join(scratch.home, "codex"),
      XDG_CACHE_HOME: join(scratch.home, "cache"),
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, stdout, stderr };
}

const COMMANDS = [["list"], ["search", "wombat"], ["show", SESSION_ID]];

function runAll(scratch: Scratch): Promise<CliRun[]> {
  return Promise.all(COMMANDS.map((args) => cli(scratch, ...args)));
}

/** Each command prints what it prints in a scratch `HOME` of the same shape with no Codex database. */
async function expectFallsBack(scratch: Scratch): Promise<void> {
  let expected: CliRun[] = [];
  await inScratch(async (bare) => {
    expected = await runAll(bare);
  });
  expect(expected[0]?.stdout).toContain("find the wombat");
  expect(expected[0]?.stdout).not.toContain(DATABASE_TITLE);
  expect(await runAll(scratch)).toEqual(expected);
}

test(
  "Codex: a database with a writer mid-transaction is read as it was committed",
  withScratch(async (scratch) => {
    const db = writeCodexDb(scratch, "WAL");
    db.run("BEGIN IMMEDIATE");
    db.run("UPDATE threads SET title = 'uncommitted'");

    const list = await cli(scratch, "list");
    expect(list.code).toBe(0);
    expect(list.stdout).toContain(DATABASE_TITLE);
    expect(list.stdout).not.toContain("uncommitted");
    expect(list.stderr).toBe("");
    // Referenced until here: a collected `Database` drops its lock.
    db.run("ROLLBACK");
    db.close();
  }),
  30_000,
);

test(
  "Codex: a database held in exclusive locking mode gives the sessions of the rollout files",
  withScratch(async (scratch) => {
    const db = writeCodexDb(scratch, "DELETE");
    lockExclusively(db, "threads", "title");
    await expectFallsBack(scratch);
    db.close();
  }),
  60_000,
);

test(
  "Codex: a database replaced by a file that is not one gives the sessions of the rollout files",
  withScratch(async (scratch) => {
    mkdirSync(dirname(scratch.codexDb), { recursive: true });
    writeFileSync(scratch.codexDb, "this is not a sqlite file\n".repeat(400));
    await expectFallsBack(scratch);
  }),
  60_000,
);

test.skipIf(process.getuid?.() === 0)(
  "Codex: a WAL database lacking -shm in a read-only directory gives the sessions of the rollout files",
  withScratch(async (scratch) => {
    writeCodexDb(scratch, "WAL").close();
    rmSync(`${scratch.codexDb}-wal`, { force: true });
    rmSync(`${scratch.codexDb}-shm`, { force: true });
    chmodSync(dirname(scratch.codexDb), 0o555);
    await expectFallsBack(scratch);
  }),
  60_000,
);

test(
  "OpenCode: a database held in exclusive locking mode leaves its sessions out, and says why",
  withScratch(async (scratch) => {
    const db = writeOpencodeDb(scratch);
    db.run("INSERT INTO session VALUES ('x')");
    lockExclusively(db, "session", "id");

    const list = await cli(scratch, "list");
    expect(list.code).toBe(0);
    expect(list.stdout).toContain("find the wombat");
    expect(list.stderr).toBe(
      "OpenCode database could not be read (database is locked); its sessions are left out.\n",
    );
    db.close();
  }),
  30_000,
);

test(
  "OpenCode: with no database nothing is said",
  withScratch(async (scratch) => {
    const list = await cli(scratch, "list");
    expect(list.code).toBe(0);
    expect(list.stdout).toContain("find the wombat");
    expect(list.stderr).toBe("");
  }),
  30_000,
);
