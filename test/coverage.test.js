import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { basename, join, normalize } from "node:path";
import test from "node:test";
import { resolveCoverage } from "../lib/coverage.js";
import { loadClis, newerThan } from "../lib/data/clis.js";
import { makeLinks, makeTree } from "./helpers.js";

/**
 * @typedef {object} AdapterFixture
 * @property {string} id
 * @property {string} command
 * @property {string} [statePath]
 * @property {string} versionOutput
 * @property {string[]} checkedSurfaces
 * @property {string[]} unsupportedSurfaces
 * @property {string[]} [migrationSurfaces]
 * @property {string[]} [unknownSurfaces]
 */

const matrix = /** @type {{ checks: string[], adapters: AdapterFixture[] }} */ (
	JSON.parse(
		readFileSync(new URL("./fixtures/adapters.json", import.meta.url), "utf8"),
	)
);

test("every adapter passes the detection and surface conformance matrix", () => {
	const clis = loadClis();
	assert.deepEqual(
		clis.map(({ id }) => id),
		matrix.adapters.map(({ id }) => id),
		"add every adapter to test/fixtures/adapters.json",
	);
	const byCommand = new Map(
		matrix.adapters.map((adapter) => [adapter.command, adapter]),
	);
	const pathEnv = makeTree(
		Object.fromEntries(matrix.adapters.map(({ command }) => [command, ""])),
	);
	const homeDir = makeTree(
		Object.fromEntries(
			matrix.adapters.flatMap(({ statePath }) =>
				statePath ? [[statePath, ""]] : [],
			),
		),
	);
	const coverage = resolveCoverage({
		clis,
		pathEnv,
		homeDir,
		platform: "darwin",
		runVersion: (path) => byCommand.get(basename(path))?.versionOutput ?? null,
	});

	assert.equal(coverage.detected, matrix.adapters.length);
	assert.equal(coverage.checked, matrix.adapters.length);
	assert.deepEqual(coverage.checks, matrix.checks);
	for (const expected of matrix.adapters) {
		const actual = coverage.clis.find(({ id }) => id === expected.id);
		assert.equal(actual?.status, "checked", expected.id);
		assert.deepEqual(
			actual?.checkedSurfaces,
			expected.checkedSurfaces,
			expected.id,
		);
		assert.deepEqual(
			actual?.unsupportedSurfaces,
			expected.unsupportedSurfaces,
			expected.id,
		);
		assert.deepEqual(
			actual?.migrationSurfaces,
			expected.migrationSurfaces ?? [],
			expected.id,
		);
		assert.deepEqual(
			actual?.unknownSurfaces,
			expected.unknownSurfaces ?? [],
			expected.id,
		);
	}
});

test("Windows desktop metadata detects ZCode without launching it", () => {
	const pathEnv = makeTree({ "powershell.exe": "" });
	const zcode = loadClis().filter((cli) => cli.id === "zcode");
	/** @type {string[]} */
	let args = [];
	const coverage = resolveCoverage({
		clis: zcode,
		pathEnv,
		homeDir: makeTree({}),
		platform: "win32",
		runVersion: (_path, versionArgs) => {
			args = versionArgs;
			return "3.5.3";
		},
	});

	assert.equal(coverage.clis[0].status, "checked");
	assert.equal(coverage.clis[0].command, null);
	assert.equal(coverage.clis[0].path, null);
	assert.match(args.at(-1) ?? "", /CurrentVersion\\Uninstall/);
});

test("macOS desktop metadata detects the current Devin app", () => {
	const homeDir = makeTree({
		"Applications/Devin.app/Contents/Info.plist": "",
	});
	const pathEnv = makeTree({ plutil: "" });
	/** @type {string[]} */
	let args = [];
	const coverage = resolveCoverage({
		clis: loadClis().filter((cli) => cli.id === "devin-desktop"),
		pathEnv,
		homeDir,
		platform: "darwin",
		runVersion: (_path, versionArgs) => {
			args = versionArgs;
			return "3.6.22";
		},
	});

	assert.equal(coverage.clis[0].status, "checked");
	assert.equal(coverage.clis[0].command, null);
	assert.equal(coverage.clis[0].version, "3.6.22");
	assert.equal(coverage.clis[0].path, join(homeDir, "Applications/Devin.app"));
	assert.equal(
		normalize(args.at(-1) ?? ""),
		join(homeDir, "Applications/Devin.app/Contents/Info.plist"),
	);
});

