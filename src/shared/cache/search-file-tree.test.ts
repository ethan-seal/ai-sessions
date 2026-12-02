import { expect, test } from "bun:test";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { Seq } from "functools";
import {
  type ParsedSearchTerm,
  parseTerm,
  type SearchResult,
  type TextPrefilter,
} from "../../domain/search";
import { type MessageIndex, openMessageIndex } from "./message-index";
import { searchFileTree } from "./search-file-tree";

const VERSION = 1;

/** The files of a search: each holds the term on one line among others, so every file passes the prefilter. */
const FILES: Record<string, string[]> = {
  "a.jsonl": ["alpha", "zebra in a", "omega"],
  "b.jsonl": ["beta", "zebra in b", "gamma"],
  "c.jsonl": ["delta", "zebra in c"],
};

interface Scratch {
  dir: string;
  /** `FILES` in name order. */
  paths: string[];
  /** The index's cache file. */
  cacheFile: string;
}

function withFiles(body: (scratch: Scratch) => Promise<void>) {
  return async () => {
    const root = mkdtempSync(join(tmpdir(), "search-file-tree-"));
    try {
      const dir = join(root, "files");
      mkdirSync(dir);
      const paths = Object.entries(FILES).map(([name, lines]) => {
        const path = join(dir, name);
        writeFileSync(path, `${lines.join("\n")}\n`);
        return path;
      });
      await body({ dir, paths, cacheFile: join(root, "index.sqlite") });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };
}

/** An index whose text for a line is the line, so it holds everything a pick tests. */
function openIndex(cacheFile: string): MessageIndex {
  const index = openMessageIndex(cacheFile, VERSION, (line) => line);
  if (!index) throw new Error("index did not open");
  return index;
}

/** The first line the prefilter accepts is the hit; `calls` holds the lines each pick was given, which concurrent files make unordered. */
async function search(
  scratch: Scratch,
  paths: readonly string[],
  index: MessageIndex | null,
) {
  const calls: string[][] = [];
  const pick = async (
    lines: Seq<string>,
    _term: ParsedSearchTerm,
    mayMatch: TextPrefilter,
  ): Promise<string | undefined> => {
    const given = await lines.toArray();
    calls.push(given);
    return given.find(mayMatch);
  };
  const toResult = async (
    path: string,
    hit: string,
  ): Promise<SearchResult | null> => ({
    session: {
      id: basename(path),
      source: "claude",
      projectDir: scratch.dir,
      cwd: scratch.dir,
      title: "",
      firstMessage: "",
      startedAt: "",
      lastActiveAt: "",
      backingRef: path,
      skillEval: false,
    },
    matchRole: "user",
    preview: hit,
    matchedText: hit,
  });
  const results = await searchFileTree(
    scratch.dir,
    paths,
    parseTerm("zebra"),
    index,
    VERSION,
    pick,
    toResult,
  );
  return { calls, results };
}

test(
  "a file with index candidates gets one pick of only those lines, results in path order",
  withFiles(async (scratch) => {
    const index = openIndex(scratch.cacheFile);
    const [a = "", b = "", c = ""] = scratch.paths;

    const { calls, results } = await search(scratch, [c, a, b], index);

    expect(calls.sort()).toEqual([
      ["zebra in a"],
      ["zebra in b"],
      ["zebra in c"],
    ]);
    expect(results.map(({ session }) => session.id)).toEqual([
      "c.jsonl",
      "a.jsonl",
      "b.jsonl",
    ]);
    expect(results.map(({ preview }) => preview)).toEqual([
      "zebra in c",
      "zebra in a",
      "zebra in b",
    ]);
  }),
);

test(
  "a file appended after the refresh gets its candidates' pick, then a pick of every line",
  withFiles(async (scratch) => {
    const real = openIndex(scratch.cacheFile);
    await real.refresh(scratch.paths);
    const stale: MessageIndex = {
      refresh: async () => {},
      candidates: (term) => real.candidates(term),
    };
    appendFileSync(join(scratch.dir, "b.jsonl"), "zebra appended\n");

    const { calls, results } = await search(scratch, scratch.paths, stale);

    expect(calls.sort()).toEqual([
      ["beta", "zebra in b", "gamma", "zebra appended"],
      ["zebra in a"],
      ["zebra in b"],
      ["zebra in c"],
    ]);
    expect(results.map(({ session }) => session.id)).toEqual([
      "a.jsonl",
      "b.jsonl",
      "c.jsonl",
    ]);
  }),
);

test(
  "with no index every file gets one pick of every line",
  withFiles(async (scratch) => {
    const { calls, results } = await search(scratch, scratch.paths, null);

    expect(calls.sort()).toEqual(Object.values(FILES));
    expect(results.map(({ session }) => session.id)).toEqual([
      "a.jsonl",
      "b.jsonl",
      "c.jsonl",
    ]);
  }),
);
