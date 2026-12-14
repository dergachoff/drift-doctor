---
name: drift-doctor
description: Diagnose or bootstrap a multi-CLI agent coding setup with drift-doctor. Use when the user asks what an agent loads, wants a new agent to match their workflow, switches harnesses, or suspects stale skills, rules, MCP, hooks, or memory wiring. Runs read-only; target plans tell the invoking agent what to inspect or configure.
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

For a new-agent setup, identify the current harness, select its exact id from
`coverage.clis[]`, then run:

```
npx -y drift-doctor --target <current-cli-id>
```

Do not infer the id from the model or map model roles. Use the harness running
this skill. If its id is absent or ambiguous, report that boundary instead of
guessing.

For a switch, run `drift-doctor --compare FROM TO`. Use repeated
`--project DIR` arguments for explicitly selected folders. For multiple
folders, read shared `global` items once and then `projects[].comparison.items`.
A single folder uses `comparison.items`. Preserve deliberate differences in
scope and disabled integrations. Check `overBudget` before assuming a shared
rule file fits both tools. Only use `--recent` for requested folder discovery.
It reads local histories containing private prompts and returns paths, dates
and agent names. Do not automatically scan every returned path.

Before applying a fix or target plan, store that JSON stdout in a temporary
file outside the repository. After the change, prove the result with:

```
npx -y drift-doctor --target <current-cli-id> --since <prior-report-path>
```

Remove the temporary report after verification. Do not commit it.

For stale-skill questions, opt into public GitHub checks explicitly:

```
npx -y drift-doctor --live
```

This stays read-only and unauthenticated. Review grouped maintenance actions;
do not update or remove skills automatically.

## Acting on the report

- `loadPaths[]` — what each CLI would load per scope (`loads` +
  `reason`). Report the static evidence and any limits on coverage.
- `skills[]` — discovered skill manifests from the checked roots. Same-name copies
  appear as advisory `skills` findings; do not guess which copy is newer.
- `skillUpdates.actions[]` — with `--live`, local lock/disk state composed with
  upstream current, changed, removed, or unknown state and grouped by scope.
  Act once per group, review upstream changes first, and leave unknown/private
  sources untouched.
- `memoryRepositories[]` — metadata-only Git provenance for agent memory:
  active path, backend, origin/mirror configuration, and required hooks. Never
  inspect memory files, Git status/history, remote values, or sync state to
  fill in anything the report leaves unknown.
- `findings[]` — each has `check`, `kind`, `severity`, `confidence`,
  `evidence`, `message`, and `suggestedFix`, plus check-specific context
  (`path`, `cli`, `server`, `event`, `hops`, `definitions`, `source`,
  `verified`). Evidence entries carry a file path and, for JSON, an RFC 6901
  pointer. The schema versions with the report's `version` field.
- `bootstrap` — the current harness's target setup. Follow `steps[]` in order.
  Apply a `configure` step only at its named destination, preserve the cited
  peer evidence, and never overwrite an existing file. A `resolve-finding`
  step needs the same user judgment as the underlying finding. An `inspect`
  step is an explicit unknown, not permission to guess. Finish with the
  `verify` rerun.
- `comparison` — checked differences for `--compare FROM TO`; unknown means the
  static evidence cannot prove equivalence.
- `changes` — structured `resolved`, `introduced`, and `unchanged` results from
  `--since`. An `unknown` status means coverage changed, so no resolution was
  proven; rerun with the same checked harnesses and surfaces.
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
- Never copy raw MCP URLs, arguments, environment values, or hook handler
  commands into chat or a new config. Preserve references and secret names.
- Never read or copy agent memory contents or remote values. Memory provenance
  is intentionally metadata-only.
- The tool is static: it cannot tell whether a hook fired recently or
  an MCP server answers. Don't claim otherwise.
