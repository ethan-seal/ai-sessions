import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type HistoryState, historySeeds, Rng } from "../generated-history";
import type { MessageIndex } from "./message-index";

/** A test body given a scratch directory that is removed when it ends. */
export function withScratch(
  prefix: string,
  body: (scratch: string) => Promise<void>,
) {
  return async () => {
    const scratch = mkdtempSync(join(tmpdir(), prefix));
    try {
      await body(scratch);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  };
}

/** An index that serves what it holds, as one does when a file changes after the refresh that built its rows. */
export function withoutRefresh(index: MessageIndex): MessageIndex {
  return {
    refresh: async () => {},
    candidates: (term) => index.candidates(term),
  };
}

/** Terms that hit generated records in the ways that need care: escapes, quotes, `\b`, and none; the terms every source's records can hold. */
export const COMMON_FIXED_TERMS: readonly string[] = [
  "%",
  "_",
  '"',
  "'",
  'say "quoted"',
  "back\\slash",
  "a_b",
  "100%",
  "src/shared",
  "../relative",
  "\\bdelta\\b",
  "byte",
  "nul",
  "{}",
  "e",
  "zzzzqq",
];

/**
 * Substrings, in mixed case and sometimes between `\b`, of the text the files
 * under `dir` hold, as `textOf` reads it from a line; a line's text is split on
 * newlines so that a term never spans two of them.
 */
export function substringTerms(
  dir: string,
  rng: Rng,
  count: number,
  textOf: (line: string) => string | null | undefined,
): string[] {
  const texts = readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".jsonl"))
    .flatMap((name) =>
      readFileSync(join(dir, name), "utf8")
        .split("\n")
        .flatMap((line) => textOf(line)?.split("\n") ?? []),
    )
    .filter((text) => text.length > 0);
  if (texts.length === 0) return [];
  return Array.from({ length: count }, () => {
    const text = rng.pick(texts);
    const length = 1 + rng.int(12);
    const start = rng.int(Math.max(1, text.length - length + 1));
    const mixed = [...text.slice(start, start + length)]
      .map((char, i) => (i % 2 === 0 ? char.toUpperCase() : char))
      .join("");
    const boundaries = rng.int(4);
    return `${boundaries & 1 ? "\\b" : ""}${mixed}${boundaries & 2 ? "\\b" : ""}`;
  });
}

/** A generated history, as far as the harness reads it. */
export interface ParityHistory {
  /** The directory of session files the steps change. */
  readonly dir: string;
  readonly steps: Iterable<() => HistoryState>;
  dispose(): void;
}

export interface ParityOptions {
  /** Prefix of the scratch directory's name. */
  readonly scratchPrefix: string;
  readonly history: (seed: number) => ParityHistory;
  /** Opens the source's index, with its cache file in `scratch`. */
  readonly openIndex: (scratch: string) => MessageIndex;
  readonly viaIndex: (
    dir: string,
    term: string,
    index: MessageIndex,
  ) => Promise<readonly unknown[]>;
  readonly viaScan: (dir: string, term: string) => Promise<readonly unknown[]>;
  /** The text of a file's line that search tests, as the index is built from it. */
  readonly textOf: (line: string) => string | null | undefined;
  /** The terms of this source's records beyond `COMMON_FIXED_TERMS`. */
  readonly extraFixedTerms: readonly string[];
}

/**
 * Applies each step of the seeded history and, after each, searches every
 * fixed term, each planted word upper-cased and some substrings of the text:
 * throws unless the search over the index equals the scan at every step and
 * some term hits.
 */
export async function checkParity(
  options: ParityOptions,
  seed: number,
): Promise<void> {
  await withScratch(options.scratchPrefix, async (scratch) => {
    const history = options.history(seed);
    try {
      const index = options.openIndex(scratch);
      const rng = new Rng(seed);
      let found = 0;
      for (const step of history.steps) {
        const state = step();
        const terms = [
          ...COMMON_FIXED_TERMS,
          ...options.extraFixedTerms,
          ...state.words.map((planted) => planted.word.toUpperCase()),
          ...substringTerms(history.dir, rng, 8, options.textOf),
        ];
        for (const term of terms) {
          const expected = await options.viaScan(history.dir, term);
          found += expected.length;
          expect({
            step: state.description,
            term,
            results: await options.viaIndex(history.dir, term, index),
          }).toEqual({
            step: state.description,
            term,
            results: expected,
          });
        }
      }
      expect(found).toBeGreaterThan(0);
    } finally {
      history.dispose();
    }
  })();
}

// Each history is searched with dozens of terms at every step, so fewer histories are run than elsewhere,
// and each is given a timeout that a loaded machine still meets.
const SEEDED_SEARCH_TIMEOUT_MS = 60_000;

/** Registers a test of `checkParity` for each of the first six seeded histories. */
export function searchParity(options: ParityOptions): void {
  for (const seed of historySeeds().slice(0, 6)) {
    test(
      `index search equals scan search after every step (SEED=${seed})`,
      () => checkParity(options, seed),
      SEEDED_SEARCH_TIMEOUT_MS,
    );
  }
}
