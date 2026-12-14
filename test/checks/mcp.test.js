import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkMcp, inspectMcp } from "../../lib/checks/mcp.js";
import { loadClis, resolveCliVersion } from "../../lib/data/clis.js";
import { configFilePaths } from "../../lib/paths.js";
import { makeTree } from "../helpers.js";

const EMPTY_HOME = join(tmpdir(), "drift-doctor-no-such-home");
const EMPTY_PATH = join(tmpdir(), "drift-doctor-empty-path");

/**
 * @param {string} cwd
 * @param {string} [homeDir]
 * @param {string} [pathEnv]
 */
function run(cwd, homeDir = EMPTY_HOME, pathEnv = EMPTY_PATH) {
	return checkMcp({ cwd, homeDir, clis: loadClis(), pathEnv });
}

test("invalid JSON config is a parse-error finding", () => {
	const cwd = makeTree({ "opencode.json": "{ not json" });
	const findings = run(cwd);
	assert.equal(findings.length, 1);
	assert.equal(findings[0].kind, "parse-error");
	assert.equal(findings[0].path, join(cwd, "opencode.json"));
});

test("JSONC config accepts comments and trailing commas", () => {
	const cwd = makeTree({
		"kilo.jsonc": `{
			// local server
			"mcp": {
				"ok": { "type": "local", "command": ["node", "https://example.com/*"], }, // trailing comment
			},
		}`,
	});
	/** @type {import("../../lib/data/clis.js").CliEntry} */
	const cli = {
		id: "jsonc-test",
		name: "JSONC test",
		verified: "2026-07-30",
		sources: ["https://example.com"],
		detect: {
			commands: ["jsonc-test"],
			versionArgs: ["--version"],
			verifiedVersion: "1",
		},
		rules: [],
		mcp: [
			{
				scope: "project",
				path: "kilo.jsonc",
				serversKey: "mcp",
				commandStyle: "array",
				format: "jsonc",
			},
		],
	};

	assert.deepEqual(
		checkMcp({
			cwd,
			homeDir: EMPTY_HOME,
			clis: [cli],
			pathEnv: makeTree({ node: "" }),
		}),
		[],
	);
});

test("JSONC comments cannot join otherwise invalid tokens", () => {
	const cwd = makeTree({ "kilo.jsonc": '{ "mcp": 1/* comment */2 }' });
	/** @type {import("../../lib/data/clis.js").CliEntry} */
	const cli = {
		id: "jsonc-invalid-test",
		name: "JSONC invalid test",
		verified: "2026-07-30",
		sources: ["https://example.com"],
		detect: {
			commands: ["jsonc-invalid-test"],
			versionArgs: ["--version"],
			verifiedVersion: "1",
		},
		rules: [],
		mcp: [
			{
				scope: "project",
				path: "kilo.jsonc",
				serversKey: "mcp",
				commandStyle: "array",
				format: "jsonc",
			},
		],
	};
	const findings = checkMcp({
		cwd,
		homeDir: EMPTY_HOME,
		clis: [cli],
		pathEnv: EMPTY_PATH,
	});

	assert.equal(findings[0].kind, "parse-error");
	assert.match(findings[0].message, /JSONC/);
});

test("nested MCP maps honor same-scope fallback and enabled keys", () => {
	/** @type {import("../../lib/data/clis.js").CliEntry} */
	const cli = {
		id: "nested-test",
		name: "Nested test",
		verified: "2026-07-31",
		sources: ["https://example.com"],
		detect: {
			commands: ["nested-test"],
			versionArgs: ["--version"],
			verifiedVersion: "1",
		},
		rules: [],
		mcp: [
			{
				scope: "project",
				path: ".zcode/config.json",
				serversPath: ["mcp", "servers"],
				commandStyle: "string-args",
				enabledKey: "enable",
			},
			{
				scope: "project",
				path: ".agents/mcp.json",
				serversKey: "mcpServers",
				commandStyle: "string-args",
				fallback: true,
			},
		],
	};
	const pathEnv = makeTree({ node: "" });
	const native = makeTree({
		".zcode/config.json": JSON.stringify({
			mcp: {
				servers: {
					native: { command: "node" },
					disabled: { command: "missing", enable: false },
				},
			},
		}),
		".agents/mcp.json": JSON.stringify({
			mcpServers: { fallback: { command: "missing" } },
		}),
	});
	const fallback = makeTree({
		".zcode/config.json": JSON.stringify({ mcp: { servers: {} } }),
		".agents/mcp.json": JSON.stringify({
			mcpServers: { fallback: { command: "node" } },
		}),
	});

	const nativeReport = inspectMcp({
		cwd: native,
		homeDir: EMPTY_HOME,
		clis: [cli],
		pathEnv,
	});
	assert.deepEqual(
		nativeReport.servers.map(({ name }) => name),
		["native"],
	);
	assert.deepEqual(nativeReport.findings, []);
	assert.deepEqual(
		inspectMcp({
			cwd: fallback,
			homeDir: EMPTY_HOME,
			clis: [cli],
			pathEnv,
		}).servers.map(({ name }) => name),
		["fallback"],
	);
});

