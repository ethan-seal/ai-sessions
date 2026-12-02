import { from, type Seq } from "functools";
import {
  buildPrefilter,
  type ParsedSearchTerm,
  type SearchResult,
  type TextPrefilter,
} from "../../domain/search";
import { FILE_READ_CONCURRENCY, isListable } from "../fs";
import { bufferLines, readFileBytes, readLinesAt } from "../jsonl";
import { stampOf } from "./cache-db";
import {
  type IndexedFile,
  indexCanAnswer,
  type MessageIndex,
} from "./message-index";

/**
 * Searches the session files at `paths`, under `dir`, for `term`. Through
 * `index` (see `message-index.ts` for the property and its three rules) a file
 * is read only at the lines the index offers; a file the index cannot vouch
 * for, a term it cannot answer, or no index at all, is scanned whole. `version`
 * is the version `index` was opened with.
 *
 * - `pick(lines, term, mayMatch)` is the first hit among `lines`, which are
 *   split as `bufferLines` splits them. It applies `mayMatch` per line: that
 *   prefilter reads a line's JSON, so it rejects a term written escaped
 *   (`a\/b`) that decoded text accepts, and so stays in `pick`.
 * - The index text must hold every string `pick` tests, or a match is dropped
 *   silently.
 * - A file is answered from rows only when the index version is `version` and
 *   its size and mtime equal a stat taken after the lines were read (rule 3).
 * - `toResult(path, hit)` builds a file's result, or null for none.
 *
 * Results come in `paths` order.
 */
export async function searchFileTree<Hit>(
  dir: string,
  paths: readonly string[],
  term: ParsedSearchTerm,
  index: MessageIndex | null,
  version: number,
  pick: (
    lines: Seq<string>,
    term: ParsedSearchTerm,
    mayMatch: TextPrefilter,
  ) => Promise<Hit | undefined>,
  toResult: (path: string, hit: Hit) => Promise<SearchResult | null>,
): Promise<SearchResult[]> {
  const mayMatch = buildPrefilter(term);
  const candidates = await indexedCandidates(index, dir, paths, term);

  /** The hit among a file's candidate lines, or null when the file must be scanned. */
  async function hitFromIndex(
    path: string,
    indexed: IndexedFile,
  ): Promise<{ hit: Hit | undefined } | null> {
    if (indexed.version !== version) return null;
    let hit: Hit | undefined;
    try {
      // Lines are read lazily, up to the first hit.
      hit = await pick(readLinesAt(path, indexed.offsets), term, mayMatch);
    } catch {
      // Unreadable, or a record the scan would throw on as well: the scan decides.
      return null;
    }
    // The stat comes after every line that was read, so rows that equal it
    // describe the file as it was read.
    const stamp = await stampOf(path);
    if (stamp?.size !== indexed.size || stamp.mtimeNs !== indexed.mtimeNs) {
      return null;
    }
    return { hit };
  }

  async function scanForHit(path: string): Promise<Hit | undefined> {
    const bytes = await readFileBytes(path);
    // Latin1 keeps ASCII bytes as they are, so a whole file is checked without decoding UTF-8.
    if (!bytes || !mayMatch(bytes.toString("latin1"))) return undefined;
    return pick(bufferLines(bytes), term, mayMatch);
  }

  async function searchFile(path: string): Promise<SearchResult | null> {
    const indexed = candidates?.get(path);
    const answer = indexed ? await hitFromIndex(path, indexed) : null;
    const hit = answer ? answer.hit : await scanForHit(path);
    return hit === undefined ? null : toResult(path, hit);
  }

  return from(paths)
    .mapConcurrent(searchFile, { limit: FILE_READ_CONCURRENCY })
    .filter((result): result is SearchResult => result !== null)
    .toArray();
}

/** Each indexed file's candidates for `term`, after bringing the index up to date; null when the scan must do everything. */
async function indexedCandidates(
  index: MessageIndex | null,
  dir: string,
  paths: readonly string[],
  term: ParsedSearchTerm,
): Promise<ReadonlyMap<string, IndexedFile> | null> {
  if (!index || !indexCanAnswer(term)) return null;
  // A directory that could not be listed says nothing about which files are gone.
  if (!(await isListable(dir))) return null;
  await index.refresh(paths);
  return index.candidates(term);
}