test("Windows desktop metadata detects the current Devin app", () => {
	const pathEnv = makeTree({ "powershell.exe": "" });
	/** @type {string[]} */
	let args = [];
	const coverage = resolveCoverage({
		clis: loadClis().filter((cli) => cli.id === "devin-desktop"),
		pathEnv,
		homeDir: makeTree({}),
		platform: "win32",
		runVersion: (_path, versionArgs) => {
			args = versionArgs;
			return "3.6.22";
		},
	});

	assert.equal(coverage.clis[0].status, "checked");
	assert.equal(coverage.clis[0].command, null);
	assert.equal(coverage.clis[0].version, "3.6.22");
	assert.match(args.at(-1) ?? "", /CurrentVersion\\Uninstall/);
	assert.match(args.at(-1) ?? "", /Devin Desktop/);
});

test("the Devin Desktop launcher identifies the verified desktop build", () => {
	const pathEnv = makeTree({ "devin-desktop": "" });
	const coverage = resolveCoverage({
		clis: loadClis().filter((cli) => cli.id === "devin-desktop"),
		pathEnv,
		homeDir: makeTree({}),
		platform: "linux",
		runVersion: () => "1.126.0\nbuild-id\nx64",
	});

	assert.equal(coverage.clis[0].status, "checked");
	assert.equal(coverage.clis[0].command, "devin-desktop");
	assert.equal(coverage.clis[0].version, "1.126.0");
});

test("Letta Code CLI coverage is platform-neutral on Windows", () => {
	const coverage = resolveCoverage({
		clis: loadClis().filter((cli) => cli.id === "letta-code"),
		pathEnv: makeTree({ letta: "" }),
		homeDir: makeTree({}),
		platform: "win32",
		runVersion: () => "0.29.12 (Letta Code)",
	});

	assert.equal(coverage.clis[0].status, "checked");
	assert.deepEqual(coverage.clis[0].checkedSurfaces, [
		"skills-local",
		"memory-git",
	]);
});

test("DeepSeek Harness prerelease versions match the verified contract exactly", () => {
	const clis = loadClis().filter((cli) => cli.id === "deepseek-harness");
	const pathEnv = makeTree({ dsh: "" });
	const homeDir = makeTree({});
	const verified = resolveCoverage({
		clis,
		pathEnv,
		homeDir,
		platform: "win32",
		runVersion: () => "0.1.2-rc.1\n",
	});
	const newer = resolveCoverage({
		clis,
		pathEnv,
		homeDir,
		platform: "linux",
		runVersion: () => "0.1.3-alpha.2\n",
	});

	assert.equal(verified.clis[0].status, "checked");
	assert.equal(verified.clis[0].assumed, false);
	assert.deepEqual(verified.clis[0].checkedSurfaces, ["rules", "skills-local"]);
	assert.equal(newer.clis[0].status, "checked");
	assert.equal(newer.clis[0].assumed, true);
});

test("an unreadable desktop version still detects the installed app", () => {
	const homeDir = makeTree({
		"Applications/ZCode.app/Contents/Info.plist": "",
	});
	const coverage = resolveCoverage({
		clis: loadClis().filter((cli) => cli.id === "zcode"),
		pathEnv: "",
		homeDir,
		platform: "darwin",
		runVersion: () => {
			assert.fail("metadata reader should not run when it is unavailable");
		},
	});

	assert.equal(coverage.clis[0].status, "unknown-version");
	assert.equal(coverage.clis[0].version, null);
	assert.equal(coverage.clis[0].path, join(homeDir, "Applications/ZCode.app"));
});

test("a newer release than verified is checked and flagged assumed", () => {
	const pathEnv = makeTree({ codex: "" });
	const coverage = resolveCoverage({
		clis: loadClis(),
		pathEnv,
		runVersion: () => "codex-cli 0.178.0",
	});
	const codex = coverage.clis.find((cli) => cli.id === "codex");

	assert.equal(coverage.checked, 1);
	assert.equal(codex?.status, "checked");
	assert.equal(codex?.assumed, true);
	assert.equal(codex?.verifiedVersion, "0.177.4");
	assert.ok(codex?.checkedSurfaces.length);
});

test("newerThan compares numeric segments and ignores suffixes", () => {
	assert.equal(newerThan("0.149.1", "0.146.0"), true);
	assert.equal(newerThan("2.1.246", "2.1.220"), true);
	assert.equal(newerThan("2.4.0", "2026.07.23-e383d2b"), false);
	assert.equal(newerThan("1.2", "1.2.0"), false);
	assert.equal(newerThan("1.2.0-rc", "1.2.0-beta"), false);
	assert.equal(newerThan("1.2.1", "1.2.0-beta"), true);
	assert.equal(newerThan("2.x", "1.9.0"), false);
	assert.equal(newerThan("1.5", "1.4.9"), true);
});

