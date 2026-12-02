import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { openCacheDatabase, readForeignDatabase } from "./sqlite";

function withScratch(body: (file: string) => void) {
  return () => {
    const dir = mkdtempSync(join(tmpdir(), "sqlite-"));
    try {
      body(join(dir, "cache", "cache.sqlite"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

function createTable(db: Database): void {
  db.run("CREATE TABLE IF NOT EXISTS t (x INTEGER)");
}

/** A cache file holding `rows` rows, closed, with the bytes from `from` on overwritten. */
function writeDamaged(file: string, rows: number, from: number): void {
  mkdirSync(dirname(file), { recursive: true });
  const db = new Database(file, { create: true });
  db.run("PRAGMA journal_mode = WAL");
  createTable(db);
  for (let i = 0; i < rows; i++) db.run("INSERT INTO t VALUES (?)", [i]);
  db.close();
  const size = statSync(file).size;
  expect(size).toBeGreaterThan(from);
  const fd = openSync(file, "r+");
  writeSync(fd, Buffer.alloc(size - from, 0xab), 0, size - from, from);
  closeSync(fd);
}

test(
  "a file that is not a database is replaced while opening",
  withScratch((file) => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(
      file,
      "this is not a sqlite file, but long enough\n".repeat(50),
    );

    const handle = openCacheDatabase(file, createTable);
    expect(handle?.attempt((db) => db.run("INSERT INTO t VALUES (1)")).ok).toBe(
      true,
    );
  }),
);

test(
  "a file whose schema cannot be read is replaced while running the schema",
  withScratch((file) => {
    // The header stays, so the file opens; the page that holds the schema does not read.
    writeDamaged(file, 1, 100);

    const handle = openCacheDatabase(file, createTable);
    expect(handle?.attempt((db) => db.run("INSERT INTO t VALUES (1)")).ok).toBe(
      true,
    );
  }),
);

test(
  "a file damaged under a run is deleted, and every later attempt fails without running its work",
  withScratch((file) => {
    writeDamaged(file, 2000, 4096);
    const handle = openCacheDatabase(file, createTable);
    expect(handle).not.toBeNull();

    let ran = 0;
    const first = handle?.attempt((db) => {
      ran += 1;
      return db.query("SELECT sum(x) FROM t").get();
    });
    expect(first).toEqual({ ok: false });
    expect(existsSync(file)).toBe(false);
    expect(existsSync(`${file}-wal`)).toBe(false);
    expect(existsSync(`${file}-shm`)).toBe(false);

    const later = handle?.attempt(() => {
      ran += 1;
      return 1;
    });
    expect(later).toEqual({ ok: false });
    expect(ran).toBe(1);
  }),
);

test(
  "a failure that is not damage deletes nothing and later attempts run",
  withScratch((file) => {
    const handle = openCacheDatabase(file, createTable);
    expect(handle?.attempt((db) => db.run("not sql")).ok).toBe(false);
    expect(
      handle?.attempt(() => {
        throw new Error("thrown");
      }).ok,
    ).toBe(false);
    expect(existsSync(file)).toBe(true);
    expect(handle?.attempt((db) => db.run("INSERT INTO t VALUES (1)")).ok).toBe(
      true,
    );
  }),
);

test(
  "writes that find the file locked fail together within one timeout",
  withScratch((file) => {
    const timeoutMs = 200;
    const handle = openCacheDatabase(file, createTable, timeoutMs);
    // Referenced until the assertions: a collected `Database` drops its lock.
    const holder = new Database(file);
    holder.run("BEGIN IMMEDIATE");

    const started = performance.now();
    const results = [1, 2, 3].map(() =>
      handle?.attempt((db) => db.run("INSERT INTO t VALUES (1)")),
    );
    const elapsed = performance.now() - started;

    expect(results).toEqual([{ ok: false }, { ok: false }, { ok: false }]);
    expect(elapsed).toBeGreaterThanOrEqual(timeoutMs - 20);
    expect(elapsed).toBeLessThan(2 * timeoutMs);

    holder.run("COMMIT");
    holder.close();
    // The file is not damaged: a later write goes through.
    expect(handle?.attempt((db) => db.run("INSERT INTO t VALUES (1)")).ok).toBe(
      true,
    );
  }),
);

test(
  "a foreign read gives what its read gives, from one transaction, and leaves nothing behind",
  withScratch((file) => {
    mkdirSync(dirname(file), { recursive: true });
    const db = new Database(file, { create: true });
    createTable(db);
    db.run("INSERT INTO t VALUES (1), (2)");
    db.close();

    const read = readForeignDatabase(file, (readable) => ({
      count: readable
        .query<{ n: number }, []>("SELECT count(*) AS n FROM t")
        .get(),
      inTransaction: readable.inTransaction,
    }));
    expect(read).toEqual({
      ok: true,
      value: { count: { n: 2 }, inTransaction: true },
    });
    expect(readdirSync(dirname(file))).toEqual(["cache.sqlite"]);
  }),
);

test(
  "a foreign read of a missing file is missing and creates nothing",
  withScratch((file) => {
    expect(readForeignDatabase(file, () => 1)).toEqual({
      ok: false,
      failure: { kind: "missing" },
    });
    expect(existsSync(dirname(file))).toBe(false);
  }),
);

test(
  "a foreign read of a file that is not a database fails with SQLite's message and deletes nothing",
  withScratch((file) => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "this is not a sqlite file\n".repeat(400));
    expect(
      readForeignDatabase(file, (db) => db.query("SELECT 1 FROM t").get()),
    ).toEqual({
      ok: false,
      failure: { kind: "failed", message: "file is not a database" },
    });
    expect(existsSync(file)).toBe(true);
  }),
);

test(
  "a foreign read of a locked file fails after about a second with SQLite's message",
  withScratch((file) => {
    mkdirSync(dirname(file), { recursive: true });
    // Referenced until the assertions: a collected `Database` drops its lock.
    const holder = new Database(file, { create: true });
    createTable(holder);
    holder.run("BEGIN EXCLUSIVE");

    const started = performance.now();
    const read = readForeignDatabase(file, (db) =>
      db.query("SELECT x FROM t").all(),
    );
    const elapsed = performance.now() - started;
    expect(read).toEqual({
      ok: false,
      failure: { kind: "failed", message: "database is locked" },
    });
    expect(elapsed).toBeGreaterThanOrEqual(900);
    expect(elapsed).toBeLessThan(2000);
    holder.run("ROLLBACK");
    holder.close();
  }),
);

test(
  "a foreign read whose read throws fails with the message and never throws",
  withScratch((file) => {
    mkdirSync(dirname(file), { recursive: true });
    new Database(file, { create: true }).close();
    expect(
      readForeignDatabase(file, () => {
        throw new Error("read failed");
      }),
    ).toEqual({
      ok: false,
      failure: { kind: "failed", message: "read failed" },
    });
  }),
);
