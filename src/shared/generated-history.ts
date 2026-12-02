import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SearchMatchRole } from "../domain/search";
import type { SessionSummary } from "../domain/session";

/**
 * The part of a seeded history generator that no source's record format
 * touches: the random source, the step loop and the bookkeeping of planted
 * words. A source supplies its step runners, its record builders and an
 * `expectedSession(file)` callback.
 */

/** A word planted in one string of a record, and the role search gives it. */
export interface PlantedWord {
  readonly word: string;
  readonly role: Extract<SearchMatchRole, "user" | "assistant" | "tool">;
  readonly session: SessionSummary;
}

export type WordRole = PlantedWord["role"];

/** What discovery and search should give once a step has been applied. */
export interface HistoryState {
  readonly description: string;
  /** The sessions discovery should return, sorted by `backingRef`. */
  readonly sessions: SessionSummary[];
  /** Words of the discovered sessions; searching one returns only its session. */
  readonly words: readonly PlantedWord[];
}

/** `SEED=<n>` replays one generated history. */
export function historySeeds(): number[] {
  const seed = process.env.SEED;
  if (seed === undefined) return Array.from({ length: 12 }, (_, i) => i + 1);
  if (!/^\d+$/.test(seed)) throw new Error(`SEED must be an integer: ${seed}`);
  return [Number(seed)];
}

export class Rng {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  /** mulberry32: a float in [0, 1). */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  }

  int(bound: number): number {
    return Math.floor(this.next() * bound);
  }

  chance(probability: number): boolean {
    return this.next() < probability;
  }

  pick<T>(items: readonly T[]): T {
    const item = items[this.int(items.length)];
    if (item === undefined) throw new Error("pick from an empty list");
    return item;
  }

  weighted<T>(items: readonly (readonly [T, number])[]): T {
    const total = items.reduce((sum, [, weight]) => sum + weight, 0);
    let roll = this.next() * total;
    for (const [item, weight] of items) {
      roll -= weight;
      if (roll < 0) return item;
    }
    return this.pick(items)[0];
  }

  letters(length: number): string {
    return Array.from({ length }, () =>
      String.fromCharCode(97 + this.int(26)),
    ).join("");
  }

  hex(length: number): string {
    return Array.from({ length }, () => this.int(16).toString(16)).join("");
  }
}

/** A generated file, as far as the driver reads it: the words planted in its records. */
export interface HistoryFile {
  readonly records: readonly {
    readonly words: readonly { word: string; role: WordRole }[];
  }[];
}

/** What every source's generator keeps while it runs; a source adds its own fields. */
export interface HistoryWorld<F extends HistoryFile> {
  readonly rng: Rng;
  readonly root: string;
  readonly files: F[];
  readonly usedIds: Set<string>;
  readonly usedWords: Set<string>;
}

/** Plants at most one word in the strings of the record being built. */
export interface Planter {
  /** Returns `text`, with the word attached if this call is where it goes. */
  plant(text: string, role: WordRole, separator?: string): string;
  readonly planted: { word: string; role: WordRole }[];
}

export function newPlanter(
  world: Pick<HistoryWorld<HistoryFile>, "rng" | "usedWords">,
  wanted: boolean,
): Planter {
  const planted: { word: string; role: WordRole }[] = [];
  return {
    planted,
    plant(text, role, separator = " ") {
      if (!wanted || planted.length > 0 || !world.rng.chance(0.4)) return text;
      const word = newWord(world);
      planted.push({ word, role });
      return `${text}${separator}${word}`;
    },
  };
}

export function newUuid(
  world: Pick<HistoryWorld<HistoryFile>, "rng" | "usedIds">,
): string {
  const { rng } = world;
  while (true) {
    const id = [8, 4, 4, 4, 12].map((length) => rng.hex(length)).join("-");
    if (!world.usedIds.has(id)) {
      world.usedIds.add(id);
      return id;
    }
  }
}

export function newWord(
  world: Pick<HistoryWorld<HistoryFile>, "rng" | "usedWords">,
): string {
  while (true) {
    const word = world.rng.letters(12);
    if (!world.usedWords.has(word)) {
      world.usedWords.add(word);
      return word;
    }
  }
}

