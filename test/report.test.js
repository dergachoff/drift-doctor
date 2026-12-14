import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, sep } from "node:path";
import test from "node:test";
import { formatPretty, runReport } from "../lib/report.js";
import { makeLinks, makeTree } from "./helpers.js";

const EMPTY_HOME = join(tmpdir(), "drift-doctor-no-such-home");
const SUPPORTED_PATH = makeTree({ claude: "", opencode: "" });

/** @param {string} path */
function versionOutput(path) {
	return basename(path) === "opencode" ? "1.18.9" : "2.1.220 (Claude Code)";
}

/** @param {string} path */
function codexClaudeVersion(path) {
	return basename(path) === "codex" ? "0.146.0" : "2.1.220 (Claude Code)";
}

/**
 * @param {string} cwd
 */
function run(cwd) {
	return runReport({
		cwd,
		homeDir: EMPTY_HOME,
		pathEnv: SUPPORTED_PATH,
		runVersion: versionOutput,
		env: {},
	});
}

const pkg = JSON.parse(
	readFileSync(new URL("../package.json", import.meta.url), "utf8"),
);

test("report carries version, cwd, coverage, load paths, and well-formed findings", () => {
	const cwd = makeTree({
		"AGENTS.md": "real rules",
		"CLAUDE.md": "different rules",
		"opencode.json": "{ not json",
	});
	const report = run(cwd);
	assert.equal(report.version, pkg.version);
	assert.equal(report.cwd, cwd);
	assert.equal(report.coverage.detected, 2);
	assert.equal(report.coverage.checked, 2);
	assert.deepEqual(report.coverage.checks, [
		"load-paths",
		"shadowing",
		"symlinks",
		"mcp",
		"hooks",
	]);
	assert.ok(report.loadPaths.length > 0);
	assert.ok(Array.isArray(report.skills));

	assert.ok(report.findings.length >= 2);
	const checks = new Set(report.findings.map((f) => f.check));
	assert.ok(checks.has("shadowing"));
	assert.ok(checks.has("mcp"));
	for (const finding of report.findings) {
		assert.equal(typeof finding.check, "string");
		assert.equal(typeof finding.kind, "string");
		assert.ok(["error", "warning"].includes(finding.severity));
		assert.ok(["confirmed", "inferred"].includes(finding.confidence));
		assert.ok(finding.evidence.length > 0);
		assert.ok(finding.evidence.every((item) => item.path));
		assert.equal(typeof finding.message, "string");
		assert.equal(typeof finding.suggestedFix, "string");
	}
});

test("clean tree produces no findings", () => {
	const cwd = makeTree({ "AGENTS.md": "rules" });
	const report = run(cwd);
	assert.deepEqual(report.findings, []);
});

test("pretty format renders verdict, symptoms, and load paths", () => {
	const cwd = makeTree({ "opencode.json": "{ not json" });
	const out = formatPretty(run(cwd));
	assert.match(out, /✗ 1 finding — you're sideways/);
	assert.match(out, /symptoms/);
	assert.match(out, /✗ error · confirmed · mcp {2}/);
	assert.match(out, /fix: /);
	assert.match(out, /coverage/);
	assert.match(out, /2 of 2 detected CLIs checked/);
	assert.match(out, /checks: load-paths, shadowing, symlinks, mcp, hooks/);
	assert.match(out, /load paths/);
});

test("pretty verdict separates confirmed errors from advisories", () => {
	const cwd = makeTree({ "opencode.json": "{ not json" });
	const report = run(cwd);
	report.findings.push({
		check: "skills",
		kind: "collision",
		name: "deploy",
		evidence: [{ path: "/repo/SKILL.md" }, { path: "/home/SKILL.md" }],
		message: "same-name skill",
		suggestedFix: "choose one",
		severity: "warning",
		confidence: "confirmed",
	});

	assert.match(formatPretty(report), /✗ 1 confirmed error · 1 advisory/);
});

test("pretty format celebrates a clean run", () => {
	const cwd = makeTree({ "AGENTS.md": "rules" });
	const out = formatPretty(run(cwd));
	assert.match(out, /✓ 0 findings across 2 of 2 detected CLIs/);
	assert.ok(!out.includes("symptoms"));
});

test("older unverified installed versions are reported but not checked", () => {
	const cwd = makeTree({ "AGENTS.md": "rules" });
	const report = runReport({
		cwd,
		homeDir: EMPTY_HOME,
		pathEnv: SUPPORTED_PATH,
		runVersion: (path) =>
			basename(path) === "opencode" ? "1.17.0" : versionOutput(path),
		env: {},
	});

	assert.equal(report.coverage.detected, 2);
	assert.equal(report.coverage.checked, 1);
	assert.ok(report.loadPaths.every((entry) => entry.cli !== "opencode"));
	assert.match(formatPretty(report), /1 of 2 detected CLIs checked/);
});

test("config for a newer release is diagnosed and labeled assumed", () => {
	const cwd = makeTree({ ".git/HEAD": "" });
	const codexHome = makeTree({
		"config.toml": 'project_doc_fallback_filenames = ["CLAUDE.md"',
	});
	const codexPath = makeTree({ codex: "" });
	const report = runReport({
		cwd,
		homeDir: EMPTY_HOME,
		pathEnv: codexPath,
		runVersion: () => "codex-cli 0.178.0",
		env: { CODEX_HOME: codexHome },
	});

	const codex = report.coverage.clis.find((cli) => cli.id === "codex");
	assert.equal(report.coverage.checked, 1);
	assert.equal(codex?.assumed, true);
	assert.ok(codex?.checkedSurfaces.length);
	assert.ok(report.loadPaths.some((entry) => entry.cli === "codex"));
	const targeted = runReport({
		cwd,
		homeDir: EMPTY_HOME,
		pathEnv: codexPath,
		runVersion: () => "codex-cli 0.178.0",
		env: { CODEX_HOME: codexHome },
		targetId: "codex",
	});
	assert.equal(targeted.bootstrap?.target.assumed, true);
	assert.match(
		formatPretty(targeted),
		/checked 0\.178\.0 \(assumed from 0\.177\.4\)/,
	);
	assert.match(
		formatPretty(report),
		/Codex 0\.178\.0 \(assumed from 0\.177\.4\)/,
	);
});

test("config for an older unverified CLI is not diagnosed", () => {
	const cwd = makeTree({ ".git/HEAD": "" });
	const codexHome = makeTree({
		"config.toml": 'project_doc_fallback_filenames = ["CLAUDE.md"',
	});
	const codexPath = makeTree({ codex: "" });
	const report = runReport({
		cwd,
		homeDir: EMPTY_HOME,
		pathEnv: codexPath,
		runVersion: () => "codex-cli 0.145.0",
		env: { CODEX_HOME: codexHome },
	});

	assert.deepEqual(report.findings, []);
	assert.equal(
		report.coverage.clis.find((cli) => cli.id === "codex")?.status,
		"unverified-version",
	);
});

test("old Cursor reports unsupported configured surfaces", () => {
	const cwd = makeTree({
		".agents/skills/review/SKILL.md": "",
		".git/HEAD": "ref: refs/heads/main",
		"AGENTS.md": "rules",
	});
	const homeDir = makeTree({ ".cursor/hooks.json": "{}" });
	const cursorPath = makeTree({ "cursor-agent": "" });
	const report = runReport({
		cwd,
		homeDir,
		pathEnv: cursorPath,
		runVersion: () => "2025.09.18-7ae6800",
		env: {},
	});
	const out = formatPretty(report, { homeDir });

	assert.deepEqual(
		report.findings.map(({ check, severity, confidence }) => ({
			check,
			severity,
			confidence,
		})),
		[
			{
				check: "compatibility",
				severity: "warning",
				confidence: "confirmed",
			},
			{
				check: "compatibility",
				severity: "warning",
				confidence: "confirmed",
			},
		],
	);
	assert.ok(
		out.includes(
			report.coverage.clis.find((cli) => cli.id === "cursor")?.name ?? "Cursor",
		),
	);
	assert.deepEqual(
		report.coverage.clis.find((cli) => cli.id === "cursor")
			?.unsupportedSurfaces,
		["hooks", "skills"],
	);
});

test("current Cursor checks hooks and standard skill roots", () => {
	const cwd = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		"AGENTS.md": "rules",
		".cursor/hooks.json": JSON.stringify({
			version: 1,
			hooks: {
				sessionStart: [{ command: "node .cursor/hooks/start.js" }],
			},
		}),
		".cursor/hooks/start.js": "",
		".agents/skills/review/SKILL.md":
			"---\nname: review\ndescription: Review a change.\n---\n",
	});
	const cursorPath = makeTree({ "cursor-agent": "", node: "" });
	const report = runReport({
		cwd,
		homeDir: EMPTY_HOME,
		pathEnv: cursorPath,
		runVersion: () => "2026.07.23-e383d2b",
		env: {},
	});
	const cursor = report.coverage.clis.find((cli) => cli.id === "cursor");

	assert.deepEqual(cursor?.checkedSurfaces, [
		"rules-root-files",
		"mcp",
		"hooks-json",
		"skills-local",
	]);
	assert.deepEqual(
		report.skills
			.filter((skill) => skill.cli === "cursor")
			.map(({ name }) => name),
		["review"],
	);
	assert.deepEqual(report.findings, []);
});

