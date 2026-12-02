import { homedir } from "node:os";
import { join } from "node:path";
import type { Source } from "../domain/source";

export const HOME = homedir();

/**
 * The cache file of `source`, in `$XDG_CACHE_HOME/ai-sessions/` (or under
 * `~/.cache`): `sessions.sqlite` for `claude`, `<source>.sqlite` for every
 * other source. Deleting the directory is always safe.
 *
 * One file per source, because a summary store's `prune` and a message index's
 * `refresh` delete every row whose path they are not given: two sources
 * sharing a file would each delete the other's rows. Claude keeps its old name
 * because renaming it would rebuild its index.
 */
export function sourceCacheFile(source: Source): string {
  return join(
    process.env.XDG_CACHE_HOME || join(HOME, ".cache"),
    "ai-sessions",
    source === "claude" ? "sessions.sqlite" : `${source}.sqlite`,
  );
}

export function tildify(path: string): string {
  return path.startsWith(HOME) ? `~${path.slice(HOME.length)}` : path;
}

export function untildify(path: string): string {
  return path.startsWith("~") ? HOME + path.slice(1) : path;
}