export function newTimestamp(rng: Rng): string {
  const pad = (n: number, width = 2) => String(n).padStart(width, "0");
  return `2026-${pad(1 + rng.int(12))}-${pad(1 + rng.int(28))}T${pad(rng.int(24))}:${pad(rng.int(60))}:${pad(rng.int(60))}.${pad(rng.int(1000), 3)}Z`;
}

/** A step runner: applies one change and describes it, or returns null if none applies. */
export type StepRunner<W> = (world: W) => string | null;

export interface GeneratedHistory<W> {
  readonly world: W;
  /** Each step applies one change under the root and returns the state it leaves. */
  readonly steps: Generator<() => HistoryState, void, void>;
  /** Removes the temporary root. */
  dispose(): void;
}

export interface HistorySetup<W, F extends HistoryFile> {
  readonly world: W;
  /** The session discovery should return for `file`, or null if it should return none. */
  expectedSession(file: F): SessionSummary | null;
}

export interface HistoryDriver<
  W extends HistoryWorld<F>,
  F extends HistoryFile,
> {
  /** Prefix of the temporary root's name. */
  readonly rootPrefix: string;
  readonly seed: number;
  readonly stepCount: number;
  /**
   * Prepares `root` and builds the source's world from the shared one. It runs
   * inside the cleanup `try`, so a throw removes the root.
   */
  setUp(base: HistoryWorld<F>): HistorySetup<W, F>;
  /** The first step; it adds a session. */
  readonly first: (world: W) => string;
  /** Weighted step runners, in the order their draws are made; a null runner is dropped. */
  readonly runners: readonly (readonly [StepRunner<W>, number])[];
}

/**
 * Creates a temporary root and a seeded sequence of changes to it. The caller
 * must `dispose()` it. Runners write only under the root and never read a real
 * source directory.
 */
export function generatedHistory<
  W extends HistoryWorld<F>,
  F extends HistoryFile,
>(driver: HistoryDriver<W, F>): GeneratedHistory<W> {
  const root = mkdtempSync(join(tmpdir(), driver.rootPrefix));
  try {
    const { world, expectedSession } = driver.setUp({
      rng: new Rng(driver.seed),
      root,
      files: [],
      usedIds: new Set(),
      usedWords: new Set(),
    });
    return {
      world,
      steps: stepsOf(driver, world, expectedSession),
      dispose: () => rmSync(root, { recursive: true, force: true }),
    };
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

function* stepsOf<W extends HistoryWorld<F>, F extends HistoryFile>(
  driver: HistoryDriver<W, F>,
  world: W,
  expectedSession: (file: F) => SessionSummary | null,
): Generator<() => HistoryState, void, void> {
  for (let index = 0; index < driver.stepCount; index++) {
    yield () => {
      const description =
        index === 0
          ? driver.first(world)
          : applyRandomChange(driver.runners, world);
      return stateAfter(world, description, expectedSession);
    };
  }
}

function stateAfter<W extends HistoryWorld<F>, F extends HistoryFile>(
  world: W,
  description: string,
  expectedSession: (file: F) => SessionSummary | null,
): HistoryState {
  const sessions = world.files
    .flatMap((file) => {
      const session = expectedSession(file);
      return session ? [{ file, session }] : [];
    })
    .sort((a, b) => (a.session.backingRef < b.session.backingRef ? -1 : 1));
  return {
    description,
    sessions: sessions.map(({ session }) => session),
    words: sessions.flatMap(({ file, session }) =>
      file.records.flatMap((record) =>
        record.words.map(({ word, role }) => ({ word, role, session })),
      ),
    ),
  };
}

function applyRandomChange<W extends HistoryWorld<HistoryFile>>(
  runners: readonly (readonly [StepRunner<W>, number])[],
  world: W,
): string {
  const remaining = [...runners];
  while (remaining.length > 0) {
    const runner = world.rng.weighted(remaining);
    const description = runner(world);
    if (description !== null) return description;
    remaining.splice(
      remaining.findIndex(([candidate]) => candidate === runner),
      1,
    );
  }
  throw new Error("no change applies");
}