test("Devin checks native JSONC MCP, hooks, rules, and skills together", () => {
	const cwd = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		"AGENTS.md": "rules",
		".devin/config.json": `{
			// Native Devin config is JSONC.
			"mcpServers": { "pre-migration": { "command": "node", "args": ["server.js"] } },
			"hooks": {
				"PreToolUse": [{ "hooks": [{ "type": "command", "command": "node .devin/hook.js" }] }]
			}
		}`,
		".devin/mcp_config.json": `{
			// Exact 3000.3.22 post-migration location.
			"mcpServers": { "local": { "command": "node", "args": ["server.js"] } }
		}`,
		".devin/hook.js": "",
		".agents/skills/review/SKILL.md":
			"---\nname: manifest-label\ndescription: Review a change.\n---\n",
	});
	const homeDir = makeTree({});
	const pathEnv = makeTree({ devin: "", node: "" });
	const report = runReport({
		cwd,
		homeDir,
		pathEnv,
		runVersion: () => "devin 3000.3.22 (d5152ff5)",
		env: {},
		targetId: "devin-cli",
	});
	const devin = report.coverage.clis.find((cli) => cli.id === "devin-cli");

	assert.deepEqual(devin?.checkedSurfaces, [
		"rules-core",
		"mcp-native",
		"hooks",
		"skills-local",
	]);
	assert.deepEqual(report.findings, []);
	assert.ok(
		report.skills.some(
			(skill) => skill.cli === "devin-cli" && skill.name === "review",
		),
	);
	assert.deepEqual(
		report.bootstrap?.surfaces
			.find((surface) => surface.name === "mcp" && surface.scope === "project")
			?.evidence.map(({ path }) => path),
		[join(cwd, ".devin/mcp_config.json"), join(cwd, ".devin/config.json")],
	);
});

test("Devin Desktop reports legacy Windsurf state that needs migration", () => {
	const cwd = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		".windsurf/hooks.json": "{}",
	});
	const homeDir = makeTree({
		"Library/Application Support/Windsurf/User/settings.json": "{}",
		".windsurf/extensions/extensions.json": "[]",
		".codeium/windsurf/memories/global_rules.md": "old rules",
		".codeium/windsurf/global_workflows/legacy.md": "old workflow",
	});
	const pathEnv = makeTree({ "devin-desktop": "" });
	const report = runReport({
		cwd,
		homeDir,
		pathEnv,
		platform: "darwin",
		runVersion: () => "1.126.0\nbuild-id\narm64",
		env: {},
	});

	assert.deepEqual(
		report.findings.flatMap((finding) =>
			finding.check === "compatibility" && finding.cli === "devin-desktop"
				? [finding.surface]
				: [],
		),
		["desktop-windsurf-user-data", "desktop-windsurf-extensions"],
	);
	const migrations = report.findings.filter(
		(finding) => finding.kind === "migration-needed",
	);
	assert.equal(migrations.length, 2);
	assert.ok(
		migrations.every(
			(finding) =>
				finding.severity === "warning" && finding.confidence === "confirmed",
		),
	);
});

test("Devin Desktop suppresses migration findings when current state exists", () => {
	const cwd = makeTree({ ".git/HEAD": "ref: refs/heads/main" });
	const homeDir = makeTree({
		"Library/Application Support/Windsurf/User/settings.json": "{}",
		"Library/Application Support/Devin/User/settings.json": "{}",
		".windsurf/extensions/extensions.json": "[]",
		".devin/extensions/extensions.json": "[]",
	});
	const report = runReport({
		cwd,
		homeDir,
		pathEnv: makeTree({ "devin-desktop": "" }),
		platform: "darwin",
		runVersion: () => "1.126.0\nbuild-id\narm64",
		env: {},
	});

	assert.equal(
		report.findings.filter((finding) => finding.kind === "migration-needed")
			.length,
		0,
	);
});

test("Devin Desktop checks local ACP launchers without exposing config values", () => {
	const cwd = makeTree({ ".git/HEAD": "ref: refs/heads/main" });
	const homeDir = makeTree({
		".windsurf/acp/registry.json": JSON.stringify({
			version: "1.0.0",
			agents: [
				{
					id: "codex-acp",
					name: "Codex",
					version: "1.0.0",
					description: "Local agent",
					distribution: {
						binary: {
							"darwin-aarch64": {
								archive: "",
								cmd: "sentinel-secret-command",
							},
						},
					},
				},
			],
		}),
	});
	const report = runReport({
		cwd,
		homeDir,
		pathEnv: makeTree({ "devin-desktop": "" }),
		runVersion: () => "1.126.0\nbuild-id\narm64",
		env: {},
		platform: "darwin",
		arch: "arm64",
		targetId: "devin-desktop",
	});
	const finding = report.findings.find(
		(entry) => entry.check === "agents" && entry.kind === "missing-binary",
	);

	assert.equal(finding?.severity, "error");
	assert.ok(!JSON.stringify(report).includes("sentinel-secret-command"));
	assert.ok(
		report.bootstrap?.surfaces.some(
			(surface) =>
				surface.coverage === "agents-acp-registry" &&
				surface.state === "declared",
		),
	);
});

test("state-only Devin Desktop coverage gives a migration-first target step", () => {
	const cwd = makeTree({ ".git/HEAD": "ref: refs/heads/main" });
	const homeDir = makeTree({ ".windsurf/argv.json": "{}" });
	const report = runReport({
		cwd,
		homeDir,
		pathEnv: "",
		env: {},
		targetId: "devin-desktop",
	});

	assert.equal(
		report.coverage.clis.find((cli) => cli.id === "devin-desktop")?.status,
		"state-only",
	);
	assert.match(formatPretty(report), /Configuration exists at .*argv\.json/);
	assert.deepEqual(
		report.bootstrap?.steps.map((s) => s.action),
		["inspect", "verify"],
	);
});

test("target bootstrap turns verified Cursor state into an ordered setup plan", () => {
	const cwd = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		"AGENTS.md": "rules",
	});
	const homeDir = makeTree({
		".agents/skills/review/SKILL.md": "",
		".cursor/hooks.json": "{}",
		".cursor/mcp.json": JSON.stringify({
			mcpServers: { memory: { url: "https://example.test/mcp" } },
		}),
	});
	const cursorPath = makeTree({ "cursor-agent": "" });
	const report = runReport({
		cwd,
		homeDir,
		pathEnv: cursorPath,
		runVersion: () => "2025.09.18-7ae6800",
		env: {},
		targetId: "cursor",
	});

	assert.equal(report.bootstrap?.status, "needs-attention");
	assert.deepEqual(
		report.bootstrap?.surfaces.map(({ name, scope, state }) => ({
			name,
			scope,
			state,
		})),
		[
			{ name: "rules", scope: "project", state: "loaded" },
			{ name: "mcp", scope: "project", state: "not-configured" },
			{ name: "mcp", scope: "user", state: "declared" },
			{ name: "hooks", scope: undefined, state: "unsupported" },
			{ name: "skills", scope: undefined, state: "unsupported" },
		],
	);
	assert.deepEqual(
		report.bootstrap?.steps.map(({ action }) => action),
		["resolve-finding", "resolve-finding", "verify"],
	);
	const pretty = formatPretty(report, { homeDir });
	assert.match(pretty, /target setup · Cursor CLI/);
	assert.match(pretty, /setup diagnostic:/);
	assert.doesNotMatch(pretty, /symptoms|load paths/);
});