test("Goose checks stdio and remote extensions in serde YAML", () => {
	const homeDir = makeTree({
		".config/goose/config.yaml": `GOOSE_PROVIDER: test
extensions:
  developer:
    enabled: true
    type: platform
    name: developer
  local:
    enabled: true
    type: stdio
    name: local
    cmd: node
    args:
    - --version
    envs:
      FLAG: |-
        placeholder
  remote:
    enabled: true
    type: streamable_http
    name: remote
    uri: https://example.test/mcp#fragment
  off:
    enabled: false
    type: stdio
    name: off
    cmd: missing-disabled
    args: []
`,
	});
	const goose = loadClis().find((cli) => cli.id === "goose");
	const resolved = goose ? resolveCliVersion(goose, "1.45.0") : null;

	assert.deepEqual(
		checkMcp({
			cwd: makeTree({}),
			homeDir,
			clis: resolved ? [resolved] : [],
			pathEnv: makeTree({ node: "" }),
		}),
		[],
	);
});

test("malformed Goose extension YAML is a parse-error", () => {
	const homeDir = makeTree({
		".config/goose/config.yaml":
			"extensions:\n  broken:\n    type: stdio\n      cmd: node\n",
	});
	const findings = checkMcp({
		cwd: makeTree({}),
		homeDir,
		clis: loadClis().filter((cli) => cli.id === "goose"),
		pathEnv: EMPTY_PATH,
	});

	assert.equal(findings.length, 1);
	assert.equal(findings[0].kind, "parse-error");
	assert.match(findings[0].message, /YAML/);
});

test("Continue checks named YAML list servers and skips Hub references", () => {
	const cwd = makeTree({
		"tools/server.sh": "",
		"tools/data.db": "",
	});
	const homeDir = makeTree({
		".continue/config.yaml": `name: Local
schema: v1
version: 1.0.0
mcpServers:
  - name: local
    command: node
    args:
      - --version
  - name: remote
    type: streamable-http
    url: https://example.test/mcp
  - name: cwd-local
    command: ./server.sh
    args:
      - ./data.db
    cwd: ./tools
  - uses: example/shared-mcp
`,
	});

	assert.deepEqual(
		checkMcp({
			cwd,
			homeDir,
			clis: loadClis().filter((cli) => cli.id === "continue-cli"),
			pathEnv: makeTree({ node: "" }),
		}),
		[],
	);
});

test("Continue YAML list entries require a name", () => {
	const homeDir = makeTree({
		".continue/config.yaml":
			"mcpServers:\n  - type: stdio\n    command: node\n",
	});
	const findings = checkMcp({
		cwd: makeTree({}),
		homeDir,
		clis: loadClis().filter((cli) => cli.id === "continue-cli"),
		pathEnv: EMPTY_PATH,
	});

	assert.equal(findings.length, 1);
	assert.equal(findings[0].kind, "invalid-entry");
	assert.equal(findings[0].server, "#1");
});

test("Continue rejects incomplete remote transports and dead working directories", () => {
	const homeDir = makeTree({
		".continue/config.yaml": `mcpServers:
  - name: remote-without-url
    type: sse
  - name: stdio-with-url
    type: stdio
    url: https://example.test/mcp
  - name: dead-cwd
    command: node
    cwd: ./missing
`,
	});
	const findings = checkMcp({
		cwd: makeTree({}),
		homeDir,
		clis: loadClis().filter((cli) => cli.id === "continue-cli"),
		pathEnv: makeTree({ node: "" }),
	});

	assert.deepEqual(
		findings.map(({ kind, server }) => [kind, server]),
		[
			["invalid-entry", "remote-without-url"],
			["invalid-entry", "stdio-with-url"],
			["dead-path", "dead-cwd"],
		],
	);
});

