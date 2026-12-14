import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { makeTree } from "./helpers.js";

const BIN = fileURLToPath(new URL("../bin/drift-doctor.js", import.meta.url));
const EMPTY_HOME = join(tmpdir(), "drift-doctor-no-such-home");
const windows = process.platform === "win32";
const CLI_PATH = makeTree(
	windows
		? {
				"claude.cmd": "@echo 2.1.220\r\n",
				"opencode.cmd": "@echo 1.18.9\r\n",
			}
		: {
				claude: "#!/bin/sh\nprintf '2.1.220\\n'\n",
				opencode: "#!/bin/sh\nprintf '1.18.9\\n'\n",
			},
);
if (!windows) {
	chmodSync(join(CLI_PATH, "claude"), 0o755);
	chmodSync(join(CLI_PATH, "opencode"), 0o755);
}

/**
 * @param {string} cwd
 * @param {string[]} [args]
 */
function runBin(cwd, args = []) {
	const result = spawnSync(process.execPath, [BIN, ...args], {
		cwd,
		env: {
			...process.env,
			HOME: EMPTY_HOME,
			USERPROFILE: EMPTY_HOME,
			CODEX_HOME: "",
			PATH: CLI_PATH,
		},
		encoding: "utf8",
	});
	return result;
}

test("clean tree: exit 0 and a parseable JSON report", () => {
	const cwd = makeTree({ "AGENTS.md": "rules" });
	const result = runBin(cwd);
	assert.equal(result.status, 0);
	const report = JSON.parse(result.stdout);
	assert.deepEqual(report.findings, []);
	assert.equal(report.coverage.detected, 2);
	assert.equal(report.coverage.checked, 2);
});

test("findings: exit 1 and findings in the report", () => {
	const cwd = makeTree({ "opencode.json": "{ not json" });
	const result = runBin(cwd);
	assert.equal(result.status, 1);
	const report = JSON.parse(result.stdout);
	assert.ok(report.findings.length > 0);
});

test("warning-only drift is reported without failing the command", () => {
	const cwd = makeTree({
		"AGENTS.md": "shared rules",
		"CLAUDE.md": "claude-only rules",
	});
	const result = runBin(cwd);
	assert.equal(result.status, 0);
	const report = JSON.parse(result.stdout);
	assert.equal(report.findings.length, 1);
	assert.equal(report.findings[0].severity, "warning");

	const pretty = runBin(cwd, ["--pretty"]);
	assert.equal(pretty.status, 0);
	assert.match(pretty.stdout, /! 1 advisory finding/);
	assert.match(pretty.stdout, /warning · confirmed · shadowing/);
});