test("target bootstrap proposes only missing surfaces evidenced by checked peers", () => {
	const cwd = makeTree({ "AGENTS.md": "shared rules" });
	const report = runReport({
		cwd,
		homeDir: EMPTY_HOME,
		pathEnv: SUPPORTED_PATH,
		runVersion: versionOutput,
		env: {},
		targetId: "claude-code",
	});

	assert.equal(report.bootstrap?.status, "unknown");
	assert.deepEqual(
		report.bootstrap?.steps.map(({ action, surface }) => ({ action, surface })),
		[
			{ action: "configure", surface: "rules" },
			{ action: "inspect", surface: "mcp" },
			{ action: "verify", surface: undefined },
		],
	);
	assert.match(
		report.bootstrap?.steps[0].instruction ?? "",
		/new .*CLAUDE\.md|create .*CLAUDE\.md/i,
	);
	assert.equal(report.bootstrap?.steps[0].evidence?.length, 1);
});

test("target bootstrap excludes another adapter's finding on a shared path", () => {
	const cwd = makeTree({
		"AGENTS.md": "opencode rules",
		"CLAUDE.md": "claude rules",
	});
	const report = runReport({
		cwd,
		homeDir: EMPTY_HOME,
		pathEnv: SUPPORTED_PATH,
		runVersion: versionOutput,
		env: {},
		targetId: "claude-code",
	});

	assert.ok(report.findings[0] && "cli" in report.findings[0]);
	assert.equal(report.findings[0].cli, "opencode");
	assert.deepEqual(
		report.bootstrap?.steps.map(({ action }) => action),
		["inspect", "verify"],
	);
});

test("target bootstrap excludes cross-agent skill collisions the target does not load", () => {
	const manifest =
		"---\nname: review\ndescription: Review the current changes.\n---\n";
	const cwd = makeTree({ ".git/HEAD": "ref: refs/heads/main" });
	const homeDir = makeTree({
		".agents/skills/review/SKILL.md": manifest,
		".claude/skills/review/SKILL.md": `${manifest}different body\n`,
	});
	const report = runReport({
		cwd,
		homeDir,
		pathEnv: makeTree({ codex: "", code: "" }),
		runVersion: (path) => (basename(path) === "codex" ? "0.146.0" : "1.130.0"),
		env: {},
		targetId: "codex",
	});

	assert.ok(
		report.findings.some(
			(finding) => finding.check === "skills" && finding.kind === "collision",
		),
	);
	assert.ok(
		report.bootstrap?.steps.every(
			(step) => step.action !== "resolve-finding" || step.check !== "skills",
		),
	);
});

test("target bootstrap groups same-name skill collision actions", () => {
	const cwd = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		".agents/skills/alpha/SKILL.md":
			"---\nname: alpha\ndescription: Project alpha.\n---\n",
		".agents/skills/beta/SKILL.md":
			"---\nname: beta\ndescription: Project beta.\n---\n",
	});
	const homeDir = makeTree({
		".agents/skills/alpha/SKILL.md":
			"---\nname: alpha\ndescription: User alpha.\n---\n",
		".agents/skills/beta/SKILL.md":
			"---\nname: beta\ndescription: User beta.\n---\n",
		".claude/skills/.keep": "",
	});
	makeLinks(homeDir, {
		".claude/skills/alpha": join(homeDir, ".agents", "skills", "alpha"),
		".claude/skills/beta": join(homeDir, ".agents", "skills", "beta"),
	});
	const report = runReport({
		cwd,
		homeDir,
		pathEnv: makeTree({ codex: "", code: "" }),
		runVersion: (path) => (basename(path) === "codex" ? "0.146.0" : "1.130.0"),
		env: {},
		targetId: "codex",
	});
	const collisionSteps = report.bootstrap?.steps.filter(
		(step) => step.action === "resolve-finding" && step.check === "skills",
	);

	assert.equal(collisionSteps?.length, 1);
	assert.match(collisionSteps?.[0].instruction ?? "", /2 same-name/);
	assert.match(collisionSteps?.[0].instruction ?? "", /alpha, beta/);
	assert.equal(collisionSteps?.[0].evidence?.length, 6);
	assert.ok(
		collisionSteps?.[0].evidence?.some(({ path }) =>
			path.endsWith(join(".claude", "skills", "alpha", "SKILL.md")),
		),
	);
});

test("target bootstrap preserves user scope from peer evidence", () => {
	const cwd = makeTree({});
	const homeDir = makeTree({
		".config/opencode/AGENTS.md": "user rules",
		".config/opencode/opencode.json": JSON.stringify({
			mcp: { memory: { type: "remote", url: "https://example.test/mcp" } },
		}),
	});
	const report = runReport({
		cwd,
		homeDir,
		pathEnv: SUPPORTED_PATH,
		runVersion: versionOutput,
		env: {},
		targetId: "claude-code",
	});
	const configure = report.bootstrap?.steps.filter(
		({ action }) => action === "configure",
	);

	assert.equal(configure?.length, 2);
	assert.ok(
		configure?.[0].instruction.includes(join(homeDir, ".claude", "CLAUDE.md")),
	);
	assert.ok(configure?.[1].instruction.includes(join(homeDir, ".claude.json")));
});

test("target bootstrap attributes a broken config without exposing its values", () => {
	const cwd = makeTree({
		"AGENTS.md": "rules",
		"opencode.json": "{ secret: not-json",
	});
	const report = runReport({
		cwd,
		homeDir: EMPTY_HOME,
		pathEnv: SUPPORTED_PATH,
		runVersion: versionOutput,
		env: {},
		targetId: "opencode",
	});

	assert.equal(report.bootstrap?.status, "needs-attention");
	assert.equal(
		report.bootstrap?.surfaces.find(({ name }) => name === "mcp")?.state,
		"not-configured",
	);
	assert.equal(report.bootstrap?.steps[0].action, "resolve-finding");
	assert.equal(report.bootstrap?.steps[0].severity, "error");
	assert.ok(!JSON.stringify(report.bootstrap).includes("not-json"));
});

test("target bootstrap recognizes Antigravity bare hook declarations", () => {
	const cwd = makeTree({
		".agents/hooks.json": JSON.stringify({ setup: { Stop: [] } }),
	});
	const report = runReport({
		cwd,
		homeDir: EMPTY_HOME,
		pathEnv: makeTree({ agy: "" }),
		runVersion: () => "1.1.8",
		env: {},
		targetId: "antigravity-cli",
	});
	const hooks = report.bootstrap?.surfaces.find(
		(surface) => surface.name === "hooks" && surface.scope === "project",
	);

	assert.equal(hooks?.state, "declared");
	assert.deepEqual(hooks?.evidence, [
		{ path: join(cwd, ".agents", "hooks.json") },
	]);
});

test("target bootstrap recognizes Cline script hooks and cwd rules", () => {
	const root = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		"AGENTS.md": "shared root rules",
		"nested/.cline/hooks/TaskStart.js": "process.exit(0)",
	});
	const cwd = join(root, "nested");
	const report = runReport({
		cwd,
		homeDir: EMPTY_HOME,
		pathEnv: makeTree({ cline: "", opencode: "", node: "" }),
		runVersion: (path) => (basename(path) === "cline" ? "3.0.47" : "1.18.9"),
		env: {},
		targetId: "cline-cli",
	});
	const hooks = report.bootstrap?.surfaces.find(
		(surface) => surface.name === "hooks" && surface.scope === "project",
	);
	const ruleStep = report.bootstrap?.steps.find(
		(step) => step.action === "configure" && step.surface === "rules",
	);

	assert.equal(hooks?.state, "declared");
	assert.deepEqual(hooks?.evidence, [
		{ path: join(cwd, ".cline", "hooks", "TaskStart.js") },
	]);
	assert.ok(ruleStep?.instruction.includes(join(cwd, "AGENTS.md")));
});

