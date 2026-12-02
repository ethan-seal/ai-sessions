/**
 * A fixture for the tests of the cache modules: `bun cache-run-fixture.ts <dir> <term> [cacheFile]`
 * lists and searches the `.txt` files of `dir`, and prints the sessions, the
 * files that contain `term` and how many files were parsed, as JSON. With a
 * `cacheFile` it goes through a summary store and a message index on that
 * file; without one it parses and scans everything, which is what a run with
 * a cache must print as well. Tests spawn it to run several processes on one
 * cache file.
 */
import { basename, join } from "node:path";
import { from } from "functools";
import { parseTerm } from "../../domain/search";
import { FILE_READ_CONCURRENCY, safeReaddir } from "../fs";
import { readFileBytes } from "../jsonl";
import { stampOf } from "./cache-db";
import { type MessageIndex, openMessageIndex } from "./message-index";
import {
  type FileSummary,
  openSummaryStore,
  type SummaryStore,
  summarizeListed,
} from "./summary-store";

/** The version of the rows both the store and the index of the fixture write. */
export const FIXTURE_VERSION = 1;

/** A session file of the fixture: its first line is the session's first message. */
export async function parseFixtureFile(path: string): Promise<FileSummary> {
  const bytes = await readFileBytes(path);
  if (!bytes) return { kind: "unreadable" };
  return {
    kind: "session",
    session: {
      id: basename(path, ".txt"),
      source: "claude",
      cwd: "/fixture",
      title: "",
      firstMessage: bytes.toString("utf-8").split("\n")[0] ?? "",
      startedAt: "",
      lastActiveAt: "",
      backingRef: path,
      skillEval: false,
    },
  };
}

/** Every non-empty line is searched as it is. */
export const fixtureText = (line: string): string | null =>
  line === "" ? null : line;

/** The session files of `dir`, in name order. */
export async function fixturePaths(dir: string): Promise<string[]> {
  return (await safeReaddir(dir))
    .filter((name) => name.endsWith(".txt"))
    .sort()
    .map((name) => join(dir, name));
}

/** The files whose lines contain `text`, answered from the index when it vouches for a file's stamp, else by reading the file. */
async function filesContaining(
  paths: readonly string[],
  text: string,
  index: MessageIndex | null,
): Promise<string[]> {
  await index?.refresh(paths);
  const candidates = index?.candidates(parseTerm(text)) ?? null;
  const lower = text.toLowerCase();
  const contains = await from(paths)
    .mapConcurrent(
      async (path) => {
        const indexed = candidates?.get(path);
        const stamp = indexed ? await stampOf(path) : null;
        if (
          indexed &&
          stamp?.size === indexed.size &&
          stamp.mtimeNs === indexed.mtimeNs &&
          indexed.version === FIXTURE_VERSION
        ) {
          return indexed.offsets.length > 0;
        }
        const bytes = await readFileBytes(path);
        return bytes?.toString("utf-8").toLowerCase().includes(lower) ?? false;
      },
      { limit: FILE_READ_CONCURRENCY },
    )
    .toArray();
  return paths.filter((_, i) => contains[i]);
}

async function main(dir: string, term: string, cacheFile: string | undefined) {
  let parsed = 0;
  const parse = (path: string) => {
    parsed += 1;
    return parseFixtureFile(path);
  };
  const store: SummaryStore = cacheFile
    ? openSummaryStore(cacheFile, parse, FIXTURE_VERSION)
    : { summary: parse, prune: () => {} };
  const index = cacheFile
    ? openMessageIndex(cacheFile, FIXTURE_VERSION, fixtureText)
    : null;

  const paths = await fixturePaths(dir);
  const sessions = await summarizeListed(store, dir, paths, (cwd) => cwd);
  const found = await filesContaining(paths, term, index);
  console.log(JSON.stringify({ sessions, found, parsed }));
}

if (import.meta.main) {
  const [dir, term, cacheFile] = process.argv.slice(2);
  if (dir === undefined || term === undefined) {
    console.error("usage: cache-run-fixture.ts <dir> <term> [cacheFile]");
    process.exit(2);
  }
  await main(dir, term, cacheFile);
}
