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
	];
	const [broken, drifted] = classifyFindings(findings);

	assert.deepEqual(
		[broken.severity, broken.confidence],
		["error", "confirmed"],
	);
	assert.deepEqual(
		[drifted.severity, drifted.confidence],
		["warning", "inferred"],
	);
});