test("target bootstrap recognizes Goose YAML extensions", () => {
	const cwd = makeTree({});
	const homeDir = makeTree({
		".config/goose/config.yaml": `extensions:
  memory:
    enabled: true
    type: streamable_http
    name: memory
    uri: https://example.test/mcp
`,
	});
	const report = runReport({
		cwd,
		homeDir,
		pathEnv: makeTree({ goose: "" }),
		runVersion: () => " 1.45.0",
		env: {},
		platform: "linux",
		targetId: "goose",
	});
	const mcp = report.bootstrap?.surfaces.find(
		(surface) => surface.name === "mcp" && surface.scope === "user",
	);

	assert.equal(mcp?.state, "declared");
	assert.deepEqual(mcp?.evidence, [
		{ path: join(homeDir, ".config", "goose", "config.yaml") },
	]);
});

test("target bootstrap recognizes Continue YAML list servers and inline rules", () => {
	const cwd = makeTree({ "AGENTS.md": "rules" });
	const homeDir = makeTree({
		".continue/config.yaml": `name: Local
schema: v1
version: 1.0.0
rules:
  - user rule
mcpServers:
  - name: local
    command: node
`,
	});
	const report = runReport({
		cwd,
		homeDir,
		pathEnv: makeTree({ cn: "", node: "" }),
		runVersion: () => "1.5.47",
		env: {},
		targetId: "continue-cli",
	});
	const userRules = report.bootstrap?.surfaces.find(
		(surface) => surface.name === "rules" && surface.scope === "user",
	);
	const mcp = report.bootstrap?.surfaces.find(
		(surface) => surface.name === "mcp" && surface.scope === "user",
	);

	assert.equal(userRules?.state, "loaded");
	assert.equal(mcp?.state, "declared");
});

test("target bootstrap reports Pi core surfaces and legacy hooks", () => {
	const cwd = makeTree({
		"AGENTS.md": "rules",
		".pi/hooks/legacy.ts": "",
		".pi/skills/review/SKILL.md":
			"---\nname: review\ndescription: review code\n---\n",
	});
	const report = runReport({
		cwd,
		homeDir: EMPTY_HOME,
		pathEnv: makeTree({ pi: "" }),
		runVersion: () => "0.83.0",
		env: {},
		targetId: "pi",
	});

	assert.deepEqual(report.bootstrap?.surfaces, [
		{
			name: "rules",
			scope: "project",
			coverage: "rules-core",
			state: "loaded",
			evidence: [{ path: join(cwd, "AGENTS.md") }],
		},
		{
			name: "rules",
			scope: "user",
			coverage: "rules-core",
			state: "not-configured",
			evidence: [],
		},
		{
			name: "skills",
			scope: "project",
			coverage: "skills-local",
			state: "discovered",
			evidence: [{ path: join(cwd, ".pi", "skills", "review", "SKILL.md") }],
		},
		{
			name: "skills",
			scope: "user",
			coverage: "skills-local",
			state: "not-configured",
			evidence: [],
		},
		{
			name: "hooks",
			coverage: "hooks",
			state: "unsupported",
			evidence: [{ path: join(cwd, ".pi", "hooks") }],
		},
	]);
	assert.ok(
		report.bootstrap?.steps.some(
			(step) =>
				step.check === "compatibility" && /extensions/.test(step.instruction),
		),
	);
});

test("target bootstrap reports Kiro default-engine surfaces", () => {
	const cwd = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		"AGENTS.md": "rules",
		".kiro/settings/mcp.json": JSON.stringify({
			mcpServers: { docs: { url: "https://example.com/mcp" } },
		}),
		".kiro/agents/dev.json": JSON.stringify({
			hooks: { agentSpawn: [{ command: "node" }] },
		}),
		".kiro/skills/review/SKILL.md":
			"---\nname: review\ndescription: review code\n---\n",
	});
	const report = runReport({
		cwd,
		homeDir: EMPTY_HOME,
		pathEnv: makeTree({ "kiro-cli": "", node: "" }),
		runVersion: () => "kiro-cli 2.15.2",
		env: {},
		targetId: "kiro-cli",
	});

	assert.equal(report.bootstrap?.target.status, "checked");
	assert.ok(
		report.bootstrap?.surfaces.some(
			(surface) => surface.name === "rules" && surface.state === "loaded",
		),
	);
	assert.ok(
		report.bootstrap?.surfaces.some(
			(surface) => surface.name === "mcp" && surface.state === "declared",
		),
	);
	assert.ok(
		report.bootstrap?.surfaces.some(
			(surface) => surface.name === "skills" && surface.state === "discovered",
		),
	);
});

test("target bootstrap reports Qwen Code surfaces", () => {
	const cwd = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		"AGENTS.md": "rules",
		".qwen/settings.json": JSON.stringify({
			mcpServers: { docs: { httpUrl: "https://example.com/mcp" } },
			hooks: {
				SessionStart: [{ hooks: [{ type: "command", command: "node" }] }],
			},
		}),
		".agents/skills/review/SKILL.md":
			"---\nname: review\ndescription: review code\n---\n",
	});
	const report = runReport({
		cwd,
		homeDir: EMPTY_HOME,
		pathEnv: makeTree({ qwen: "", node: "" }),
		runVersion: () => "0.21.1",
		env: {},
		targetId: "qwen-code",
	});

	assert.equal(report.bootstrap?.target.status, "checked");
	assert.ok(
		report.bootstrap?.surfaces.some(
			(surface) => surface.name === "rules" && surface.state === "loaded",
		),
	);
	assert.ok(
		report.bootstrap?.surfaces.some(
			(surface) => surface.name === "mcp" && surface.state === "declared",
		),
	);
	assert.ok(
		report.bootstrap?.surfaces.some(
			(surface) => surface.name === "skills" && surface.state === "discovered",
		),
	);
});

test("target bootstrap names each Roo migration surface", () => {
	const cwd = makeTree({ "AGENTS.md": "rules" });
	const report = runReport({
		cwd,
		homeDir: EMPTY_HOME,
		pathEnv: makeTree({ kilo: "" }),
		runVersion: () => "7.4.17",
		env: {},
		targetId: "kilo-code",
	});

	assert.deepEqual(
		report.bootstrap?.surfaces
			.filter(({ state }) => state === "unsupported")
			.map(({ name, coverage }) => ({ name, coverage })),
		[
			{ name: "rules", coverage: "rules-roo" },
			{ name: "mcp", coverage: "mcp-roo" },
			{ name: "skills", coverage: "skills-roo" },
		],
	);
});

test("target bootstrap reports Crush workflow surfaces", () => {
	const cwd = makeTree({
		"AGENTS.md": "rules",
		"crush.json": JSON.stringify({
			mcp: { docs: { type: "http", url: "https://example.com/mcp" } },
			hooks: { pre_tool_use: [{ command: "node ./hook.js" }] },
		}),
		"hook.js": "",
		".crush/skills/review/SKILL.md":
			"---\nname: review\ndescription: review code\n---\n",
	});
	const report = runReport({
		cwd,
		homeDir: EMPTY_HOME,
		pathEnv: makeTree({ crush: "", node: "" }),
		runVersion: () => "crush version v0.87.0",
		env: {},
		targetId: "crush",
	});

	assert.deepEqual(
		report.bootstrap?.surfaces
			.filter(({ scope }) => scope === "project")
			.map(({ name, state }) => ({ name, state })),
		[
			{ name: "rules", state: "loaded" },
			{ name: "mcp", state: "declared" },
			{ name: "hooks", state: "declared" },
			{ name: "skills", state: "discovered" },
		],
	);
});

test("target bootstrap stays unknown on an older unverified release", () => {
	const cwd = makeTree({ "AGENTS.md": "rules" });
	const report = runReport({
		cwd,
		homeDir: EMPTY_HOME,
		pathEnv: SUPPORTED_PATH,
		runVersion: (path) =>
			basename(path) === "opencode" ? "1.17.0" : versionOutput(path),
		env: {},
		targetId: "opencode",
	});

	assert.equal(report.bootstrap?.status, "unknown");
	assert.ok(
		report.bootstrap?.surfaces.every(({ state }) => state === "unknown"),
	);
	assert.deepEqual(
		report.bootstrap?.steps.map((s) => s.action),
		["inspect", "verify"],
	);
});

