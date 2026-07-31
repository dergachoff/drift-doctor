import assert from "node:assert/strict";
import test from "node:test";
import { classifyFindings } from "../lib/findings.js";

test("finding classification separates breakage from inferred drift", () => {
	/** @type {import("../lib/report.js").Finding[]} */
	const findings = [
		{
			check: "mcp",
			kind: "parse-error",
			path: "/tmp/opencode.json",
			evidence: [{ path: "/tmp/opencode.json" }],
			message: "invalid JSON",
			suggestedFix: "Fix the JSON syntax.",
		},
		{
			check: "mcp",
			kind: "drifted",
			server: "db",
			definitions: [],
			evidence: [{ path: "/tmp/opencode.json", pointer: "/mcp/db" }],
			message: "definitions differ",
			suggestedFix: "Align the definitions.",
		},
		{
			check: "agents",
			kind: "relative-launch",
			cli: "devin-desktop",
			path: "/tmp/registry.json",
			agent: "codex-acp",
			evidence: [{ path: "/tmp/registry.json" }],
			message: "relative launcher",
			suggestedFix: "Verify it.",
		},
	];
	const [broken, drifted, relative] = classifyFindings(findings);

	assert.deepEqual(
		[broken.severity, broken.confidence],
		["error", "confirmed"],
	);
	assert.deepEqual(
		[drifted.severity, drifted.confidence],
		["warning", "inferred"],
	);
	assert.deepEqual(
		[relative.severity, relative.confidence],
		["warning", "inferred"],
	);
});

test("skill collisions are advisory but confirmed", () => {
	/** @type {import("../lib/report.js").Finding[]} */
	const findings = [
		{
			check: "skills",
			kind: "collision",
			name: "deploy",
			evidence: [{ path: "/repo/SKILL.md" }, { path: "/home/SKILL.md" }],
			message: "same name",
			suggestedFix: "choose one",
		},
	];

	const [collision] = classifyFindings(findings);
	assert.deepEqual(
		[collision.severity, collision.confidence],
		["warning", "confirmed"],
	);
});

test("skill lock disk drift is advisory but malformed locks fail", () => {
	/** @type {import("../lib/report.js").Finding[]} */
	const findings = [
		{
			check: "skill-locks",
			kind: "modified-skill",
			name: "review",
			evidence: [{ path: "/repo/skills-lock.json" }],
			message: "content differs",
			suggestedFix: "review it",
		},
		{
			check: "skill-locks",
			kind: "parse-error",
			name: "skills-lock.json",
			evidence: [{ path: "/repo/skills-lock.json" }],
			message: "invalid JSON",
			suggestedFix: "fix it",
		},
	];
	const [drift, broken] = classifyFindings(findings);

	assert.deepEqual(
		[drift.severity, drift.confidence],
		["warning", "confirmed"],
	);
	assert.deepEqual(
		[broken.severity, broken.confidence],
		["error", "confirmed"],
	);
});
