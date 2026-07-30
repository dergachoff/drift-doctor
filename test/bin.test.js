import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { makeTree } from "./helpers.js";

const BIN = new URL("../bin/drift-doctor.js", import.meta.url).pathname;
const EMPTY_HOME = join(tmpdir(), "drift-doctor-no-such-home");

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
			PATH: join(tmpdir(), "drift-doctor-empty-path"),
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
});

test("findings: exit 1 and findings in the report", () => {
	const cwd = makeTree({ "opencode.json": "{ not json" });
	const result = runBin(cwd);
	assert.equal(result.status, 1);
	const report = JSON.parse(result.stdout);
	assert.ok(report.findings.length > 0);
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

test("--help and --version exit 0", () => {
	const cwd = makeTree({});
	assert.equal(runBin(cwd, ["--help"]).status, 0);
	const version = runBin(cwd, ["--version"]);
	assert.equal(version.status, 0);
	assert.match(version.stdout, /^\d+\.\d+\.\d+/);
});

test("unknown argument exits 2", () => {
	const cwd = makeTree({});
	assert.equal(runBin(cwd, ["--bogus"]).status, 2);
});
