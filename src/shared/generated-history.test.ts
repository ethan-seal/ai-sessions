import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  appendRecords,
  deleteFile,
  type HistoryFile,
  type HistoryWorld,
  Rng,
  rewriteSameSize,
} from "./generated-history";

/** The one kind of record in this world: a line of text, and the words planted in it. */
interface LineRecord {
  readonly text: string;
  readonly words: readonly { word: string; role: "user" }[];
}

type LineFile = HistoryFile<LineRecord>;

const render = (records: readonly LineRecord[]): string =>
  records.map(({ text }) => `${text}\n`).join("");

const PROMPTS = {
  isPrompt: (_record: LineRecord): _record is LineRecord => true,
  textOf: (record: LineRecord): string | null => record.text || null,
  withText: (record: LineRecord, text: string): LineRecord => ({
    ...record,
    text,
  }),
  render,
};

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "generated-history-test-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function worldOf(
  ...files: readonly { id: string; texts: readonly string[] }[]
): HistoryWorld<LineFile> {
  return {
    rng: new Rng(1),
    root,
    files: files.map(({ id, texts }) => {
      const file: LineFile = {
        path: join(root, `${id}.txt`),
        id,
        records: texts.map((text) => ({ text, words: [] })),
      };
      writeFileSync(file.path, render(file.records));
      return file;
    }),
    usedIds: new Set(),
    usedWords: new Set(),
  };
}

test("appendRecords writes the records newRecord gave to the file and adds them to the world's file", () => {
  const world = worldOf({ id: "a", texts: ["first"] });
  const built: string[] = [];
  const description = appendRecords(
    world,
    (file) => {
      const text = `new ${built.length} after ${file.records.length}`;
      built.push(text);
      return { text, words: [{ word: text, role: "user" }] };
    },
    render,
  );

  const [file] = world.files;
  expect(built.length).toBeGreaterThanOrEqual(1);
  expect(built.length).toBeLessThanOrEqual(4);
  expect(description).toBe(`append ${built.length} records to a`);
  expect(file?.records.map(({ text }) => text)).toEqual(["first", ...built]);
  expect(file?.records.slice(1).flatMap(({ words }) => words)).toEqual(
    built.map((word) => ({ word, role: "user" })),
  );
  expect(readFileSync(join(root, "a.txt"), "utf8")).toBe(
    `first\n${built.map((text) => `${text}\n`).join("")}`,
  );
});

test("appendRecords applies to nothing when the world has no file", () => {
  expect(
    appendRecords(
      worldOf(),
      (): LineRecord => ({ text: "x", words: [] }),
      render,
    ),
  ).toBe(null);
});

test("deleteFile removes the file and its entry", () => {
  const world = worldOf({ id: "a", texts: ["x"] }, { id: "b", texts: ["y"] });
  const description = deleteFile(world);

  expect(world.files).toHaveLength(1);
  const [remaining] = world.files;
  const deletedId = remaining?.id === "a" ? "b" : "a";
  expect(description).toBe(`delete ${deletedId}`);
  expect(existsSync(join(root, `${deletedId}.txt`))).toBe(false);
  expect(existsSync(join(root, `${remaining?.id}.txt`))).toBe(true);
});

test("deleteFile applies to nothing when the world has no file", () => {
  expect(deleteFile(worldOf())).toBe(null);
});

test("rewriteSameSize leaves the file's byte size unchanged and its content different", () => {
  const world = worldOf({
    id: "a",
    texts: ["", "naïve café ✓ prompt", "tail"],
  });
  const path = join(root, "a.txt");
  const before = readFileSync(path);
  const description = rewriteSameSize(world, PROMPTS);

  const after = readFileSync(path);
  expect(description).toBe(
    `rewrite a keeping its size of ${before.length} bytes`,
  );
  expect(after.length).toBe(before.length);
  expect(after.equals(before)).toBe(false);
  expect(readFileSync(path, "utf8")).toBe(
    render(world.files[0]?.records ?? []),
  );
  // Only the first prompt changes.
  const [blank, prompt, tail] = world.files[0]?.records ?? [];
  expect([blank?.text, tail?.text]).toEqual(["", "tail"]);
  expect(prompt?.text).not.toBe("naïve café ✓ prompt");
});

test("rewriteSameSize returns null when no file has a prompt", () => {
  const world = worldOf({ id: "a", texts: ["", ""] });
  const before = readFileSync(join(root, "a.txt"), "utf8");

  expect(rewriteSameSize(world, PROMPTS)).toBe(null);
  expect(readFileSync(join(root, "a.txt"), "utf8")).toBe(before);
  expect(rewriteSameSize(worldOf(), PROMPTS)).toBe(null);
});
