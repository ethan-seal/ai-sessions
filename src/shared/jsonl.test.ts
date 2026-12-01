import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bufferLines, readJsonlObjects, readLinesAt } from "./jsonl";

test("bufferLines decodes multi-byte text that straddles a chunk boundary", async () => {
  // Pad so a 3-byte character crosses the 64 KiB chunk boundary.
  const padding = "x".repeat(64 * 1024 - 1);
  const bytes = new TextEncoder().encode(`${padding}€\nsecond\n`);
  expect(await bufferLines(bytes).toArray()).toEqual([`${padding}€`, "second"]);
});

test("bufferLines stops decoding once the consumer has its match", async () => {
  const bytes = new TextEncoder().encode(
    `first\n${"y".repeat(10 * 1024 * 1024)}\n`,
  );
  expect(await bufferLines(bytes).find((line) => line === "first")).toBe(
    "first",
  );
});

test("readJsonlObjects skips blank, malformed and rejected lines and tolerates a missing file", async () => {
  const path = `${import.meta.dir}/jsonl-fixture.jsonl`;
  await Bun.write(
    path,
    ['{"n":1}', "", "not json", '{"n":"skip"}', '{"n":2}'].join("\n"),
  );
  try {
    const numbers = await readJsonlObjects(path, (value) => {
      const n = (value as { n: unknown }).n;
      return typeof n === "number" ? n : null;
    });
    expect(numbers).toEqual([1, 2]);
    expect(await readJsonlObjects(`${path}.missing`, () => 1)).toEqual([]);
  } finally {
    await Bun.file(path).delete();
  }
});

test("readLinesAt gives the lines bufferLines gives, wherever they start and however they end", async () => {
  // Long enough that a line crosses the read chunk, with multi-byte text and CRLF, LF and no final newline.
  const lines = ["first", "€".repeat(30_000), "", "crlf", "tail ünïcode"];
  const terminators = ["\n", "\n", "\n", "\r\n", ""];
  const bytes = Buffer.from(
    lines.map((line, i) => line + terminators[i]).join(""),
  );
  const offsets = lines.map((_, i) =>
    Buffer.byteLength(
      lines
        .slice(0, i)
        .map((line, j) => line + terminators[j])
        .join(""),
    ),
  );
  const dir = mkdtempSync(join(tmpdir(), "jsonl-lines-"));
  try {
    const path = join(dir, "file.jsonl");
    writeFileSync(path, bytes);
    expect(await bufferLines(bytes).toArray()).toEqual(lines);
    expect(await readLinesAt(path, offsets).toArray()).toEqual(lines);
    expect(
      await readLinesAt(path, [offsets[3] ?? 0, offsets[1] ?? 0]).toArray(),
    ).toEqual(["crlf", lines[1] ?? ""]);
    expect(await readLinesAt(path, []).toArray()).toEqual([]);
    // A consumer can stop at the first line.
    expect(await readLinesAt(path, offsets).find(() => true)).toBe("first");
    // A file that cannot be opened throws when the lines are consumed.
    await expect(
      readLinesAt(join(dir, "missing.jsonl"), [0]).toArray(),
    ).rejects.toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
