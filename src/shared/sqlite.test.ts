import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import {
  closeSync,
  existsSync,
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
import { openCacheDatabase } from "./sqlite";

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