test("Kimi target reports checked fixed wiring and its TOML hook boundary", () => {
	const cwd = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		"AGENTS.md": "rules",
	});
	const homeDir = makeTree({
		".kimi-code/config.toml": '[[hooks]]\nevent = "Stop"\ncommand = "true"\n',
	});
	const report = runReport({
		cwd,
		homeDir,
		pathEnv: makeTree({ kimi: "" }),
		runVersion: () => "0.31.0",
		env: {},
		targetId: "kimi-code",
	});
	const kimi = report.coverage.clis.find(({ id }) => id === "kimi-code");
	const hooks = report.bootstrap?.surfaces.find(
		({ coverage }) => coverage === "hooks-toml",
	);

	assert.deepEqual(kimi?.checkedSurfaces, [
		"rules-core",
		"mcp-native",
		"skills-local",
	]);
	assert.deepEqual(kimi?.unknownSurfaces, ["hooks-toml"]);
	assert.equal(report.bootstrap?.status, "unknown");
	assert.equal(hooks?.state, "unknown");
	assert.deepEqual(hooks?.evidence, [
		{ path: join(homeDir, ".kimi-code", "config.toml") },
	]);
	assert.equal(report.bootstrap?.steps[0].action, "inspect");
	assert.match(report.bootstrap?.steps[0].instruction ?? "", /kimi doctor/i);
	assert.match(
		formatPretty(report, { homeDir }),
		/hooks · unknown \(hooks-toml\)/,
	);
});

test("Command Code target exposes checked workflow surfaces and exact unknown boundaries", () => {
	const cwd = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		"AGENTS.md": "rules",
		".commandcode/skills/review/skill.md":
			"---\nname: review\ndescription: Review changes.\n---\n",
	});
	const homeDir = makeTree({
		".config/opencode/AGENTS.md": "peer user rules",
	});
	const report = runReport({
		cwd,
		homeDir,
		pathEnv: makeTree({ cmdc: "", opencode: "" }),
		runVersion: (path) => (basename(path) === "cmdc" ? "1.5.0" : "1.18.9"),
		env: {},
		targetId: "command-code",
	});
	const target = report.coverage.clis.find(({ id }) => id === "command-code");

	assert.deepEqual(target?.checkedSurfaces, [
		"rules-core",
		"mcp-native",
		"hooks",
		"skills-local",
	]);
	assert.deepEqual(target?.unknownSurfaces, ["mcp-settings", "skills-extra"]);
	assert.equal(report.bootstrap?.target.status, "checked");
	assert.equal(report.bootstrap?.status, "unknown");
	assert.ok(
		report.bootstrap?.surfaces.some(
			({ name, state }) => name === "rules" && state === "loaded",
		),
	);
	assert.ok(
		report.bootstrap?.surfaces.some(
			({ name, state }) => name === "skills" && state === "discovered",
		),
	);
	assert.ok(
		report.bootstrap?.steps
			.find(
				({ action, surface, scope }) =>
					action === "configure" && surface === "rules" && scope === "user",
			)
			?.instruction.includes(join(homeDir, ".commandcode", "AGENTS.md")),
	);
});

test("Aider target bootstraps peer rules through its read list", () => {
	const cwd = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		"AGENTS.md": "peer project rules",
	});
	const homeDir = makeTree({
		".config/opencode/AGENTS.md": "peer user rules",
	});
	const report = runReport({
		cwd,
		homeDir,
		pathEnv: makeTree({ aider: "", opencode: "" }),
		runVersion: (path) =>
			basename(path) === "aider" ? "aider 0.86.2" : "1.18.9",
		env: {},
		targetId: "aider",
	});
	const target = report.coverage.clis.find(({ id }) => id === "aider");
	const configure = report.bootstrap?.steps.filter(
		({ action, surface }) => action === "configure" && surface === "rules",
	);

	assert.deepEqual(target?.checkedSurfaces, ["rules-user-config"]);
	assert.deepEqual(target?.unknownSurfaces, ["rules-read-targets"]);
	assert.equal(report.bootstrap?.status, "unknown");
	assert.equal(configure?.length, 2);
	assert.ok(
		configure?.every(({ instruction }) =>
			instruction.includes("peer instruction paths listed in evidence"),
		),
	);
	assert.ok(
		configure?.[0].instruction.includes(join(homeDir, ".aider.conf.yml")),
	);
	assert.ok(configure?.[1].instruction.includes(join(cwd, ".aider.conf.yml")));
	assert.ok(
		report.bootstrap?.steps.some(
			({ action, surface }) => action === "inspect" && surface === "rules",
		),
	);
});

test("ZCode desktop target reports checked native wiring and managed boundaries", () => {
	const cwd = makeTree({
		"AGENTS.md": "project rules",
		".zcode/config.json": JSON.stringify({
			mcp: { servers: { project: { command: "node" } } },
			hooks: {
				enabled: true,
				events: {
					PreToolUse: [{ hooks: [{ type: "process", command: "node" }] }],
				},
			},
		}),
	});
	const homeDir = makeTree({
		"Applications/ZCode.app/Contents/Info.plist": "plist fixture",
		".zcode/AGENTS.md": "user rules",
		".zcode/cli/config.json": JSON.stringify({
			mcp: { servers: { user: { command: "node" } } },
			hooks: { enabled: true, events: { SessionStart: [] } },
		}),
		".zcode/skills/review/SKILL.md":
			"---\nname: review\ndescription: Review changes.\n---\n",
	});
	const report = runReport({
		cwd,
		homeDir,
		pathEnv: makeTree({ plutil: "", node: "" }),
		runVersion: () => "3.5.3",
		env: {},
		platform: "darwin",
		targetId: "zcode",
	});
	const target = report.coverage.clis.find(({ id }) => id === "zcode");

	assert.deepEqual(target?.checkedSurfaces, [
		"rules-core",
		"mcp-native",
		"hooks",
		"skills-local",
	]);
	assert.deepEqual(target?.unknownSurfaces, [
		"mcp-plugins",
		"hooks-plugins",
		"skills-managed",
	]);
	assert.deepEqual(report.findings, []);
	assert.equal(report.bootstrap?.target.status, "checked");
	assert.equal(report.bootstrap?.status, "unknown");
	assert.ok(
		report.bootstrap?.surfaces.some(
			({ name, scope, state }) =>
				name === "rules" && scope === "project" && state === "loaded",
		),
	);
	assert.ok(
		report.bootstrap?.surfaces.some(
			({ name, scope, state }) =>
				name === "skills" && scope === "user" && state === "discovered",
		),
	);
});

test("Letta Code checks fixed skills and metadata-only memory provenance", () => {
	const cwd = makeTree({
		"AGENTS.md": "project rules",
		".letta/settings.json": JSON.stringify({
			hooks: {
				disabled: false,
				PreToolUse: [
					{ matcher: "Bash", hooks: [{ type: "command", command: "node" }] },
				],
			},
		}),
		".agents/skills/review/SKILL.md":
			"---\nname: canonical-review\ndescription: Canonical project skill.\n---\n",
		".skills/review/SKILL.md":
			"---\nname: legacy-review\ndescription: Legacy project skill.\n---\n",
	});
	const homeDir = makeTree({
		".letta/settings.json": JSON.stringify({
			agents: [{ agentId: "agent-1", mcpServers: [{ name: "docs" }] }],
			hooks: { SessionStart: [] },
		}),
		".letta/skills/review/SKILL.md":
			"---\nname: global-review\ndescription: Global skill.\n---\n",
		".letta/agents/agent-1/memory/.git/HEAD": "ref: refs/heads/main",
		".letta/agents/agent-1/memory/.git/hooks/pre-commit": "",
		".letta/agents/agent-1/memory/.git/hooks/post-commit": "",
	});
	const memoryPath = join(homeDir, ".letta/agents/agent-1/memory");
	const report = runReport({
		cwd,
		homeDir,
		pathEnv: makeTree({ letta: "", node: "", git: "" }),
		runVersion: () => "0.29.12 (Letta Code)",
		env: { MEMORY_DIR: memoryPath },
		targetId: "letta-code",
		readMemoryConfigNames: () => ["remote.origin.url"],
	});
	const target = report.coverage.clis.find(({ id }) => id === "letta-code");

	assert.deepEqual(target?.checkedSurfaces, ["skills-local", "memory-git"]);
	assert.deepEqual(target?.unknownSurfaces, [
		"rules-project-docs",
		"hooks-settings",
		"mcp-agent-settings",
	]);
	assert.deepEqual(report.findings, []);
	assert.equal(report.bootstrap?.status, "unknown");
	assert.deepEqual(report.memoryRepositories, [
		{
			cli: "letta-code",
			scope: "user",
			path: memoryPath,
			backend: "hosted",
			active: true,
			gitBacked: true,
			origin: "configured",
			mirror: "not-configured",
			preCommit: "present",
			postCommit: "present",
		},
	]);
	assert.deepEqual(
		report.skills
			.filter((skill) => skill.cli === "letta-code")
			.map(({ name, path }) => ({ name, path })),
		[{ name: "review", path: join(cwd, ".agents/skills/review/SKILL.md") }],
	);
	assert.ok(
		report.bootstrap?.surfaces.some(
			({ name, scope, state }) =>
				name === "skills" && scope === "project" && state === "discovered",
		),
	);
	assert.ok(
		report.bootstrap?.surfaces.some(
			({ name, scope, state }) =>
				name === "memory" && scope === "user" && state === "discovered",
		),
	);
	assert.ok(
		report.bootstrap?.guardrails.some((guardrail) =>
			guardrail.includes("provenance metadata only"),
		),
	);
	const pretty = formatPretty({ ...report, bootstrap: undefined }, { homeDir });
	assert.match(pretty, /memory provenance/);
	assert.match(pretty, /letta-code · active · hosted · git-backed/);
	assert.match(pretty, /origin configured · mirror not-configured/);
});