test("project MCP configs can load through the Git root", () => {
	const root = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		"kilo.json": JSON.stringify({
			mcp: { broken: { type: "local", command: ["missing-kilo-server"] } },
		}),
		"packages/app/.keep": "",
	});
	/** @type {import("../../lib/data/clis.js").CliEntry} */
	const cli = {
		id: "walk-up-test",
		name: "walk-up test",
		verified: "2026-07-30",
		sources: ["https://example.com"],
		detect: {
			commands: ["walk-up-test"],
			versionArgs: ["--version"],
			verifiedVersion: "1",
		},
		rules: [],
		mcp: [
			{
				scope: "project",
				path: "kilo.json",
				serversKey: "mcp",
				commandStyle: "array",
				walkUp: true,
			},
		],
	};
	const findings = checkMcp({
		cwd: join(root, "packages", "app"),
		homeDir: EMPTY_HOME,
		clis: [cli],
		pathEnv: EMPTY_PATH,
	});

	assert.equal(findings.length, 1);
	assert.equal(findings[0].path, join(root, "kilo.json"));
});

test("command not on PATH is flagged; command on PATH is not", () => {
	const binDir = makeTree({ "real-bin": "" });
	const cwd = makeTree({
		".mcp.json": JSON.stringify({
			mcpServers: {
				missing: { command: "no-such-binary-xyz" },
				present: { command: "real-bin" },
			},
		}),
	});
	const findings = run(cwd, EMPTY_HOME, binDir);
	assert.equal(findings.length, 1);
	assert.equal(findings[0].kind, "missing-binary");
	assert.equal(findings[0].server, "missing");
});

test("dead absolute paths in command and args are flagged", () => {
	const binDir = makeTree({ node: "" });
	const cwd = makeTree({
		".mcp.json": JSON.stringify({
			mcpServers: {
				byCommand: { command: "/nonexistent/xyz/bin" },
				byArg: { command: "node", args: ["/nonexistent/server.js"] },
				envExpansion: { command: "node", args: ["$" + "{HOME}/server.js"] },
			},
		}),
	});
	const findings = run(cwd, EMPTY_HOME, binDir);
	const dead = findings.filter((f) => f.kind === "dead-path");
	assert.equal(dead.length, 2);
	assert.deepEqual(dead.map((f) => f.server).sort(), ["byArg", "byCommand"]);
});

test("same name with drifted command or env across CLIs is one finding", () => {
	const cwd = makeTree({
		".mcp.json": JSON.stringify({
			mcpServers: {
				db: {
					command: "npx",
					args: ["-y", "db-server@1"],
					env: { DB_URL: "x" },
				},
				same: { command: "npx", args: ["-y", "shared-server"] },
			},
		}),
		"opencode.json": JSON.stringify({
			mcp: {
				db: { type: "local", command: ["npx", "-y", "db-server@2"] },
				same: { type: "local", command: ["npx", "-y", "shared-server"] },
				envDrift: {
					type: "local",
					command: ["npx", "x"],
					environment: { A: "1" },
				},
			},
		}),
	});
	const homeDir = makeTree({
		".claude.json": JSON.stringify({
			mcpServers: {
				envDrift: { command: "npx", args: ["x"], env: { B: "2" } },
			},
		}),
	});
	const findings = run(cwd, homeDir);
	const drifted = findings.filter((f) => f.kind === "drifted");
	assert.equal(drifted.length, 2);
	const names = drifted.map((f) => f.server).sort();
	assert.deepEqual(names, ["db", "envDrift"]);
	const db = drifted.find((f) => f.server === "db");
	assert.equal(db?.definitions?.length, 2);
});

test("remote servers and disabled servers are skipped; url without type is invalid", () => {
	const cwd = makeTree({
		".mcp.json": JSON.stringify({
			mcpServers: {
				remote: { type: "http", url: "https://example.com/mcp" },
				"mis/take": { url: "https://example.com/mcp" },
			},
		}),
		"opencode.json": JSON.stringify({
			mcp: {
				off: { type: "local", command: ["no-such-binary-xyz"], enabled: false },
			},
		}),
	});
	const findings = run(cwd);
	assert.equal(findings.length, 1);
	assert.equal(findings[0].kind, "invalid-entry");
	assert.equal(findings[0].server, "mis/take");
	assert.equal(findings[0].evidence[0].pointer, "/mcpServers/mis~1take");
});

test("clean configs produce no findings", () => {
	const binDir = makeTree({ npx: "" });
	const cwd = makeTree({
		".mcp.json": JSON.stringify({
			mcpServers: { ok: { command: "npx", args: ["-y", "server"] } },
		}),
	});
	assert.deepEqual(run(cwd, EMPTY_HOME, binDir), []);
});

