import { claudeSource } from "../sources/claude";
import { codexSource } from "../sources/codex";
import { ompSource } from "../sources/omp";
import { opencodeSource } from "../sources/opencode";
import type { SessionSource } from "../sources/session-source";

export function getSessionSources(): readonly SessionSource[] {
  return [claudeSource, opencodeSource, codexSource, ompSource];
}
