export const SOURCES = ["claude", "opencode", "codex", "omp"] as const;

export type Source = (typeof SOURCES)[number];
