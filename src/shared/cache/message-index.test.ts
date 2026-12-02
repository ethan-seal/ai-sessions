import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openMessageIndex } from "./message-index";

const MEGABYTE = 1024 * 1024;

let scratch: string;

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "message-index-"));
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** What indexing `paths` prints on stderr. */
async function noticeFor(paths: readonly string[]): Promise<string[]> {
  const index = openMessageIndex(join(scratch, "index.sqlite"), 1, () => null);
  if (!index) throw new Error("index did not open");
  const printed = spyOn(console, "error").mockImplementation(() => {});
  try {
    await index.refresh(paths);
    return printed.mock.calls.map((call) => call.join(" "));
  } finally {
    printed.mockRestore();
  }
}

/** `count` files of `size` bytes each; sparse, so large ones cost nothing to make. */
function makeFiles(count: number, size: number): string[] {
  return Array.from({ length: count }, (_, i) => {
    const path = join(scratch, `${i}.jsonl`);
    writeFileSync(path, "");
    truncateSync(path, size);
    return path;
  });
}

test("the indexing notice shows for two 60 MB files", async () => {
  expect(await noticeFor(makeFiles(2, 60 * MEGABYTE))).toEqual([
    "Indexing session history…",
  ]);
});

test("the indexing notice shows for more than 100 files", async () => {
  expect(await noticeFor(makeFiles(101, 10))).toEqual([
    "Indexing session history…",
  ]);
});

test("the indexing notice does not show for three small files", async () => {
  expect(await noticeFor(makeFiles(3, 1000))).toEqual([]);
});

test("the indexing notice does not show for 100 small files", async () => {
  expect(await noticeFor(makeFiles(100, 10))).toEqual([]);
});
