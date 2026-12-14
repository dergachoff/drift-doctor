# drift-doctor

```
 ═══════════════════════▸  what you think your agents load
 ══════════╗
           ╚════════════▸  what they actually load
```

Read-only diagnostic for people juggling multiple coding-agent CLIs
(Claude Code, opencode, ...). It checks the *wiring* of your existing
setup and reports what each CLI would actually load per scope — and what
is broken, shadowed, or duplicated. It never writes.

The gap it closes: what you *think* your agents load vs. what they
*actually* load. A plugin auto-generating an `AGENTS.md` next to your
hand-written `CLAUDE.md` makes every CLI that prefers `AGENTS.md`
silently load plugin garbage instead of your rules. No error, wrong
instructions. drift-doctor finds that.

## Run

```
npx drift-doctor
```

JSON report goes to stdout. `--pretty` prints for humans instead.

To onboard one newly installed agent, have that agent identify its adapter and
run:

```
npx drift-doctor --target cursor
```

The report adds an ordered, target-specific setup plan derived from verified
local rules, skills, MCP, hook, and memory-provenance evidence. It remains
read-only and never
prints secret values; the invoking agent applies the plan and reruns the same
command to verify it.

## Interactive terminal

Run `drift-doctor --tui` to compare Claude Code and Codex. Start in your
current folder or pass one or more `--project DIR` options. Use
`--compare FROM TO` for another pair.

- **R** reads the local history indexes described below. The picker adds folders without selecting them.
- **↑ ↓** move, **Space** toggles a folder, **A** selects or clears all, and **X** swaps the agents.
- **Enter** scans the selection. **← →** switch between shared settings and project results. **↑ ↓** reveal the paths behind each difference.
- **Esc** returns to the picker. **Q** exits and restores the terminal.

## Switching agents

Compare the current folder and your global settings, list recently used folders,
or compare an explicit selection in one run.

```sh
drift-doctor --compare claude-code codex --pretty
drift-doctor --recent --pretty
drift-doctor --compare claude-code codex --project ~/work/api --project ~/work/web --pretty
```

Each `--project` selects a folder. Supply `--project .` to include the current
folder in that selection. Multi-project output groups common global differences
once and keeps project-specific changes beside the affected folder. Without
`--pretty`, read `comparison.items` for a single folder, or `global` and
`projects[].comparison.items` for multiple folders. Each item includes its scope
(`user` means global), kind, and source and destination paths. Use `--since` and
`--live` separately from explicit project selection.

Only `--recent` and the picker’s **R** key read local history. It streams Claude Code's `history.jsonl`
and Codex's `session_index.jsonl`, which can contain prompts and titles.
It returns existing directories, dates and agent names. Rows without paths
or valid timestamps are skipped. It never opens conversation transcripts
or scans the listed projects. Review paths before sharing a report.

Comparisons cover rule files, local skill manifests, declared MCP launch
settings and hook declarations. Check the paths before syncing. A disabled
server or a project-only permission may be intentional. Matching hook settings
cannot prove that scripts behave identically. Plugin tools, account access,
project trust and memory contents remain unverified.

Claude local MCP entries are matched to the exact selected folder. Codex MCP
discovery reads named TOML tables in user and selected-folder configs. It is
a limited reader, not a TOML validator. Unsupported syntax may leave coverage
unknown. The instruction budget warning compares project file bytes with
the adapter default or a readable top-level override. It does not simulate
managed policies or every trusted parent configuration.

To prove what a fix changed, keep the prior JSON report and rerun:

```
npx drift-doctor --since before.json
```

The report identifies resolved, introduced, and unchanged findings by their
structured check, kind, and evidence paths. It refuses to claim a resolution
if checked CLI or surface coverage changed between runs.

To opt into a read-only upstream freshness check for locked skills:

```
npx drift-doctor --live
```

Live checks use unauthenticated requests to public GitHub repositories only.
They do not read tokens or invoke an updater. Private and non-GitHub sources
remain `unknown`; each skill is capped at 200 files and 5 MiB. Actionable
results compose local lock/disk state with upstream state, then group by scope
so one maintenance pass does not repeat or contradict itself for every skill.

Exit codes: `0` = no confirmed errors, `1` = confirmed errors, `2` =
tool error. Advisory warnings are reported without failing CI.

## Checks

1. **Shadowing** — two rule files at the same scope with different
   content (`AGENTS.md` vs `CLAUDE.md`); the one the CLI prefers wins,
   the other is silently dead.
2. **Load-path resolution** — which rule file each CLI would load at
   user level and repo level, including walk-up behavior and conditional
   fallbacks.