test("DeepSeek Harness co-loads instruction files and flags ignored peer hook and MCP files", () => {
	const cwd = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		"AGENTS.md": "root rules",
		"CLAUDE.md": "root rules",
		".mcp.json": JSON.stringify({ mcpServers: {} }),
		".codex/hooks.json": JSON.stringify({ hooks: {} }),
		"pkg/AGENTS.local.md": "local overlay",
		".dsh/skills/review/SKILL.md":
			"---\nname: review\ndescription: Project skill.\n---\n",
		".agents/skills/review/SKILL.md":
			"---\nname: review\ndescription: Shadowed portable skill.\n---\n",
	});
	const homeDir = makeTree({
		".dsh/AGENTS.md": "user rules",
		".dsh/cordis.patch.yml": "[]",
		".dsh/skills/notes.md":
			"---\nname: notes\ndescription: Flat root skill.\n---\n",
		".dsh/skills/Bad_Name/SKILL.md":
			"---\nname: Bad_Name\ndescription: Rejected name.\n---\n",
	});
	const report = runReport({
		cwd: join(cwd, "pkg"),
		homeDir,
		pathEnv: makeTree({ dsh: "" }),
		runVersion: () => "0.1.2-rc.1\n",
		env: {},
		targetId: "deepseek-harness",
	});
	const target = report.coverage.clis.find(
		({ id }) => id === "deepseek-harness",
	);

	assert.deepEqual(target?.checkedSurfaces, ["rules", "skills-local"]);
	assert.deepEqual(target?.unsupportedSurfaces, ["hooks-compat", "mcp-compat"]);
	assert.deepEqual(target?.unknownSurfaces, [
		"hooks-cordis-patch",
		"mcp-cordis-patch",
	]);
	assert.deepEqual(
		report.findings.map((finding) =>
			finding.check === "compatibility"
				? `${finding.kind} ${finding.surface}`
				: `${finding.check} ${finding.kind}`,
		),
		[
			"unsupported-config hooks-compat",
			"unsupported-config mcp-compat",
			"skills invalid-manifest",
		],
	);
	assert.deepEqual(
		report.loadPaths
			.filter((entry) => entry.cli === "deepseek-harness")
			.flatMap(({ files }) => files.map(({ path, loads }) => [path, loads])),
		[
			[join(cwd, "AGENTS.md"), true],
			[join(cwd, "CLAUDE.md"), true],
			[join(cwd, "pkg/AGENTS.local.md"), true],
			[join(homeDir, ".dsh/AGENTS.md"), true],
		],
	);
	assert.deepEqual(
		report.skills
			.filter((skill) => skill.cli === "deepseek-harness")
			.map(({ name, path }) => ({ name, path })),
		[
			{ name: "review", path: join(cwd, ".dsh/skills/review/SKILL.md") },
			{ name: "notes", path: join(homeDir, ".dsh/skills/notes.md") },
		],
	);
	assert.equal(report.bootstrap?.status, "unknown");
});

test("DSH_HOME relocates DeepSeek Harness user rules and skills", () => {
	const cwd = makeTree({ ".git/HEAD": "ref: refs/heads/main" });
	const homeDir = makeTree({
		".dsh/AGENTS.md": "ignored default home",
		"harness/AGENTS.md": "relocated user rules",
		"harness/skills/review/SKILL.md":
			"---\nname: review\ndescription: Relocated skill.\n---\n",
	});
	const report = runReport({
		cwd,
		homeDir,
		pathEnv: makeTree({ dsh: "" }),
		runVersion: () => "0.1.2-rc.1",
		env: { DSH_HOME: join(homeDir, "harness") },
		targetId: "deepseek-harness",
	});

	assert.deepEqual(
		report.loadPaths
			.filter((entry) => entry.cli === "deepseek-harness")
			.flatMap(({ files }) => files.map(({ path }) => path)),
		[join(homeDir, "harness/AGENTS.md")],
	);
	assert.deepEqual(
		report.skills
			.filter((skill) => skill.cli === "deepseek-harness")
			.map(({ path }) => path),
		[join(homeDir, "harness/skills/review/SKILL.md")],
	);
});

test("switch comparison names effective rule and skill differences", () => {
	const manifest = "---\nname: review\ndescription: Review changes.\n---\n";
	const cwd = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		"AGENTS.md": "shared rules",
		".agents/skills/review/SKILL.md": manifest,
		".kimi-code/skills/kimi/SKILL.md":
			"---\nname: kimi\ndescription: Kimi-only workflow.\n---\n",
	});
	const report = runReport({
		cwd,
		homeDir: EMPTY_HOME,
		pathEnv: makeTree({ cmdc: "", kimi: "" }),
		runVersion: (path) => (basename(path) === "cmdc" ? "1.5.0" : "0.31.0"),
		env: {},
		compareIds: ["command-code", "kimi-code"],
	});
	const byName = new Map(
		report.comparison?.surfaces.map((surface) => [surface.name, surface]),
	);

	assert.equal(report.comparison?.status, "different");
	assert.equal(report.comparison?.from.id, "command-code");
	assert.equal(report.comparison?.to.id, "kimi-code");
	assert.equal(byName.get("rules")?.result, "same");
	assert.equal(byName.get("skills")?.result, "different");
	assert.deepEqual(byName.get("skills")?.differences, {
		fromOnly: [],
		toOnly: ["project:kimi"],
		changed: [],
	});
	assert.deepEqual(byName.get("skills")?.from.limitations, [
		{ coverage: "skills-extra", state: "unknown" },
	]);
	assert.equal(byName.get("mcp")?.result, "unknown");
	assert.equal(byName.get("hooks")?.result, "unknown");
	const pretty = formatPretty(report);
	assert.match(pretty, /switch · Command Code → Kimi Code/);
	assert.ok(
		report.comparison?.items.some(
			(i) => i.scope === "project" && i.name === "kimi" && i.kind === "toOnly",
		),
	);
	assert.doesNotMatch(pretty, /load paths/);
});

test("switch comparison detects different effective rule content", () => {
	const cwd = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		"AGENTS.md": "Codex rules",
		"CLAUDE.md": "Claude rules",
	});
	const report = runReport({
		cwd,
		homeDir: EMPTY_HOME,
		pathEnv: makeTree({ codex: "", claude: "" }),
		runVersion: (path) =>
			basename(path) === "codex" ? "0.146.0" : "2.1.220 (Claude Code)",
		env: {},
		compareIds: ["codex", "claude-code"],
	});
	const rules = report.comparison?.surfaces.find(
		(surface) => surface.name === "rules",
	);

	assert.equal(rules?.result, "different");
	assert.deepEqual(
		report.comparison?.items.find((i) => i.surface === "rules")?.from,
		[join(cwd, "AGENTS.md")],
	);
	assert.doesNotMatch(
		JSON.stringify(report.comparison),
		/Codex rules|Claude rules/,
	);
});

