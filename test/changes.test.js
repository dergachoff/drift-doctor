import assert from "node:assert/strict";
import test from "node:test";
import { buildChanges } from "../lib/changes.js";

/** @type {import("../lib/coverage.js").Coverage} */
const coverage = {
	detected: 1,
	checked: 1,
	checks: ["mcp"],
	clis: [
		{
			id: "codex",
			name: "Codex",
			detected: true,
			command: "codex",
			path: "/bin/codex",
			version: "1.0.0",
			verifiedVersion: "1.0.0",
			supported: true,
			supportedSurfaces: ["mcp"],
			checkedSurfaces: ["mcp"],
			unsupportedSurfaces: [],
			migrationSurfaces: [],
			unknownSurfaces: [],
			status: "checked",
			assumed: false,
		},
	],
};

/**
 * @param {import("../lib/checks/mcp.js").McpFinding["kind"]} kind
 * @param {string} path
 * @returns {import("../lib/report.js").ReportedFinding}
 */
function finding(kind, path) {
	return {
		check: "mcp",
		kind,
		severity: "error",
		confidence: "confirmed",
		evidence: [{ path }],
		message: "diagnostic",
		suggestedFix: "fix it",
	};
}

/**
 * @param {import("../lib/report.js").ReportedFinding[]} findings
 * @returns {import("../lib/report.js").Report}
 */
function report(findings) {
	return {
		version: "0.0.0",
		cwd: "/repo",
		coverage,
		loadPaths: [],
		skills: [],
		skillLocks: [],
		memoryRepositories: [],
		findings,
	};
}

test("changes identify resolved and introduced findings by structured evidence", () => {
	const previous = {
		...report([]),
		findings: [
			{
				...finding("missing-binary", "/repo/a.json"),
				privateValue: "do-not-copy",
			},
			finding("invalid-entry", "/repo/b.json"),
		],
	};
	const current = report([
		finding("invalid-entry", "/repo/b.json"),
		finding("parse-error", "/repo/c.json"),
	]);

	const changes = buildChanges(current, previous);

	assert.equal(changes.status, "mixed");
	assert.equal(changes.unchanged, 1);
	assert.deepEqual(changes.resolved, [
		{
			check: "mcp",
			kind: "missing-binary",
			severity: "error",
			confidence: "confirmed",
			evidence: [{ path: "/repo/a.json" }],
		},
	]);
	assert.equal(changes.introduced[0].kind, "parse-error");
	assert.doesNotMatch(JSON.stringify(changes), /do-not-copy|diagnostic|fix it/);
});

test("changes ignore evidence order", () => {
	const previousFinding = finding("drifted", "/repo/a.json");
	previousFinding.evidence.push({ path: "/repo/b.json", pointer: "/mcp/x" });
	const currentFinding = {
		...previousFinding,
		evidence: [...previousFinding.evidence].reverse(),
	};

	const previous = {
		...report([previousFinding]),
		coverage: {
			clis: coverage.clis.map((cli) => ({
				status: cli.status,
				checkedSurfaces: cli.checkedSurfaces,
				version: cli.version,
				id: cli.id,
			})),
			checks: coverage.checks,
			checked: coverage.checked,
			detected: coverage.detected,
		},
	};
	const changes = buildChanges(report([currentFinding]), previous);

	assert.equal(changes.status, "unchanged");
	assert.equal(changes.unchanged, 1);
});

test("changes refuse resolution claims when coverage changed", () => {
	const previous = report([finding("missing-binary", "/repo/a.json")]);
	const current = {
		...report([]),
		coverage: { ...coverage, checks: ["mcp", "hooks"] },
	};

	const changes = buildChanges(current, previous);

	assert.equal(changes.status, "unknown");
	assert.deepEqual(changes.resolved, []);
	assert.match(changes.reason ?? "", /coverage changed/i);
});

test("changes require matching report version and working directory", () => {
	assert.throws(
		() => buildChanges(report([]), { ...report([]), version: "0.1.0" }),
		/version/,
	);
	assert.throws(
		() => buildChanges(report([]), { ...report([]), cwd: "/other" }),
		/different working directory/,
	);
	assert.throws(
		() =>
			buildChanges(report([]), {
				...report([]),
				findings: [
					{ ...finding("parse-error", "/repo/a.json"), kind: "bad\u001b[31m" },
				],
			}),
		/invalid/,
	);
});