test("an older release than verified is not checked", () => {
	const pathEnv = makeTree({ "cursor-agent": "" });
	const coverage = resolveCoverage({
		clis: loadClis(),
		pathEnv,
		runVersion: () => "cursor-agent 2.4.0",
	});
	const cursor = coverage.clis.find((cli) => cli.id === "cursor");

	assert.equal(coverage.detected, 1);
	assert.equal(coverage.checked, 0);
	assert.equal(cursor?.version, "2.4.0");
	assert.equal(cursor?.status, "unverified-version");
	assert.deepEqual(cursor?.checkedSurfaces, []);
	assert.deepEqual(cursor?.unsupportedSurfaces, []);
	assert.deepEqual(cursor?.unknownSurfaces, []);
});

test("a known historical adapter version keeps its verified surfaces", () => {
	const pathEnv = makeTree({ "cursor-agent": "" });
	const coverage = resolveCoverage({
		clis: loadClis(),
		pathEnv,
		runVersion: () => "2025.09.18-7ae6800",
	});
	const cursor = coverage.clis.find((cli) => cli.id === "cursor");

	assert.equal(cursor?.status, "checked");
	assert.deepEqual(cursor?.checkedSurfaces, ["rules-root-files", "mcp"]);
	assert.deepEqual(cursor?.unsupportedSurfaces, ["hooks", "skills"]);
});

test("installed VS Code 1.130 keeps its verified Agent surfaces", () => {
	const pathEnv = makeTree({ code: "" });
	const coverage = resolveCoverage({
		clis: loadClis(),
		pathEnv,
		runVersion: () => "1.130.0\nbuild-id\narm64",
	});
	const vscode = coverage.clis.find((cli) => cli.id === "vscode");

	assert.equal(vscode?.status, "checked");
	assert.deepEqual(vscode?.checkedSurfaces, [
		"rules-root-files",
		"mcp-root-files",
		"hooks-json",
		"skills-local",
	]);
});

test("a failed version command leaves installed CLI coverage unknown", () => {
	const pathEnv = makeTree({ claude: "" });
	const coverage = resolveCoverage({
		clis: loadClis(),
		pathEnv,
		runVersion: () => null,
	});
	const claude = coverage.clis.find((cli) => cli.id === "claude-code");

	assert.equal(claude?.detected, true);
	assert.equal(claude?.version, null);
	assert.equal(claude?.status, "unknown-version");
	assert.deepEqual(claude?.checkedSurfaces, []);
});

test("orphaned Windsurf state is detected without claiming Desktop is installed", () => {
	const homeDir = makeTree({ ".codeium/windsurf/installation_id": "local" });
	const coverage = resolveCoverage({
		clis: loadClis().filter((cli) => cli.id === "devin-desktop"),
		pathEnv: "",
		homeDir,
	});
	const devin = coverage.clis[0];

	assert.equal(coverage.detected, 1);
	assert.equal(coverage.checked, 0);
	assert.equal(devin.status, "state-only");
	assert.equal(devin.path, join(homeDir, ".codeium/windsurf/installation_id"));
	assert.equal(devin.command, null);
	assert.deepEqual(devin.checkedSurfaces, []);
});

test("a dangling legacy launcher still counts as orphaned harness state", () => {
	const homeDir = makeTree({ ".codeium/windsurf/bin/.keep": "" });
	makeLinks(homeDir, {
		".codeium/windsurf/bin/windsurf": "/Applications/NoSuch.app/windsurf",
	});
	const coverage = resolveCoverage({
		clis: loadClis().filter((cli) => cli.id === "devin-desktop"),
		pathEnv: "",
		homeDir,
	});

	assert.equal(coverage.clis[0].status, "state-only");
	assert.equal(
		coverage.clis[0].path,
		join(homeDir, ".codeium/windsurf/bin/windsurf"),
	);
});

test("conditional unknowns appear only for matching Command Code directories", () => {
	const pathEnv = makeTree({ cmdc: "" });
	const clis = loadClis().filter((cli) => cli.id === "command-code");
	const inGit = makeTree({ ".git/HEAD": "" });
	const outsideGit = makeTree({ "café/.keep": "" });
	let timeoutMs;
	/** @param {string} cwd */
	const run = (cwd) =>
		resolveCoverage({
			clis,
			cwd,
			pathEnv,
			runVersion: (_path, _args, timeout) => {
				timeoutMs = timeout;
				return "1.5.0";
			},
		}).clis[0].unknownSurfaces;

	assert.deepEqual(run(inGit), ["mcp-settings", "skills-extra"]);
	assert.equal(timeoutMs, 10_000);
	assert.deepEqual(run(`${outsideGit}/café`), [
		"mcp-settings",
		"mcp-local-nonascii",
		"skills-extra",
		"skills-outside-git-ancestors",
	]);
});