3. **Symlink health** — dangling links, loops, multi-hop chains among
   rule-file candidates.
4. **MCP** — the same server defined in several CLI configs with drifted
   command/env; command binaries missing from PATH; dead absolute paths;
   entries the CLI would silently skip. Env *values* are never read.
5. **Hooks** — settings files that don't parse, removed event keys that
   poison the whole file (e.g. claude-code#45688), unknown events,
   missing scripts/binaries, missing exec bits, missing shebang
   interpreters.
6. **Skills** — configured repo/user skill-root inventory, invalid manifests,
   and same-name collisions across discovery roots.
7. **Skill locks** — project `skills-lock.json` v1 content drift and global
   `.skill-lock.json` v3 missing installs. Global Git tree hashes are not
   misreported as local-content hashes.
8. **Live skill freshness** — with `--live`, compare supported lock entries to
   their public GitHub source and report current, changed, removed, or unknown
   state without updating anything.
9. **Memory provenance** — Git repository presence, hosted-origin and optional
   mirror configuration, active runtime path, and required hook files. Memory
   contents, filenames, commit history, working-tree state, remote values, and
   network sync are never read.

## Output contract

JSON is the primary interface, built for agents to parse:

```json
{
  "version": "0.1.0",
  "cwd": "/path/to/repo",
  "loadPaths": [
    { "cli": "opencode", "scope": "project",
      "files": [{ "path": "...", "loads": true, "reason": "..." }] }
  ],
  "skills": [
    { "cli": "codex", "name": "deploy", "scope": "project",
      "path": ".../SKILL.md" }
  ],
  "skillLocks": [
    { "scope": "project", "path": ".../skills-lock.json",
      "state": "checked", "version": 1, "entries": 4,
      "comparison": "content" }
  ],
  "memoryRepositories": [
    { "cli": "letta-code", "scope": "user", "path": ".../memory",
      "backend": "hosted", "active": true, "gitBacked": true,
      "origin": "configured", "mirror": "not-configured",
      "preCommit": "present", "postCommit": "present" }
  ],
  "skillUpdates": {
    "status": "checked", "checked": 4, "current": 3,
    "updates": 1, "removed": 0, "unknown": 0,
    "skills": [],
    "actions": [
      { "scope": "user", "localState": "present",
        "state": "update-available",
        "skills": ["review"], "sources": ["owner/repo"],
        "reasons": ["upstream tree identity differs from the lock"],
        "evidence": [{ "path": "~/.agents/.skill-lock.json" }] }
    ]
  },
  "bootstrap": {
    "target": { "id": "cursor", "status": "checked" },
    "status": "needs-attention",
    "surfaces": [
      { "name": "rules", "scope": "project", "coverage": "rules-root-files",
        "state": "loaded", "evidence": [{ "path": "..." }] }
    ],
    "steps": [
      { "action": "verify",
        "instruction": "Rerun drift-doctor --target cursor ..." }
    ]
  },
  "findings": [
    { "check": "shadowing", "kind": "shadowed", "path": "...",
      "severity": "warning", "confidence": "confirmed",
      "evidence": [{ "path": "..." }],
      "message": "...", "suggestedFix": "..." }
  ]
}
```

`bootstrap`, `comparison`, `changes`, and `skillUpdates` are optional;
`bootstrap` and `comparison` are mutually exclusive. A comparison reports each
wiring surface without exposing rule, skill, or config contents:

```json
{
  "comparison": {
    "from": { "id": "codex", "status": "checked" },
    "to": { "id": "opencode", "status": "checked" },
    "status": "different",
    "surfaces": [
      { "name": "skills", "result": "different",
        "differences": { "fromOnly": [], "toOnly": ["project:review"],
          "changed": [] } }
    ]
  }
}
```

A `--since` report adds a compact, value-free resolution receipt:

```json
{
  "changes": {
    "status": "improved",
    "resolved": [
      { "check": "hooks", "kind": "missing-script",
        "severity": "error", "confidence": "confirmed",
        "evidence": [{ "path": "/path/to/settings.json",
          "pointer": "/hooks/SessionStart" }] }
    ],
    "introduced": [],
    "unchanged": 0
  }
}
```

Every finding carries severity, confidence, precise evidence, and a
`suggestedFix`; the tool is read-only forever, so an agent applies fixes
through its own tools. The schema versions with the package version.

Skill-lock support follows the `vercel-labs/skills` [project lock v1](https://github.com/vercel-labs/skills/blob/7cb7db64dc1201052dea305e508a2fc490f7e5e2/src/local-lock.ts)
and [global lock v3](https://github.com/vercel-labs/skills/blob/7cb7db64dc1201052dea305e508a2fc490f7e5e2/src/skill-lock.ts)
contracts and [Git tree semantics](https://github.com/vercel-labs/skills/blob/7cb7db64dc1201052dea305e508a2fc490f7e5e2/src/blob.ts), verified 2026-07-30.
It reads `$XDG_STATE_HOME` for the global lock when configured and works with
native Node paths on Windows.

## Supported CLIs

Per-CLI knowledge lives in [`lib/data/clis.json`](lib/data/clis.json) as
declarative data. The current adapters are **opencode**, **Claude Code**,
**Codex**, **OMP**, **Cursor CLI**, **GitHub Copilot CLI**, **VS Code Agent**,
**Gemini CLI**, **Antigravity CLI**, **Cline CLI**, **Pi**, **Kiro CLI**,
**Qwen Code**, **Kilo Code**, **Crush**, **Goose**, **Continue CLI**,
**Devin CLI**, **Devin Desktop**, **Kimi Code**, **Command Code**, **Aider**,
**ZCode**, **Letta Code**, and **DeepSeek Harness**;
exact surface coverage is listed in every report.
Every entry carries source URLs and the date it was last verified. Releases
newer than the verified version are checked with the newest verified contract
and labeled `assumed` in the report; older unverified releases are not checked.
Behavior that can't be pinned from sources is reported as `unknown`, never
guessed — wrong load paths reported confidently are worse than no tool.

Adding a CLI starts with one sourced data-table entry and one row in
[`test/fixtures/adapters.json`](test/fixtures/adapters.json). Add a shared schema
primitive only when the harness needs behavior the existing resolvers cannot
express, with one focused behavior fixture. Shared primitives cover executable
and read-only desktop metadata detection, rule directories, JSON and script
hook directories, nested activation paths, per-location hook shapes,
OS-specific hook commands, plugin hook roots, and nested or bare hook maps.
Adapters with the same wiring contract can use `extends` on an earlier entry and
override only detection, migration, or unsupported surfaces.
ACP host adapters can declare local registries for required-shape and safe
launcher diagnostics; agent enablement and selection stay explicit boundaries.
MCP adapters can declare nested, bare, map, or list definitions in JSON, JSONC,
named TOML server tables or generated-style YAML, plus transport aliases, enable keys, same-scope
fallbacks, and invocation-path templates. Rule adapters can select non-empty
YAML sections and always-applied Markdown; skill adapters can opt into
recursive manifests, root Markdown files, manifest aliases, validation, and
settings-based disables without harness-specific code. Keep the newest
verified contract at the top level and preserve older exact behavior in
`variants`.
See AGENTS.md for the rules.

## Refreshing adapter evidence

Run `npm run releases` to identify release candidates, then compare an adapter's
cited GitHub files against a chosen release tag or commit without cloning its repo:

```sh
npm run adapter-diff -- <adapter-id> <target-ref>
```

The maintainer script resolves refs to commit SHAs, prints `unchanged`, `changed`,
`missing`, or `fetch failed` for each cited file, and includes Git diffs and pinned
source links. It requires Git and optionally uses `GITHUB_TOKEN` for API access.
It writes only temporary diff inputs, removes them afterward, and never edits adapters.
Missing files, failed requests, and empty watchlists exit 1; successful file
comparisons exit 0 even when files changed. Other source URLs are listed for manual review.

Sources at moving branches need `--from <previously-verified-tag-or-commit>`;
the default baseline must resolve as a tag or be a full commit SHA. GitHub source
URLs with slashes in their ref must percent-encode those slashes. For adapters
with sources across repositories, run separately with `--repo owner/name` and
that repository's target ref. Choose the actual CLI release tag in monorepos.

Unchanged watched files are not proof of unchanged behavior. Use the printed
comparison link to skim release notes and changed paths, following relevant
callers, shared helpers, and new loaders. Review docs-only sources manually.
Update `clis.json` and focused adapter fixtures only after reviewing that evidence;
preserve older contracts in `variants`, run tests/lint/typecheck, then advance
the verified version/date. This script does not perform those verification steps.

## Non-goals

- **Sync/generation** of rule files (ruler, rulesync, `@agents-dev/cli`
  own that).
- **Rule content quality** (`agents-doctor`, `agent-doctor` own that).
- **Runtime probing** ("does the agent obey", "does the server answer")
  — brittle per-release; drift-doctor is static and deterministic.

## License

MIT

```
 `~-..,,__       __,,..-~~''``~~-..,,__       __,,..-~'
         ``~~--..,,____,,..--~~''     ``~~--..,,___,,..--~~'

                d r i f t   d o c t o r
```
