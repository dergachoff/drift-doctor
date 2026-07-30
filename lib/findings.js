const WARNINGS = new Set([
	"shadowing:shadowed",
	"symlinks:multi-hop",
	"mcp:drifted",
	"skills:collision",
	"skill-locks:missing-skill",
	"skill-locks:modified-skill",
	"skill-locks:unsupported-version",
	"compatibility:unsupported-config",
]);
const INFERRED = new Set(["symlinks:multi-hop", "mcp:drifted"]);

/**
 * @typedef {object} Classification
 * @property {"error" | "warning"} severity
 * @property {"confirmed" | "inferred"} confidence
 */

/**
 * @param {import("./report.js").Finding[]} findings
 * @returns {(import("./report.js").Finding & Classification)[]}
 */
export function classifyFindings(findings) {
	return findings.map((finding) => {
		const key = `${finding.check}:${finding.kind}`;
		return {
			...finding,
			severity: WARNINGS.has(key) ? "warning" : "error",
			confidence: INFERRED.has(key) ? "inferred" : "confirmed",
		};
	});
}
