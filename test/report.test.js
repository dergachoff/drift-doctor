import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { formatPretty, runReport } from "../lib/report.js";
import { makeTree } from "./helpers.js";

const EMPTY_HOME = join(tmpdir(), "drift-doctor-no-such-home");
const EMPTY_PATH = join(tmpdir(), "drift-doctor-empty-path");

/**
 * @param {string} cwd
 */
function run(cwd) {
	return runReport({ cwd, homeDir: EMPTY_HOME, pathEnv: EMPTY_PATH });
}

const pkg = JSON.parse(
	readFileSync(new URL("../package.json", import.meta.url), "utf8"),
);

test("report carries version, cwd, load paths, and well-formed findings", () => {
	const cwd = makeTree({
		"AGENTS.md": "real rules",
		"CLAUDE.md": "different rules",
		"opencode.json": "{ not json",
	});
	const report = run(cwd);
	assert.equal(report.version, pkg.version);
	assert.equal(report.cwd, cwd);
	assert.ok(report.loadPaths.length > 0);

	assert.ok(report.findings.length >= 2);
	const checks = new Set(report.findings.map((f) => f.check));
	assert.ok(checks.has("shadowing"));
	assert.ok(checks.has("mcp"));
	for (const finding of report.findings) {
		assert.equal(typeof finding.check, "string");
		assert.equal(typeof finding.kind, "string");
		assert.equal(typeof finding.message, "string");
		assert.equal(typeof finding.suggestedFix, "string");
	}
});

test("clean tree produces no findings", () => {
	const cwd = makeTree({ "AGENTS.md": "rules" });
	const report = run(cwd);
	assert.deepEqual(report.findings, []);
});

test("pretty format lists load paths and findings with fixes", () => {
	const cwd = makeTree({ "opencode.json": "{ not json" });
	const out = formatPretty(run(cwd));
	assert.match(out, /LOAD PATHS/);
	assert.match(out, /FINDINGS \(1\)/);
	assert.match(out, /\[mcp:parse-error\]/);
	assert.match(out, /fix: /);
});

test("pretty format says when there are no findings", () => {
	const cwd = makeTree({ "AGENTS.md": "rules" });
	assert.match(formatPretty(run(cwd)), /FINDINGS: none/);
});

test("pretty collapses homeDir paths to ~ and never repeats the state word", () => {
	const homeDir = makeTree({ ".claude/CLAUDE.md": "rules" });
	const cwd = makeTree({ "AGENTS.md": "rules" });
	const report = runReport({ cwd, homeDir, pathEnv: EMPTY_PATH });
	const out = formatPretty(report, homeDir);
	assert.match(out, /~\/\.claude\/CLAUDE\.md/);
	assert.ok(!out.includes(`${homeDir}/`));
	assert.ok(!out.includes("— loads"));
});
