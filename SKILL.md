---
name: drift-doctor
description: Diagnose a multi-CLI agent coding setup (Claude Code, opencode, ...) with drift-doctor. Use when the user asks which rule files an agent actually loads, suspects shadowed or duplicated agent rules, has broken MCP server or hook wiring across CLI configs, or wants an agent-setup health check. Runs read-only; findings include suggested fixes the agent applies itself.
---

# drift-doctor

Read-only diagnostic for multi-CLI agent coding setups. Reports what
each CLI would actually load per scope and what is broken, shadowed, or
duplicated. Never writes to the user's setup.

## Run

```
npx -y drift-doctor
```

JSON report on stdout. Exit codes: `0` = no confirmed errors, `1` =
confirmed errors, `2` = tool error (report the stderr message to the user,
do not retry in a loop). Advisory warnings still appear in the report. Use
`--pretty` only when a human reads the output directly; parse the JSON
otherwise.

## Acting on the report

- `loadPaths[]` — what each CLI would load per scope (`loads` +
  `reason`). Present this as ground truth when the user asks "what does
  my agent read".
- `skills[]` — discovered skill manifests from the checked roots. Same-name copies
  appear as advisory `skills` findings; do not guess which copy is newer.
- `findings[]` — each has `check`, `kind`, `severity`, `confidence`,
  `evidence`, `message`, and `suggestedFix`, plus check-specific context
  (`path`, `cli`, `server`, `event`, `hops`, `definitions`, `source`,
  `verified`). Evidence entries carry a file path and, for JSON, an RFC 6901
  pointer. The schema versions with the report's `version` field.
- Apply fixes through your own tools, one finding at a time, after
  showing the user the finding and its `suggestedFix`. Do not batch-
  apply silently: several kinds (shadowing, drifted MCP servers) have a
  legitimate intentional reading the user must rule on.
- Findings cite the data table's `verified` date. If the user's CLI
  version is newer than that date, re-check the cited `source` URL
  before "fixing" an `unknown-event` finding — it may target a newer
  release.

## Boundaries

- Never edit files based on `loadPaths` alone; only `findings` assert
  something is broken.
- Env values in MCP configs are never read; don't work around that.
- The tool is static: it cannot tell whether a hook fired recently or
  an MCP server answers. Don't claim otherwise.
