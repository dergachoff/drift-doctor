# drift-doctor

[![CI](https://github.com/dergachoff/drift-doctor/actions/workflows/ci.yml/badge.svg)](https://github.com/dergachoff/drift-doctor/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/drift-doctor)](https://www.npmjs.com/package/drift-doctor)
[![Release](https://img.shields.io/github/v/release/dergachoff/drift-doctor?color=16877a)](https://github.com/dergachoff/drift-doctor/releases/latest)
[![License](https://img.shields.io/badge/license-MIT-blue)](https://github.com/dergachoff/drift-doctor/blob/main/LICENSE)

## “Wait, where did my deploy skill go?”

Claude Code hits its limit. You open Codex. The code is right there. Your tools? Some of them took the day off.

**drift-doctor shows what changes when you switch coding agents.** Run it in the project you’re working on.

```sh
npx drift-doctor --compare claude codex
```

Read-only · Node.js 20+ · No API key · No setup files to create

```text
   ──     ▄██████▄      D R I F T  /  D O C T O R
 ━━━▄▄▄▄██▀  ✚  ▀██▄▄   Claude Code  →  Codex
  ▀▀◉▀▀▀▀▀▀▀▀▀▀▀◉▀▀▀    Local scan  ·  Read only

This project
  Only in Claude Code
    Skills  deploy
    MCP     analytics

Global
  Different
    Hooks   PreToolUse
  Disabled in Codex
    MCP     old-logs
```

**What would you fix first?** In this example, Codex is missing the project’s `deploy` skill. Both agents have a hook that runs before a tool call, but the commands differ. Check that hook before you ship. Leave `old-logs` off if you retired it.

Prefer the [signed GitHub tag](https://github.com/dergachoff/drift-doctor/releases/tag/v0.1.0)? Run `npx github:dergachoff/drift-doctor#v0.1.0 --tui`.

## Sound familiar?

| What you see | What drift-doctor checks |
|-|-|
| “I updated the skill yesterday.” | Do the agents read different copies of `SKILL.md`? |
| “It ignores my rules.” | Which file wins? Does the whole file fit? |
| “It worked in the other repo.” | Is that tool available globally or only in one project? |
| “The hook is there. Why does nothing happen?” | Is the script missing? Does the agent know that event? |

## Try the terminal picker

```sh
npx drift-doctor --tui
```

Press **Enter** to scan this folder. Use **← →** to switch between global settings and project results. Use **↑ ↓** to see the files behind a difference.

Want to check more projects? Press **R** to list recent folders, then **Space** to pick them. Try the repo root and a subfolder together. A second rules file can push you over the instruction limit.

| Key | Action |
|-|-|
| **F** / **T** | Change the agent you’re switching from or to |
| **X** | Swap the two agents |
| **A** | Select all folders or clear the selection |
| **Esc** / **Q** | Go back or quit |

## Use it often?

```sh
npm install -g drift-doctor
```

| I want to… | Run |
|-|-|
| Check my setup | `drift-doctor` |
| Compare two agents | `drift-doctor --compare claude codex` |
| See my recent folders | `drift-doctor --recent` |
| Set up a new agent | `drift-doctor --target codex` |
| Give my agent a report | `drift-doctor --compare claude codex --json` |

The first agent is the one you’re leaving. Use a command name like `claude` or an adapter ID like `claude-code`.

To compare several folders in one go, name each one. Add `--project .` to include your current folder.

```sh
drift-doctor --compare claude codex --project ~/work/api --project ~/work/web
```

You’ll see shared settings once. Each folder gets its own list of differences.

## Let your agent help

After installing, paste this into your coding agent.

> Run `drift-doctor --compare claude codex --json` in this repo. Show me what I’ll miss in Codex. Start with missing tools and safety hooks. Flag anything you couldn’t verify. Show me the files you’d change before editing. Keep disabled tools off.

[Agent instructions](https://github.com/dergachoff/drift-doctor/blob/main/SKILL.md) · [Report a missed difference](https://github.com/dergachoff/drift-doctor/issues/new)

## What stays private?

The default scan reads local files and checks installed tool versions. It never edits your settings, starts MCP servers or runs your hooks. Run it in an environment you trust.

- **Recent folders** are opt-in. Only **R** and `--recent` read Claude Code’s `history.jsonl` and Codex’s `session_index.jsonl`. Those files may contain prompts and titles. The list shows existing folders, dates and agent names. It skips entries without a usable path or date.
- **Online checks** require `--live`. This looks up locked skills on public GitHub repositories without using your GitHub token.
- **Reports** can include local paths and tool names. Review them before sharing. Replace private details with examples when filing an issue.

## Does it support my agent?

**25 adapters**, including Claude Code, Codex, OpenCode, Cursor, VS Code, GitHub Copilot CLI and Gemini CLI. Each report shows which checks ran. An unknown result means the tool couldn’t verify that part of your setup.

<details>
<summary>All agents and coverage limits</summary>

Claude Code · Codex · OpenCode · Cursor CLI · GitHub Copilot CLI · VS Code Agent · Gemini CLI · OMP · Pi · Cline CLI · Kiro CLI · Qwen Code · Kilo Code · Goose · Crush · Continue CLI · Devin CLI · Devin Desktop · Kimi Code · Command Code · Aider · ZCode · Letta Code · DeepSeek Harness · Antigravity CLI

See the [adapter table](https://github.com/dergachoff/drift-doctor/blob/main/lib/data/clis.json) for exact versions and sources. Newer releases are marked `assumed`. An unavailable agent blocks comparison.

- The general scan checks skill locks, broken links and supported memory metadata. It never compares memory contents.
- A comparison checks just the two agents you chose. It compares skill manifests, instructions, hook declarations and MCP launch settings.
- Claude Code local MCP entries use the exact folder. Codex MCP checks cover named TOML server tables in user and selected-folder configs.
- A matching setup can still behave differently. The scan cannot prove a server is signed in or a hook ran. Plugins, trust settings, managed policies, imports and extra skill files can change the result.

</details>

<details>
<summary>JSON, exit codes and checking a fix</summary>

Terminals get text. Pipes get JSON. Use `--pretty` or `--json` to choose the format.

| Question | JSON field |
|-|-|
| Can I compare these agents? | `comparison.blockers` and `comparison.surfaces` |
| What differs? | `comparison.items` |
| What changes across projects? | `global` and `projects[].comparison.items` |
| Where do I fix it? | `findings[].evidence` and `findings[].suggestedFix` |
| How do I set up the new agent? | `bootstrap.steps` |
| Are the instructions too long? | `loadPaths[].overBudget` |

The JSON scope `user` means global. Multi-project output includes confirmed errors for each folder. Run a single-folder scan for full details.

To check a fix, rerun from the same folder with the same version.

```sh
before=$(mktemp)
drift-doctor --json > "$before"
# Make your changes here.
drift-doctor --since "$before"
rm "$before"
```

`--since` compares findings. To verify a switch, compare the items before and after. Use `--since` and `--live` separately from `--project`.

Exit codes are **0** for no confirmed errors, **1** for confirmed errors and **2** for a command error. Differences and unknowns alone do not fail CI.

</details>

## Contributing

Include your OS, agent versions, command and a small example when [reporting a problem](https://github.com/dergachoff/drift-doctor/issues/new).

From a checkout, run `node bin/drift-doctor.js --help`. Tests need Git. Run `npm ci`, `npm test`, `npm run lint` and `npm run typecheck`.

Adding an agent? Start with the [adapter table](https://github.com/dergachoff/drift-doctor/blob/main/lib/data/clis.json) and a [coverage fixture](https://github.com/dergachoff/drift-doctor/blob/main/test/fixtures/adapters.json). Include the source URL and verification date. Preserve older versions in `variants`. Use `npm run releases` and `npm run adapter-diff -- <adapter-id> <target-ref>` to find changes, then verify them against the agent.

[MIT license](https://github.com/dergachoff/drift-doctor/blob/main/LICENSE)
