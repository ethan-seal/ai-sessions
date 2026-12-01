import { homedir } from "node:os";
import { join } from "node:path";

export const HOME = homedir();

/** `$XDG_CACHE_HOME/ai-sessions/sessions.sqlite`, or under `~/.cache`. Deleting its directory is always safe. */
export const SESSION_CACHE_FILE = join(
  process.env.XDG_CACHE_HOME || join(HOME, ".cache"),
  "ai-sessions",
  "sessions.sqlite",
);

export function tildify(path: string): string {
  return path.startsWith(HOME) ? `~${path.slice(HOME.length)}` : path;
}

export function untildify(path: string): string {
  return path.startsWith("~") ? HOME + path.slice(1) : path;
}
