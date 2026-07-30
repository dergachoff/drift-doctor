import assert from "node:assert/strict";
import { basename } from "node:path";
import test from "node:test";
import { resolveCoverage } from "../lib/coverage.js";
import { loadClis } from "../lib/data/clis.js";
import { makeTree } from "./helpers.js";

test("coverage distinguishes checked, unsupported, and undetected CLIs", () => {
	const pathEnv = makeTree({ codex: "", omp: "", opencode: "" });
	/** @type {Record<string, string>} */
	const output = {
		codex: "codex-cli 0.146.0",
		omp: "omp/17.2.0",
		opencode: "1.18.9",
	};
	const coverage = resolveCoverage({
		clis: loadClis(),
		pathEnv,
		runVersion: (path) => output[basename(path)],
	});

	assert.equal(coverage.detected, 3);
	assert.equal(coverage.checked, 3);
	assert.deepEqual(coverage.checks, [
		"load-paths",
		"shadowing",
		"symlinks",
		"mcp",
		"hooks",
		"skills",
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
	assert.equal(
		coverage.clis.find((cli) => cli.id === "claude-code")?.status,
		"not-detected",
	);
});

test("an installed version outside the verified version is not checked", () => {
	const pathEnv = makeTree({ opencode: "" });
	const coverage = resolveCoverage({
		clis: loadClis(),
		pathEnv,
		runVersion: () => "opencode 1.19.0",
	});
	const opencode = coverage.clis.find((cli) => cli.id === "opencode");

	assert.equal(coverage.detected, 1);
	assert.equal(coverage.checked, 0);
	assert.equal(opencode?.version, "1.19.0");
	assert.equal(opencode?.status, "unverified-version");
	assert.deepEqual(opencode?.checkedSurfaces, []);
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