test("switch comparison proves matching checked MCP launch shape", () => {
	const cwd = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		"opencode.json": JSON.stringify({
			mcp: { memory: { command: ["node", "server.js"], cwd: "." } },
		}),
		".gemini/settings.json": JSON.stringify({
			mcpServers: { memory: { command: "node", args: ["server.js"] } },
		}),
	});
	const report = runReport({
		cwd,
		homeDir: EMPTY_HOME,
		pathEnv: makeTree({ opencode: "", gemini: "", node: "" }),
		runVersion: (path) => (basename(path) === "opencode" ? "1.18.9" : "0.53.0"),
		env: {},
		compareIds: ["opencode", "gemini-cli"],
	});
	const mcp = report.comparison?.surfaces.find(
		(surface) => surface.name === "mcp",
	);

	assert.equal(mcp?.result, "same");
	assert.deepEqual(mcp?.differences, {
		fromOnly: [],
		toOnly: [],
		changed: [],
	});
});

test("switch comparison reports MCP cwd differences without serializing arguments", () => {
	const cwd = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		"other/.keep": "",
		"opencode.json": JSON.stringify({
			mcp: {
				memory: { command: ["node", "SENTINEL_ONE"], cwd: "." },
			},
		}),
		".mcp.json": JSON.stringify({
			mcpServers: {
				memory: {
					command: "node",
					args: ["SENTINEL_ONE"],
					cwd: "other",
				},
			},
		}),
	});
	const report = runReport({
		cwd,
		homeDir: EMPTY_HOME,
		pathEnv: makeTree({ opencode: "", claude: "", node: "" }),
		runVersion: versionOutput,
		env: {},
		compareIds: ["opencode", "claude-code"],
	});
	const serialized = JSON.stringify(report);
	const mcp = report.comparison?.surfaces.find(
		(surface) => surface.name === "mcp",
	);

	assert.equal(mcp?.result, "different");
	assert.deepEqual(mcp?.differences?.changed, ["memory"]);
	assert.doesNotMatch(serialized, /SENTINEL_ONE/);
});

test("switch comparison reports remote MCP differences without serializing URLs", () => {
	const cwd = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		"opencode.json": JSON.stringify({
			mcp: {
				memory: { type: "remote", url: "https://example.com/SENTINEL_ONE" },
			},
		}),
		".gemini/settings.json": JSON.stringify({
			mcpServers: {
				memory: { httpUrl: "https://example.com/SENTINEL_TWO" },
			},
		}),
	});
	const report = runReport({
		cwd,
		homeDir: EMPTY_HOME,
		pathEnv: makeTree({ opencode: "", gemini: "" }),
		runVersion: (path) => (basename(path) === "opencode" ? "1.18.9" : "0.53.0"),
		env: {},
		compareIds: ["opencode", "gemini-cli"],
	});
	const serialized = JSON.stringify(report);
	const mcp = report.comparison?.surfaces.find(
		(surface) => surface.name === "mcp",
	);

	assert.equal(mcp?.result, "different");
	assert.deepEqual(mcp?.differences?.changed, ["memory"]);
	assert.doesNotMatch(serialized, /SENTINEL_ONE|SENTINEL_TWO/);
});

test("switch comparison keeps matching MCP configs with hidden values unknown", () => {
	const cwd = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		"opencode.json": JSON.stringify({
			mcp: {
				memory: {
					command: ["node", "server.js"],
					environment: { TOKEN: "SENTINEL_ALPHA" },
				},
			},
		}),
		".mcp.json": JSON.stringify({
			mcpServers: {
				memory: {
					command: "node",
					args: ["server.js"],
					env: { TOKEN: "SENTINEL_BETA" },
				},
			},
		}),
	});
	const report = runReport({
		cwd,
		homeDir: EMPTY_HOME,
		pathEnv: makeTree({ opencode: "", claude: "", node: "" }),
		runVersion: versionOutput,
		env: {},
		compareIds: ["opencode", "claude-code"],
	});
	const serialized = JSON.stringify(report);
	const mcp = report.comparison?.surfaces.find(
		(surface) => surface.name === "mcp",
	);

	assert.equal(mcp?.result, "unknown");
	assert.match(mcp?.reason ?? "", /values are not compared/);
	assert.doesNotMatch(serialized, /SENTINEL_ALPHA|SENTINEL_BETA/);
});

test("switch comparison detects different handlers for the same event without exposing commands", () => {
	/** @param {string} command */
	const hook = (command) => [{ hooks: [{ type: "command", command }] }];
	const cwd = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		".codex/hooks.json": JSON.stringify({
			hooks: { PreToolUse: hook("node SENTINEL_ALPHA") },
		}),
		".claude/settings.json": JSON.stringify({
			hooks: { PreToolUse: hook("node SENTINEL_BETA") },
		}),
	});
	const report = runReport({
		cwd,
		homeDir: EMPTY_HOME,
		pathEnv: makeTree({ codex: "", claude: "", node: "" }),
		runVersion: codexClaudeVersion,
		env: {},
		compareIds: ["codex", "claude-code"],
	});
	const serialized = JSON.stringify(report);
	const hooks = report.comparison?.surfaces.find(
		(surface) => surface.name === "hooks",
	);

	assert.equal(hooks?.result, "different");
	assert.deepEqual(hooks?.differences, {
		fromOnly: [],
		toOnly: [],
		changed: ["PreToolUse"],
	});
	assert.doesNotMatch(serialized, /SENTINEL_ALPHA|SENTINEL_BETA/);
});

test("switch comparison names hook events present on only one side", () => {
	const hook = [{ hooks: [{ type: "command", command: "node" }] }];
	const cwd = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		".codex/hooks.json": JSON.stringify({
			hooks: { PreToolUse: hook },
		}),
		".claude/settings.json": JSON.stringify({ hooks: { Stop: hook } }),
	});
	const report = runReport({
		cwd,
		homeDir: EMPTY_HOME,
		pathEnv: makeTree({ codex: "", claude: "", node: "" }),
		runVersion: codexClaudeVersion,
		env: {},
		compareIds: ["codex", "claude-code"],
	});
	const hooks = report.comparison?.surfaces.find(
		(surface) => surface.name === "hooks",
	);

	assert.equal(hooks?.result, "different");
	assert.deepEqual(hooks?.differences, {
		fromOnly: ["PreToolUse"],
		toOnly: ["Stop"],
		changed: [],
	});
});

test("switch comparison does not call matching partial skill coverage equal", () => {
	const cwd = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		".agents/skills/review/SKILL.md":
			"---\nname: review\ndescription: Review changes.\n---\n",
	});
	const report = runReport({
		cwd,
		homeDir: EMPTY_HOME,
		pathEnv: makeTree({ cmdc: "", kimi: "" }),
		runVersion: (path) => (basename(path) === "cmdc" ? "1.5.0" : "0.31.0"),
		env: {},
		compareIds: ["command-code", "kimi-code"],
	});
	const skills = report.comparison?.surfaces.find(
		(surface) => surface.name === "skills",
	);

	assert.equal(skills?.result, "unknown");
	assert.ok(skills?.from.limitations.length);
});

test("unknown target adapter is a command error", () => {
	const cwd = makeTree({});
	assert.throws(
		() =>
			runReport({
				cwd,
				homeDir: EMPTY_HOME,
				pathEnv: SUPPORTED_PATH,
				runVersion: versionOutput,
				env: {},
				targetId: "missing",
			}),
		/unknown target "missing"/,
	);
});

test("pretty collapses paths, repeats no state words, defaults to no ANSI", () => {
	const homeDir = makeTree({ ".claude/CLAUDE.md": "rules" });
	const cwd = makeTree({ "AGENTS.md": "rules" });
	const report = runReport({
		cwd,
		homeDir,
		pathEnv: SUPPORTED_PATH,
		runVersion: versionOutput,
		env: {},
	});
	const out = formatPretty(report, { homeDir });
	assert.ok(out.includes(join("~", ".claude", "CLAUDE.md")));
	assert.ok(out.includes(`.${sep}AGENTS.md`));
	assert.ok(!out.includes(homeDir));
	assert.ok(!out.includes("— loads"));
	assert.ok(!out.includes("\x1b["));
});

test("pretty emits ANSI only when color is requested", () => {
	const cwd = makeTree({ "AGENTS.md": "rules" });
	const out = formatPretty(run(cwd), { color: true });
	assert.ok(out.includes("\x1b[32m"));
});