test("OMP native project MCP config is checked", () => {
	const cwd = makeTree({
		".omp/.mcp.json": "",
		".omp/mcp.json": JSON.stringify({
			mcpServers: {
				broken: { command: "no-such-binary-xyz" },
				off: { command: "also-missing", enabled: "FALSE" },
				remote: { url: "https://example.com/mcp" },
			},
		}),
	});
	const allFindings = run(cwd);
	const findings = allFindings.filter(
		(entry) => entry.path === join(cwd, ".omp", "mcp.json"),
	);

	assert.equal(findings.length, 1);
	assert.equal(findings[0].kind, "missing-binary");
	assert.equal(findings[0].server, "broken");
	assert.ok(
		!allFindings.some((entry) => entry.path === join(cwd, ".omp", ".mcp.json")),
	);
});

test("Cursor global MCP config is checked", () => {
	const homeDir = makeTree({
		".cursor/mcp.json": JSON.stringify({
			mcpServers: { broken: { command: "no-such-binary-xyz" } },
		}),
	});
	const finding = run(makeTree({}), homeDir).find(
		(entry) => entry.path === join(homeDir, ".cursor", "mcp.json"),
	);

	assert.equal(finding?.kind, "missing-binary");
	assert.equal(finding?.server, "broken");
});

test("Cursor project MCP config resolves from the git root", () => {
	const root = makeTree({
		".cursor/mcp.json": JSON.stringify({
			mcpServers: { broken: { command: "no-such-binary-xyz" } },
		}),
		".git/HEAD": "ref: refs/heads/main",
		"packages/app/.keep": "",
	});
	const finding = run(join(root, "packages", "app"), makeTree({})).find(
		(entry) => entry.path === join(root, ".cursor", "mcp.json"),
	);

	assert.equal(finding?.kind, "missing-binary");
});

test("Copilot CLI accepts a bare project MCP server map", () => {
	const root = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		".mcp.json": JSON.stringify({
			memory: { type: "local", command: "npx", args: ["memory-server"] },
		}),
		"packages/app/.keep": "",
	});
	const copilot = loadClis().find((cli) => cli.id === "copilot-cli");
	const resolved = copilot ? resolveCliVersion(copilot, "1.0.76") : null;
	const pathEnv = makeTree({ npx: "" });

	assert.deepEqual(
		checkMcp({
			cwd: join(root, "packages", "app"),
			homeDir: EMPTY_HOME,
			clis: resolved ? [resolved] : [],
			pathEnv,
		}),
		[],
	);
});

test("Gemini and Antigravity recognize only their documented remote keys", () => {
	const root = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		".gemini/settings.json": JSON.stringify({
			mcpServers: { remote: { httpUrl: "https://example.com/gemini" } },
		}),
		".agents/mcp_config.json": JSON.stringify({
			mcpServers: {
				"ag-remote": { serverUrl: "https://example.com/antigravity" },
				off: { command: "missing-disabled-binary", disabled: true },
				legacy: { url: "https://example.com/legacy" },
			},
		}),
	});
	const clis = loadClis().filter((cli) =>
		["gemini-cli", "antigravity-cli"].includes(cli.id),
	);
	const findings = checkMcp({
		cwd: root,
		homeDir: EMPTY_HOME,
		clis,
		pathEnv: EMPTY_PATH,
	});

	assert.equal(findings.length, 1);
	assert.equal(findings[0].kind, "invalid-entry");
	assert.equal(findings[0].server, "legacy");
});

test("Cline checks nested and legacy-flat MCP transports", () => {
	const homeDir = makeTree({
		".cline/data/settings/cline_mcp_settings.json": JSON.stringify({
			mcpServers: {
				nested: { transport: { type: "stdio", command: "missing-nested" } },
				flat: { command: "missing-flat" },
				remote: {
					transport: { type: "streamableHttp", url: "https://example.com" },
				},
				off: {
					transport: { type: "stdio", command: "missing-disabled" },
					disabled: true,
				},
				broken: { transport: "stdio" },
				missingType: { transport: { command: "node" } },
				badType: { transport: { type: "bogus", command: "node" } },
			},
		}),
	});
	const findings = checkMcp({
		cwd: makeTree({}),
		homeDir,
		clis: loadClis().filter((cli) => cli.id === "cline-cli"),
		pathEnv: EMPTY_PATH,
	});

	assert.deepEqual(
		findings.map(({ kind, server }) => [kind, server]).sort(),
		[
			["invalid-entry", "badType"],
			["invalid-entry", "broken"],
			["invalid-entry", "missingType"],
			["missing-binary", "flat"],
			["missing-binary", "nested"],
		].sort(),
	);
});

