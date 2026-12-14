# drift-doctor

[![CI](https://github.com/dergachoff/drift-doctor/actions/workflows/ci.yml/badge.svg)](https://github.com/dergachoff/drift-doctor/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/dergachoff/drift-doctor?color=16877a)](https://github.com/dergachoff/drift-doctor/releases/latest)
[![License](https://img.shields.io/badge/license-MIT-blue)](https://github.com/dergachoff/drift-doctor/blob/main/LICENSE)

**Find out what you’ll lose when you switch coding agents.** Compare Claude Code, Codex, OpenCode and other agents across your projects. See which skills are missing, which instructions win, and where MCP servers and hooks differ.

Run from a project with Node.js 20 or newer. No migration, account or background service required.

```sh
npx github:dergachoff/drift-doctor#v0.1.0 --tui
```

### Example · switching from Claude Code to Codex

```text
   ──     ▄██████▄      D R I F T  /  D O C T O R
 ━━━▄▄▄▄██▀  ✚  ▀██▄▄   Claude Code  →  Codex
  ▀▀◉▀▀▀▀▀▀▀▀▀▀▀◉▀▀▀    Local scan  ·  Read only

This project
  Only in Claude Code
    Skills  search-plan
    MCP     workspace

Global
  Different
    Skills  release
    Hooks   PreToolUse
  Disabled in Codex
    MCP     legacy
```

Both agents have a `release` skill, but their instructions differ. The `PreToolUse` event exists in both, yet the handlers differ too. Review those before deploying. The disabled server may be intentional.

## Quick start

For repeated use, install the tagged release once.

```sh
npm install -g github:dergachoff/drift-doctor#v0.1.0
```

| What do you want to do? | Command |
|-|-|
| Check the current folder and global setup | `drift-doctor` |
| Compare two agents | `drift-doctor --compare claude codex` |
| Pick projects and inspect differences | `drift-doctor --tui` |
| Plan a new agent setup | `drift-doctor --target codex` |
| Get structured evidence for a coding agent | `drift-doctor --compare claude codex --json` |

Use executable names like `claude` or adapter IDs like `claude-code`. The first agent is the one you are leaving. Comparisons check just the requested pair. Run the general diagnostic for other agents and skill locks.

### Supported agents

There are **25 adapters**. Coverage varies by agent and version. Check the report for the exact features verified on your machine.

Claude Code · Codex · OpenCode · Cursor CLI · GitHub Copilot CLI · VS Code Agent · Gemini CLI · OMP · Pi · Cline CLI · Kiro CLI · Qwen Code · Kilo Code · Goose · Crush · Continue CLI · Devin CLI · Devin Desktop · Kimi Code · Command Code · Aider · ZCode · Letta Code · DeepSeek Harness · Antigravity CLI

## Pick projects

The terminal picker starts with your working directory selected. **R** lists recent folders from local history. You choose which ones to scan.

| Key | Action |
|-|-|
| **F** / **T** | Cycle through other source or target CLIs on PATH |
| **X** | Swap the agents |
| **↑** / **↓** | Move through folders or inspect a result |
| **Space** / **A** | Toggle a folder or select and clear all |
| **Enter** | Scan selected folders |
| **←** / **→** | Switch between global and project results |
| **Esc** / **Q** | Go back or quit |

For a repeatable comparison, specify the folders directly.

```sh
drift-doctor --recent
drift-doctor --compare claude codex --project ~/work/api --project ~/work/web
```

Explicit folders replace the default. Add `--project .` to include the current one. A subfolder can load different instructions, so you can select the repository root and a nested folder together. Shared global differences appear once. Look for **Different scope** when a capability is local to one project in one agent and available everywhere in another.

## What it checks

- **Instructions** — file precedence, walk-up order, broken symlinks, shadowed rules and the Codex project instruction byte budget.
- **Skills** — local manifests, name collisions, and different content under the same name. A general scan also checks project and global skill locks.
- **MCP** — declared server names, launch settings, missing executables and paths, and explicitly disabled counterparts.
- **Hooks** — event names, handler declarations, missing scripts and interpreters. Scripts are never run.
- **Other checks** — supported agent registries, configuration migrations and Git metadata for agent memory. Memory contents are never compared.

The report distinguishes confirmed errors, advisory findings and incomplete coverage. A config comparison cannot establish whether a server is authenticated, a hook fires, or an agent follows an instruction. The tool never edits your setup. Review differences before making changes.

### Coverage and limits

See the [adapter table](https://github.com/dergachoff/drift-doctor/blob/main/lib/data/clis.json) for the supported agents, sources and exact versions. Newer releases use the latest checked behavior and are marked `assumed`. Unverified older versions stay unknown. An unavailable agent blocks comparison.

Claude Code local MCP entries are matched by exact folder. Codex MCP discovery reads named TOML server tables in user and selected-folder configs. Unsupported syntax can leave the result unknown. Instruction limits use file sizes and readable top-level overrides. Plugin tools, managed policy, trusted parent settings, imports and alternate instruction modes can change what actually loads. Skill comparisons cover manifests, not every companion file.

## Agents and automation

Terminal output is human-readable. Pipes and redirected files get JSON. Pass `--json` to force structured output in any terminal, or `--pretty` to force text. [SKILL.md](https://github.com/dergachoff/drift-doctor/blob/main/SKILL.md) describes how to use reports from a coding agent.

```sh
drift-doctor --compare claude codex --json
drift-doctor --target codex --json
```

| Question | JSON field |
|-|-|
| Can these agents be compared? | `comparison.blockers` and `comparison.surfaces` |
| What changed, and where? | `comparison.items` with scope, kind and file paths |
| Which differences recur across selected folders? | `global` and `projects[].comparison.items` in multi-folder results |
| What should I inspect or repair? | `findings[].evidence` and `suggestedFix` |
| How do I configure a new agent? | `bootstrap.steps` from `--target` |
| Which instructions might be cut short? | `loadPaths[].overBudget` |

The JSON scope `user` means global. Multi-folder output includes confirmed errors per folder. Use a single-folder scan for the complete diagnostic. Reports are versioned with the package.

To check a repair, save the original diagnostic outside your working tree. Rerun from the same folder with the same options and package version.

```sh
before=$(mktemp)
drift-doctor --json > "$before"
# Review the findings and make your changes.
drift-doctor --since "$before"
rm "$before"
```

`--since` compares findings, not every switch difference. Changed coverage can prevent a reliable comparison. Run `--since` and `--live` separately from explicit project selection.

Exit codes are **0** for no confirmed errors, **1** for confirmed errors and **2** for a command error. Differences and unknowns alone do not fail CI.

## Privacy

Run in a trusted environment. The diagnostic reads local files and invokes discovered executables for version or metadata checks. It does not start MCP servers, run hooks or copy credentials. Reports include local paths, tool names and diagnostic details. Review them before sharing.

Only `--recent` and **R** read Claude Code’s `history.jsonl` and Codex’s `session_index.jsonl`. These files may contain prompts and titles. The picker retains only folder paths, dates and agent names. It skips missing folders and records without usable paths. It does not read conversation transcripts.

`--live` explicitly checks locked skills against public GitHub sources. It makes unauthenticated network requests. Private or unsupported sources remain unknown.

## Reporting a missed difference

[Open an issue](https://github.com/dergachoff/drift-doctor/issues/new) with your OS, agent versions, command, expected result and the smallest example that reproduces the problem. Replace real paths, server URLs and credentials with examples. Avoid posting raw configuration files or full reports.

## Contributing

Run from a checkout with `node bin/drift-doctor.js --help`. There is no build step and no runtime dependency outside Node.js. Install Git for the integration tests. Run `npm ci`, then `npm test`, `npm run lint` and `npm run typecheck`. Tests use Node’s built-in test runner.

Add CLI behavior to [the data table](https://github.com/dergachoff/drift-doctor/blob/main/lib/data/clis.json) with a source URL, verified date and [coverage fixture](https://github.com/dergachoff/drift-doctor/blob/main/test/fixtures/adapters.json). Preserve older exact versions in `variants`. Use `npm run releases` to find candidates and `npm run adapter-diff -- <adapter-id> <target-ref>` to compare pinned GitHub sources. Inspect the actual behavior before updating a version.

[MIT license](https://github.com/dergachoff/drift-doctor/blob/main/LICENSE)
