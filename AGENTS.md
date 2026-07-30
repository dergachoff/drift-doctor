# AGENTS.md

drift-doctor: read-only diagnostic for multi-CLI agent coding setups. Node >= 20, plain ESM JS, zero runtime dependencies.

## Commands

- `npm test` — node:test, files in test/ mirror lib/
- `npm run lint` — biome
- `npm run typecheck` — tsc --checkJs (no TS sources, no build step)

## Rules

- Zero runtime deps. Dev deps exact-pinned, package-lock.json committed.
- Behavior commits carry their tests.
- One canonical rules file: this AGENTS.md. Never add CLAUDE.md or other agent rule files and never symlink one — this repo must pass its own shadowing check.
- Machine-local agent config goes in .git/info/exclude, never in the repo .gitignore.
- Comments only where the code cannot carry the fact.
- Conventional atomic commits.
- Per-CLI knowledge lives in lib/data/clis.json as declarative data, not code. Every entry carries source URLs and a verified date; unpinnable behavior is recorded as "unknown", never guessed.