test("Kiro loads workspace-root MCP and ignores nested workspace copies", () => {
	const root = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		".kiro/settings/mcp.json": JSON.stringify({
			mcpServers: { root: { command: "node", args: ["server.js"] } },
		}),
		"packages/app/.kiro/settings/mcp.json": JSON.stringify({
			mcpServers: { nested: { command: "missing-nested" } },
		}),
	});
	const findings = checkMcp({
		cwd: join(root, "packages", "app"),
		homeDir: EMPTY_HOME,
		clis: loadClis().filter((cli) => cli.id === "kiro-cli"),
		pathEnv: makeTree({ node: "" }),
	});

	assert.deepEqual(findings, []);
});

test("Qwen checks workspace-root MCP with stdio and remote transports", () => {
	const root = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		".qwen/settings.json": JSON.stringify({
			mcpServers: {
				local: { command: "node", args: ["server.js"] },
				remote: { httpUrl: "https://example.com/mcp" },
			},
		}),
		"packages/app/.qwen/settings.json": JSON.stringify({
			mcpServers: { nested: { command: "missing-nested" } },
		}),
	});
	const findings = checkMcp({
		cwd: join(root, "packages", "app"),
		homeDir: EMPTY_HOME,
		clis: loadClis().filter((cli) => cli.id === "qwen-code"),
		pathEnv: makeTree({ node: "" }),
	});

	assert.deepEqual(findings, []);
});

test("Kilo checks JSONC walk-up and legacy project MCP", () => {
	const root = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		"kilo.jsonc": `{
			"mcp": {
				"modern": { "type": "local", "command": ["node", "server.js"], },
				"remote": { "type": "remote", "url": "https://example.com/mcp" },
			},
		}`,
		"packages/app/.kilo/mcp.json": JSON.stringify({
			mcpServers: {
				legacy: { command: "missing-kilo-server" },
				off: { command: "also-missing", disabled: true },
			},
		}),
		"packages/app/.keep": "",
	});
	const findings = checkMcp({
		cwd: join(root, "packages", "app"),
		homeDir: EMPTY_HOME,
		clis: loadClis().filter((cli) => cli.id === "kilo-code"),
		pathEnv: makeTree({ node: "" }),
	});

	assert.deepEqual(
		findings.map(({ kind, server }) => [kind, server]),
		[["missing-binary", "legacy"]],
	);
});

test("Crush requires transport types and loads only the nearest workspace state", () => {
	const root = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		"crush.json": JSON.stringify({
			mcp: { missingType: { command: "node" } },
		}),
		".crush/crush.json": JSON.stringify({
			mcp: { shadowed: { type: "stdio", command: "missing-shadowed" } },
		}),
		"packages/app/.crush/crush.json": JSON.stringify({
			mcp: { local: { type: "stdio", command: "node" } },
		}),
	});
	const findings = checkMcp({
		cwd: join(root, "packages", "app"),
		homeDir: EMPTY_HOME,
		clis: loadClis().filter((cli) => cli.id === "crush"),
		pathEnv: makeTree({ node: "" }),
	});

	assert.deepEqual(
		findings.map(({ kind, server }) => [kind, server]),
		[["invalid-entry", "missingType"]],
	);
	assert.match(findings[0].message, /unsupported "type"/);
});

test("Crush does not adopt parent config outside Git", () => {
	const parent = makeTree({
		"crush.json": JSON.stringify({
			mcp: { stray: { type: "stdio", command: "missing-parent" } },
		}),
		"project/.crush/crush.json": JSON.stringify({
			mcp: { local: { type: "stdio", command: "node" } },
		}),
	});
	const findings = checkMcp({
		cwd: join(parent, "project"),
		homeDir: EMPTY_HOME,
		clis: loadClis().filter((cli) => cli.id === "crush"),
		pathEnv: makeTree({ node: "" }),
	});

	assert.deepEqual(findings, []);
});