test("--pretty renders text instead of JSON", () => {
	const cwd = makeTree({ "opencode.json": "{ not json" });
	const result = runBin(cwd, ["--pretty"]);
	assert.equal(result.status, 1);
	assert.match(result.stdout, /✗ 1 finding — you're sideways/);
	// piped stdout is not a TTY, so no ANSI escapes
	assert.ok(!result.stdout.includes("\x1b["));
	assert.throws(() => JSON.parse(result.stdout));
});

test("--target adds an agent-readable setup plan", () => {
	const cwd = makeTree({ "AGENTS.md": "rules" });
	const result = runBin(cwd, ["--target", "opencode"]);
	assert.equal(result.status, 0);
	const report = JSON.parse(result.stdout);
	assert.equal(report.bootstrap.target.id, "opencode");
	assert.equal(report.bootstrap.status, "ready");
	assert.equal(report.bootstrap.steps.at(-1).action, "verify");

	const pretty = runBin(cwd, ["--target", "opencode", "--pretty"]);
	assert.match(pretty.stdout, /target setup · opencode/);
	assert.match(pretty.stdout, /next/);
});

test("--compare adds JSON and pretty switch output", () => {
	const cwd = makeTree({ "AGENTS.md": "rules", "CLAUDE.md": "other rules" });
	const result = runBin(cwd, ["--compare", "opencode", "claude-code"]);
	assert.equal(result.status, 0);
	const report = JSON.parse(result.stdout);
	assert.equal(report.comparison.from.id, "opencode");
	assert.equal(report.comparison.to.id, "claude-code");
	assert.equal(report.comparison.surfaces.length, 5);
	assert.equal(report.comparison.surfaces.at(-1).name, "memory");
	assert.equal(report.comparison.surfaces.at(-1).result, "unknown");

	const pretty = runBin(cwd, [
		"--compare",
		"opencode",
		"claude-code",
		"--pretty",
	]);
	assert.equal(pretty.status, 0);
	assert.match(pretty.stdout, /switch · opencode → Claude Code/);
	assert.match(pretty.stdout, /setup diagnostic:/);
	assert.doesNotMatch(pretty.stdout, /symptoms|load paths/);
});

test("--since identifies a resolved finding", () => {
	const cwd = makeTree({ "opencode.json": "{ not json" });
	const before = runBin(cwd);
	writeFileSync(join(cwd, "before.json"), before.stdout);
	writeFileSync(join(cwd, "opencode.json"), "{}");

	const result = runBin(cwd, ["--since", "before.json"]);
	assert.equal(result.status, 0);
	const report = JSON.parse(result.stdout);
	assert.equal(report.changes.status, "improved");
	assert.equal(report.changes.resolved.length, 1);
	assert.equal(report.changes.resolved[0].kind, "parse-error");
	assert.deepEqual(report.findings, []);

	const pretty = runBin(cwd, ["--since", "before.json", "--pretty"]);
	assert.match(pretty.stdout, /changes · improved/);
	assert.match(pretty.stdout, /resolved mcp:parse-error/);
});

test("--help and --version exit 0", () => {
	const cwd = makeTree({});
	const help = runBin(cwd, ["--help"]);
	assert.equal(help.status, 0);
	assert.match(help.stdout, /--live/);
	assert.match(help.stdout, /--since/);
	const version = runBin(cwd, ["--version"]);
	assert.equal(version.status, 0);
	assert.match(version.stdout, /^\d+\.\d+\.\d+/);
});

test("unknown argument exits 2", () => {
	const cwd = makeTree({});
	assert.equal(runBin(cwd, ["--bogus"]).status, 2);
});

test("invalid --since input exits 2", () => {
	const cwd = makeTree({ "before.json": "not json" });
	assert.equal(runBin(cwd, ["--since"]).status, 2);
	const malformed = runBin(cwd, ["--since", "before.json"]);
	assert.equal(malformed.status, 2);
	assert.match(malformed.stderr, /cannot read prior JSON report/);
});

test("invalid --target input exits 2", () => {
	const cwd = makeTree({});
	assert.equal(runBin(cwd, ["--target"]).status, 2);
	const unknown = runBin(cwd, ["--target", "missing"]);
	assert.equal(unknown.status, 2);
	assert.match(
		unknown.stderr,
		/known targets: opencode, claude-code, codex, omp, cursor, copilot-cli, vscode, gemini-cli, antigravity-cli/,
	);
});

test("invalid --compare input exits 2", () => {
	const cwd = makeTree({});
	assert.equal(runBin(cwd, ["--compare", "opencode"]).status, 2);
	assert.equal(runBin(cwd, ["--compare", "opencode", "opencode"]).status, 2);
	const unknown = runBin(cwd, ["--compare", "missing", "opencode"]);
	assert.equal(unknown.status, 2);
	assert.match(unknown.stderr, /unknown target "missing"/);
	assert.equal(
		runBin(cwd, [
			"--target",
			"opencode",
			"--compare",
			"opencode",
			"claude-code",
		]).status,
		2,
	);
});

test("recent folders merge indexes without printing prompts or scanning missing projects", () => {
	const cwd = makeTree({});
	const other = makeTree({});
	const home = makeTree({
		".claude/history.jsonl": [
			JSON.stringify({ project: cwd, timestamp: 100, display: "PRIVATE_BODY" }),
			JSON.stringify({ project: join(cwd, "gone"), timestamp: 300 }),
			"{broken",
		].join("\n"),
		".codex/session_index.jsonl": [
			JSON.stringify({ cwd: other, updated_at: new Date(200).toISOString() }),
			JSON.stringify({
				cwd,
				updated_at: new Date(400).toISOString(),
				thread_name: "PRIVATE_TITLE",
			}),
		].join("\n"),
	});
	const result = spawnSync(process.execPath, [BIN, "--recent"], {
		cwd,
		env: { HOME: home, USERPROFILE: home, PATH: "" },
		encoding: "utf8",
	});
	assert.equal(result.status, 0, result.stderr);
	assert.deepEqual(
		JSON.parse(result.stdout).projects.map(
			(/** @type {{path:string,agents:string[]}} */ p) => [
				p.path,
				p.agents.length,
			],
		),
		[
			[cwd, 2],
			[other, 1],
		],
	);
	assert.doesNotMatch(result.stdout, /PRIVATE_/);
});

test("explicit project selection deduplicates folders and isolates their rules", () => {
	const start = makeTree({});
	const a = makeTree({ "AGENTS.md": "one", "CLAUDE.md": "two" });
	const b = makeTree({ "CLAUDE.md": "three" });
	const result = runBin(start, [
		"--compare",
		"opencode",
		"claude-code",
		"--project",
		a,
		"--project",
		b,
		"--project",
		a,
	]);
	assert.equal(result.status, 0, result.stderr);
	const report = JSON.parse(result.stdout);
	assert.deepEqual(
		report.projects.map((/** @type {{cwd:string}} */ p) => p.cwd),
		[a, b],
	);
	assert.equal(report.projects[0].comparison.items[0].kind, "changed");
	assert.deepEqual(report.projects[1].comparison.items, []);
	assert.equal(
		runBin(start, [
			"--compare",
			"opencode",
			"claude-code",
			"--project",
			join(a, "absent"),
		]).status,
		2,
	);
});

test("interactive mode refuses piped input without starting a scan or emitting terminal escapes", () => {
	const result = runBin(makeTree({}), ["--tui"]);
	assert.equal(result.status, 2);
	assert.equal(result.stdout, "");
	assert.ok(!result.stderr.includes("\x1b"));
});

test("explicit JSON keeps the piped contract and rejects ambiguous display modes", () => {
	const cwd = makeTree({ "AGENTS.md": "shared rules" });
	const output = runBin(cwd, ["--json"]);
	assert.equal(output.status, 0);
	assert.deepEqual(JSON.parse(output.stdout), JSON.parse(runBin(cwd).stdout));
	for (const flag of ["--pretty", "--tui"])
		assert.equal(runBin(cwd, [flag, "--json"]).status, 2);
});

test("terminal reports escape control characters in names while JSON preserves evidence", () => {
	const name = "demo\nforged\x1b[2J";
	const cwd = makeTree({
		".mcp.json": JSON.stringify({
			mcpServers: { [name]: { command: "missing" } },
		}),
	});
	const json = JSON.parse(runBin(cwd, ["--json"]).stdout);
	assert.ok(
		json.findings.some(
			(/** @type {{server?:string}} */ f) => f.server === name,
		),
	);
	for (const args of [
		[],
		[
			"--compare",
			"opencode",
			"claude-code",
			"--project",
			cwd,
			"--project",
			makeTree({}),
		],
	]) {
		const text = runBin(cwd, ["--pretty", ...args]).stdout;
		assert.ok(text.includes("forged"));
		assert.ok(!text.includes("\nforged") && !text.includes("\x1b"));
	}
});

test("binary aliases select canonical agents and cannot compare an agent with itself", () => {
	const cwd = makeTree({});
	const result = runBin(cwd, ["--compare", "claude", "opencode"]);
	assert.equal(JSON.parse(result.stdout).comparison.from.id, "claude-code");
	assert.equal(runBin(cwd, ["--compare", "claude", "claude-code"]).status, 2);
	assert.equal(
		JSON.parse(runBin(cwd, ["--target", "claude"]).stdout).bootstrap.target.id,
		"claude-code",
	);
});

test("single and multi-project comparisons show confirmed errors even when a peer is missing", () => {
	const cwd = makeTree({ ".mcp.json": "{broken" });
	for (const peer of ["codex", "opencode"]) {
		for (const paths of [[], ["--project", cwd, "--project", makeTree({})]]) {
			const result = runBin(cwd, [
				"--compare",
				"claude",
				peer,
				"--pretty",
				...paths,
			]);
			assert.equal(result.status, 1);
			assert.ok(result.stdout.includes(".mcp.json"));
		}
	}
});
