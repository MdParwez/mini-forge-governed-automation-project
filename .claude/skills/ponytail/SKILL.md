---
name: ponytail
description: Keep Mini-Forge small - ship the smallest change that works, no speculative abstraction, no new dependency without need, while never trading away validation, security, accessibility or PHI safety. Use when planning a change, and run its review mode after finishing a feature or diff to find what to cut. Triggers - "ponytail", "ponytail review", "ponytail audit", "simplify", "is this overbuilt".
---

# Ponytail – minimal code (Mini-Forge edition)

Governs **how much code you write**. Lazy about the solution, never about correctness.

## Default rules (always on)
- **Smallest solution that actually works.** YAGNI by default.
- **Prefer what already exists:** the standard library, the platform, and this repo's own helpers
  (`audit()`, `api()`, `cn()`, `Card`, `StatTile`, `Badge`, `PageHeader`) over new dependencies or new abstractions.
- **No speculative flexibility:** no config knobs, plugin layers or "just in case" parameters nobody asked for.
- **A shared abstraction must earn its place by real reuse** – two or more current callers. One caller → inline it.
- **Never cut** (these are not bloat):
  - input validation at trust boundaries (uploads, tool arguments, API params);
  - security and PHI safety layers – even when they overlap (defence in depth is intentional here);
  - accessibility (labels, focus states, keyboard support) and data-loss handling;
  - tests that pin a safety property.

## Modes
Say which mode you are in when you use it.

### `ponytail` – plan
Before implementing, state the minimal design in 3–5 lines: files touched, new functions, new dependencies (aim: zero).
Challenge any part that exists only for a hypothetical future.

### `ponytail ultra` – challenge the requirement
Ask whether the feature is needed at all, and whether deleting something achieves the goal. Deletion before addition.

### `ponytail review` – after a feature or diff
Read the diff (`git diff`, or the last commit) and list, with file:line:
1. code that duplicates an existing helper;
2. abstractions with a single caller;
3. dead code, unused exports, unused parameters, commented-out code;
4. dependencies that could be replaced by a few lines of stdlib;
5. defensive code that guards an impossible case (not a trust boundary).

For each: **cut / keep (why)**. Then apply the cuts, and re-run the verification from `karpathy-guidelines`.

### `ponytail audit` – periodic
Same checklist over the whole repo, ranked by lines saved. Report as a debt list; don't change code unless asked.

## Priority if guidance conflicts
- `karpathy-guidelines` wins on **process** (clarify, surgical edits, verify).
- `ponytail` wins on **code volume and shape** once the plan is settled.
- Visual quality in the dashboard (spacing, contrast, hierarchy following the design tokens in
  `frontend/src/index.css`) is **not** bloat and is not stripped by a ponytail pass.