test("Crush stops workspace config lookup at the nearest data directory", () => {
	const root = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		".crush/crush.json": JSON.stringify({
			mcp: { stray: { type: "stdio", command: "missing-parent" } },
		}),
		"packages/app/.crush/.keep": "",
	});
	const findings = checkMcp({
		cwd: join(root, "packages", "app"),
		homeDir: EMPTY_HOME,
		clis: loadClis().filter((cli) => cli.id === "crush"),
		pathEnv: EMPTY_PATH,
	});

	assert.deepEqual(findings, []);
});

test("Kimi MCP honors root-relative launches, empty files, inferred remotes, and disabled entries", () => {
	const root = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		"server.mjs": "",
		".mcp.json": JSON.stringify({
			mcpServers: {
				local: { command: "./server.mjs" },
				remote: { url: "https://example.test/mcp" },
			},
		}),
		"packages/app/.kimi-code/mcp.json": JSON.stringify({
			mcpServers: {
				off: { command: "missing-command", enabled: false },
			},
		}),
	});
	const homeDir = makeTree({ ".kimi-code/mcp.json": "  \n" });
	const findings = checkMcp({
		cwd: join(root, "packages", "app"),
		homeDir,
		clis: loadClis().filter((cli) => cli.id === "kimi-code"),
		pathEnv: EMPTY_PATH,
	});

	assert.deepEqual(findings, []);
});

test("Kimi rejects an unsupported MCP transport", () => {
	const homeDir = makeTree({
		".kimi-code/mcp.json": JSON.stringify({
			mcpServers: {
				bad: { transport: "websocket", url: "https://example.test/mcp" },
			},
		}),
	});
	const findings = checkMcp({
		cwd: makeTree({}),
		homeDir,
		clis: loadClis().filter((cli) => cli.id === "kimi-code"),
		pathEnv: EMPTY_PATH,
	});

	assert.deepEqual(
		findings.map(({ kind, server }) => [kind, server]),
		[["invalid-entry", "bad"]],
	);
	assert.match(findings[0].message, /unsupported "transport"/);
});

test("Kimi checks only the last same-name MCP declaration", () => {
	const root = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		".mcp.json": JSON.stringify({
			mcpServers: { shared: { command: "missing-command" } },
		}),
		"app/.kimi-code/mcp.json": JSON.stringify({
			mcpServers: { shared: { command: process.execPath } },
		}),
	});
	const findings = checkMcp({
		cwd: join(root, "app"),
		homeDir: makeTree({}),
		clis: loadClis().filter((cli) => cli.id === "kimi-code"),
		pathEnv: EMPTY_PATH,
	});

	assert.deepEqual(findings, []);
});

test("a shared MCP config keeps one effective definition per CLI", () => {
	const root = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		".mcp.json": JSON.stringify({
			mcpServers: { shared: { command: "node", args: ["server.js"] } },
		}),
	});
	const clis = loadClis().filter((cli) =>
		["command-code", "kimi-code"].includes(cli.id),
	);
	const report = inspectMcp({
		cwd: root,
		homeDir: makeTree({}),
		clis,
		pathEnv: makeTree({ node: "" }),
	});

	assert.deepEqual(
		report.servers.map(({ cli, name }) => ({ cli, name })),
		[
			{ cli: "kimi-code", name: "shared" },
			{ cli: "command-code", name: "shared" },
		],
	);
	assert.deepEqual(report.findings, []);
});

test("Command Code accepts both transport keys and resolves local project slugs", () => {
	const commandCode = loadClis().find((cli) => cli.id === "command-code");
	assert.ok(commandCode);
	const homeDir = makeTree({
		".commandcode/mcp.json": JSON.stringify({
			mcpServers: {
				transport: { transport: "stdio", command: process.execPath },
				alias: { type: "stdio", command: process.execPath },
			},
		}),
	});
	const findings = checkMcp({
		cwd: makeTree({}),
		homeDir,
		clis: [commandCode],
		pathEnv: EMPTY_PATH,
	});

	assert.deepEqual(findings, []);
	const local = commandCode.mcp?.at(-1);
	assert.ok(local);
	assert.deepEqual(
		configFilePaths(local, "/Users/Ivan/Dev/MyRepo", "/home/ivan"),
		[join("/home/ivan/.commandcode/projects/users-ivan-dev-my-repo/mcp.json")],
	);
	assert.deepEqual(
		configFilePaths(local, "C:\\Users\\Ivan\\MyRepo", "/home/ivan"),
		[join("/home/ivan/.commandcode/projects/c-users-ivan-my-repo/mcp.json")],
	);
	assert.deepEqual(
		configFilePaths(local, "/Users/Иван/repo", "/home/ivan"),
		[],
	);
});
