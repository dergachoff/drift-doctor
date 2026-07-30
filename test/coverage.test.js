import assert from "node:assert/strict";
import { basename } from "node:path";
import test from "node:test";
import { resolveCoverage } from "../lib/coverage.js";
import { loadClis } from "../lib/data/clis.js";
import { makeTree } from "./helpers.js";

test("coverage reports checked and undetected CLIs", () => {
	const pathEnv = makeTree({
		codex: "",
		"cursor-agent": "",
		omp: "",
		opencode: "",
	});
	/** @type {Record<string, string>} */
	const output = {
		codex: "codex-cli 0.146.0",
		"cursor-agent": "2025.09.18-7ae6800",
		omp: "omp/17.2.0",
		opencode: "1.18.9",
	};
	const coverage = resolveCoverage({
		clis: loadClis(),
		pathEnv,
		runVersion: (path) => output[basename(path)],
	});

	assert.equal(coverage.detected, 4);
	assert.equal(coverage.checked, 4);
	assert.deepEqual(coverage.checks, [
		"load-paths",
		"shadowing",
		"symlinks",
		"mcp",
		"hooks",
		"skills",
		"compatibility",
	]);
	assert.equal(
		coverage.clis.find((cli) => cli.id === "opencode")?.status,
		"checked",
	);
	assert.equal(
		coverage.clis.find((cli) => cli.id === "codex")?.status,
		"checked",
	);
	assert.deepEqual(
		coverage.clis.find((cli) => cli.id === "codex")?.checkedSurfaces,
		["rules-user-config", "hooks-json", "skills-local"],
	);
	assert.deepEqual(
		coverage.clis.find((cli) => cli.id === "omp")?.checkedSurfaces,
		["rules-core", "mcp-native", "skills-native"],
	);
	assert.deepEqual(
		coverage.clis.find((cli) => cli.id === "cursor")?.checkedSurfaces,
		["rules-root-files", "mcp"],
	);
	assert.deepEqual(
		coverage.clis.find((cli) => cli.id === "cursor")?.unsupportedSurfaces,
		["hooks", "skills"],
	);
	assert.equal(
		coverage.clis.find((cli) => cli.id === "claude-code")?.status,
		"not-detected",
	);
});

test("an installed version outside the verified version is not checked", () => {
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
