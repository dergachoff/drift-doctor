const WARNINGS = new Set([
	"shadowing:shadowed",
	"symlinks:multi-hop",
	"mcp:drifted",
	"mcp:unverified-config",
	"skills:collision",
	"skill-locks:missing-skill",
	"skill-locks:modified-skill",
	"skill-locks:unsupported-version",
	"skill-updates:update-available",
	"skill-updates:removed-upstream",
	"skill-updates:check-unavailable",
	"memory:metadata-unavailable",
	"memory:missing-origin",
	"memory:missing-pre-commit",
	"compatibility:unsupported-config",
	"compatibility:migration-needed",
	"agents:relative-launch",
]);
const INFERRED = new Set([
	"symlinks:multi-hop",
	"mcp:drifted",
	"mcp:unverified-config",
	"skill-updates:check-unavailable",
	"memory:metadata-unavailable",
	"agents:relative-launch",
]);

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