test("switch separates disabled, project-local and stale declarations without exposing secrets", () => {
	const cwd = makeTree({
		".git/HEAD": "",
		"AGENTS.md": "shared",
		".claude/skills/search/SKILL.md":
			"---\nname: search\ndescription: Find documents\n---",
	});
	const homeDir = makeTree({
		".claude.json": JSON.stringify({
			mcpServers: {
				legacy: { command: "node" },
				both: { command: "node", args: ["a"] },
			},
			projects: {
				[cwd]: {
					mcpServers: {
						workspace: { command: "node", env: { TOKEN: "SENTINEL" } },
					},
				},
				elsewhere: { mcpServers: { private: { command: "node" } } },
			},
		}),
		".codex/config.toml": `[mcp_servers."legacy"]
enabled = false
command = "node"
[mcp_servers.both]
command = 'node'
args = [
 "a", # comment
]
[mcp_servers.both.env]
TOKEN = "SENTINEL"`,
		".claude/skills/release/SKILL.md":
			"---\nname: release\ndescription: Deploy\n---\nCheck migrations",
		".codex/skills/release/SKILL.md":
			"---\nname: release\ndescription: Deploy\n---\n",
	});
	const report = runReport({
		cwd,
		homeDir,
		pathEnv: makeTree({ claude: "", codex: "", node: "" }),
		runVersion: (p) => (basename(p) === "claude" ? "2.1.346" : "0.177.4"),
		env: {},
		compareIds: ["claude-code", "codex"],
	});
	const changes = report.comparison?.items.map((i) => [
		i.name,
		i.scope,
		i.kind,
	]);
	assert.deepEqual(changes?.sort(), [
		["both", "user", "changed"],
		["legacy", "user", "disabledTo"],
		["release", "user", "changed"],
		["search", "project", "fromOnly"],
		["workspace", "project", "fromOnly"],
	]);
	assert.doesNotMatch(
		JSON.stringify(report) + formatPretty(report),
		/SENTINEL/,
	);
	assert.equal(
		report.comparison?.surfaces.find((s) => s.name === "memory")?.result,
		"unknown",
	);
});

test("unsupported MCP syntax cannot manufacture missing tools or leak the offending value", () => {
	const cwd = makeTree({
		".git/HEAD": "",
		".mcp.json": '{"mcpServers":{"demo":{"command":"node"}}}',
	});
	const homeDir = makeTree({
		".codex/config.toml": '[mcp_servers.demo]\ncommand = "SENTINEL',
	});
	const report = runReport({
		cwd,
		homeDir,
		pathEnv: makeTree({ claude: "", codex: "", node: "" }),
		runVersion: (p) => (basename(p) === "claude" ? "2.1.346" : "0.177.4"),
		env: {},
		compareIds: ["claude-code", "codex"],
	});
	assert.equal(
		report.comparison?.surfaces.find((s) => s.name === "mcp")?.result,
		"unknown",
	);
	assert.deepEqual(report.comparison?.items, []);
	assert.doesNotMatch(JSON.stringify(report), /SENTINEL/);
});

test("identical project instructions can exceed a CLI's cumulative byte budget", () => {
	const homeDir = makeTree({
		".codex/config.toml": "project_doc_max_bytes = 8",
	});
	const root = makeTree({
		".git/HEAD": "",
		"AGENTS.md": "abc",
		"child/AGENTS.md": "ééé",
		"other/AGENTS.md": "abc",
	});
	const pathEnv = makeTree({ claude: "", codex: "" });
	const check = (/** @type {string} */ dir) =>
		runReport({
			cwd: join(root, dir),
			homeDir,
			pathEnv,
			runVersion: (p) => (basename(p) === "claude" ? "2.1.346" : "0.177.4"),
			env: {},
			compareIds: ["claude-code", "codex"],
		});
	const report = check("child");
	assert.deepEqual(
		report.loadPaths.find((r) => r.cli === "codex" && r.scope === "project")
			?.overBudget,
		{ bytes: 9, limit: 8 },
	);
	assert.equal(
		report.comparison?.surfaces.find((s) => s.name === "rules")?.result,
		"unknown",
	);
	assert.equal(
		check("other").comparison?.surfaces.find((s) => s.name === "rules")?.result,
		"same",
	);
});

test("a local server and a globally disabled counterpart remain distinct in either direction", () => {
	const cwd = makeTree({ ".git/HEAD": "" });
	const homeDir = makeTree({
		".claude.json": JSON.stringify({
			projects: {
				[cwd]: {
					mcpServers: {
						office: { command: "node", args: ["/nonexistent/SENTINEL.js"] },
					},
				},
			},
		}),
		".codex/config.toml":
			'[mcp_servers.office]\nenabled = false\ncommand = "node"',
	});
	const opts = {
		cwd,
		homeDir,
		pathEnv: makeTree({ claude: "", codex: "", node: "" }),
		runVersion: (/** @type {string} */ path) =>
			basename(path) === "claude" ? "2.1.346" : "0.177.4",
		env: {},
	};
	const target = runReport({ ...opts, targetId: "claude-code" });
	assert.deepEqual(
		target.bootstrap?.surfaces
			.filter((s) => s.name === "mcp" && s.state === "declared")
			.map((s) => s.scope),
		["project"],
	);
	for (const reverse of [false, true]) {
		const report = runReport({
			...opts,
			compareIds: reverse ? ["codex", "claude-code"] : ["claude-code", "codex"],
		});
		assert.deepEqual(
			report.comparison?.items.map((i) => [i.name, i.kind]),
			[["office", reverse ? "disabledFrom" : "disabledTo"]],
		);
		assert.equal(
			report.comparison?.items[0].fromScope,
			reverse ? "user" : "project",
		);
		assert.equal(
			report.findings.some((f) => f.kind === "dead-path"),
			true,
		);
		assert.doesNotMatch(
			JSON.stringify(report) + formatPretty(runReport(opts)),
			/SENTINEL/,
		);
	}
});

test("switch checks only the requested pair and leaves unrelated diagnostics to the full scan", () => {
	const cwd = makeTree({
		"opencode.json": "{broken",
		"skills-lock.json": "PRIVATE_LOCK_SENTINEL",
	});
	const opts = {
		cwd,
		homeDir: EMPTY_HOME,
		pathEnv: makeTree({ opencode: "", claude: "", codex: "" }),
		runVersion: (/** @type {string} */ path) =>
			basename(path) === "opencode" ? "1.18.9" : codexClaudeVersion(path),
		env: {},
	};
	const report = runReport({ ...opts, compareIds: ["claude-code", "codex"] });
	assert.equal(report.coverage.checked, 2);
	assert.deepEqual(report.findings, []);
	const full = runReport(opts);
	assert.deepEqual(full.findings.map((f) => f.check).sort(), [
		"mcp",
		"skill-locks",
	]);
	assert.doesNotMatch(
		JSON.stringify(full) + formatPretty(full),
		/PRIVATE_LOCK/,
	);
});

test("hook object key order cannot cause a switch difference", () => {
	const cwd = makeTree({
		".claude/settings.json":
			'{"hooks":{"Stop":[{"hooks":[{"command":"node","type":"command"}]}]}}',
		".codex/hooks.json":
			'{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"node"}]}]}}',
	});
	const report = runReport({
		cwd,
		homeDir: EMPTY_HOME,
		pathEnv: makeTree({ claude: "", codex: "", node: "" }),
		runVersion: codexClaudeVersion,
		env: {},
		compareIds: ["claude-code", "codex"],
	});
	assert.deepEqual(report.comparison?.items, []);
	assert.equal(
		report.comparison?.surfaces.find((s) => s.name === "hooks")?.result,
		"unknown",
	);
});

test("missing agents block the comparison before any differences are inferred", () => {
	const report = runReport({
		cwd: makeTree({ "AGENTS.md": "rules" }),
		homeDir: EMPTY_HOME,
		pathEnv: makeTree({ claude: "" }),
		runVersion: () => "2.1.346",
		env: {},
		compareIds: ["claude-code", "codex"],
	});
	assert.deepEqual(
		report.comparison?.blockers.map((b) => b.reason),
		["not-detected"],
	);
	assert.equal(report.comparison?.status, "unknown");
	assert.deepEqual(report.comparison?.items, []);
});
