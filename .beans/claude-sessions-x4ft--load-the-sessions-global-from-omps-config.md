---
# claude-sessions-x4ft
title: Load the sessions global from omp's config
status: draft
type: feature
priority: normal
tags:
    - deploy
created_at: 2026-12-01T21:34:50Z
updated_at: 2026-12-01T21:46:14Z
parent: claude-sessions-j6a0
blocked_by:
    - claude-sessions-o26z
---

## Review

**Decision: omp loads the `sessions` script into the JavaScript cells of every new omp session, from the installed ai-sessions package.**
- The `eval.startupScripts` entry is the profile path `/etc/profiles/per-user/ethans/lib/ai-sessions/src/omp/sessions.js`, which follows each NixOS switch, not a store path
- The script uses the ai-sessions the same switch installs, so one switch updates both
- Nothing else in omp's config changes

| Situation | What you'll see |
|---|---|
| A JavaScript cell in a new omp session after the switch | `typeof sessions` is `object`; `await sessions.sessions()` lists the current project's sessions |
| A Python cell | No `sessions`, as before |
| The entry is in the config but the package has not been switched to | The first JavaScript cell of each new omp session prints `Startup script /etc/profiles/per-user/ethans/lib/ai-sessions/src/omp/sessions.js failed: ...`; the cells work otherwise [E4] |

**Breaks or can't be undone:** nothing; deleting the entry unloads it.

**Not in this bean:** the script and library (`Expose ai-sessions as a sessions global in omp eval cells`); Python cells (not planned).

**My choices, unconfirmed:** the profile path above, which names user `ethans`, as both hosts have.

**Background**: the ai-sessions flake copies `src` into `lib/ai-sessions` [E1], so `src/omp/sessions.js` ships with the package. The NixOS config installs the package from the `github:ethan-seal/ai-sessions` input, pinned in `flake.lock`, through `home.packages`; with `home-manager.useUserPackages` its `lib` appears under `/etc/profiles/per-user/ethans` [E2]. `~/.omp/agent/config.yml` is a plain dotfile listing two startup scripts [E3].

## The edit

### Commit 1: Document the omp global

The README gains an "omp" section: the `eval.startupScripts` line above, `AI_SESSIONS_LIBRARY` for a checkout, and one example call.

### Rollout (you)

1. Push this epic's ai-sessions commits; in `~/.config/nixos` run `nix flake update ai-sessions` and `nh os switch ~/.config/nixos`.
2. Check `ls /etc/profiles/per-user/ethans/lib/ai-sessions/src/omp/sessions.js` exists.
3. Add the profile path to `eval.startupScripts` in `~/.omp/agent/config.yml`, after the two entries there; commit the dotfile with `dotfile`.

## Verify

### Manual

It needs the deployed package and a new omp session, so it cannot be a test.

- [ ] (you) In a new omp session, a JavaScript cell `await sessions.sessions({ limit: 3 })` → three listing lines for the current project, objects returned.
- [ ] (you) A Python cell, `"sessions" in dir()` → `False`.

## Do not

- Do not add the config entry before the switch has installed the script: every new omp session's first JavaScript cell then reports a failed startup script.
- Do not put a `/nix/store/...` path in the config: the next switch deletes it.

---

## Evidence

### Code

**E2.** In the NixOS flake `~/.config/nixos/flake.nix`, input `ai-sessions` is `github:ethan-seal/ai-sessions`, pinned in `~/.config/nixos/flake.lock`, and both hosts set `home-manager.useUserPackages = true`; `~/.config/nixos/home/home.nix` lists `ai-sessions.packages.${system}.default` in `home.packages` (read 2026-12-01). `/etc/profiles/per-user/ethans/lib/ai-sessions` exists today.

### Lists

**E1.** The ai-sessions `flake.nix` copies the whole `src` directory into `lib/ai-sessions`: `grep -c 'cp -r src package.json' flake.nix` → prints `1`

### Outside

**E3.** `~/.omp/agent/config.yml` under `eval.startupScripts` lists `~/.omp/agent/extensions/workflow-view/workflow.js` and `~/.omp/agent/workflows/bean-work.js`; it is not a symlink into the store (read 2026-12-01).

**E4.** omp `packages/coding-agent/src/eval/js/context-manager.ts` `loadStartupScripts` catches a failing script, records `Startup script <file> failed: <message>` for the first cell, keeps the worker running and re-reads the files on every worker start (local clone `~/Reading/oh-my-pi-disable-builtins`, read 2026-12-01).
