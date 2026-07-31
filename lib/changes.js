/**
 * @typedef {object} FindingReference
 * @property {string} check
 * @property {string} kind
 * @property {"error" | "warning"} severity
 * @property {"confirmed" | "inferred"} confidence
 * @property {import("./evidence.js").Evidence[]} evidence
 */

/**
 * @typedef {object} Changes
 * @property {"improved" | "regressed" | "mixed" | "unchanged" | "unknown"} status
 * @property {FindingReference[]} resolved
 * @property {FindingReference[]} introduced
 * @property {number} unchanged
 * @property {string} [reason]
 */

/**
 * @param {import("./report.js").Report} current
 * @param {unknown} previous
 * @returns {Changes}
 */
export function buildChanges(current, previous) {
	const prior = validateReport(previous);
	if (prior.version !== current.version)
		throw new Error(
			"prior report schema version does not match current version",
		);
	if (prior.cwd !== current.cwd)
		throw new Error(
			"prior report was created for a different working directory",
		);
	if (coverageKey(prior.coverage) !== coverageKey(current.coverage)) {
		return {
			status: "unknown",
			resolved: [],
			introduced: [],
			unchanged: 0,
			reason:
				"Checked CLI or surface coverage changed; resolved findings cannot be proven.",
		};
	}
	const before = new Map(
		prior.findings.map((finding) => [findingKey(finding), finding]),
	);
	const after = new Map(
		current.findings.map((finding) => [findingKey(finding), finding]),
	);
	const resolved = [...before]
		.filter(([key]) => !after.has(key))
		.map(([, finding]) => reference(finding));
	const introduced = [...after]
		.filter(([key]) => !before.has(key))
		.map(([, finding]) => reference(finding));
	const unchanged = [...after.keys()].filter((key) => before.has(key)).length;
	const status =
		resolved.length > 0
			? introduced.length > 0
				? "mixed"
				: "improved"
			: introduced.length > 0
				? "regressed"
				: "unchanged";
	return {
		status,
		resolved,
		introduced,
		unchanged,
	};
}

/** @param {unknown} value */
function coverageKey(value) {
	if (!value || typeof value !== "object")
		throw new Error("prior report has invalid coverage");
	const coverage = /** @type {Record<string, unknown>} */ (value);
	if (
		!Array.isArray(coverage.checks) ||
		!coverage.checks.every(validText) ||
		!Array.isArray(coverage.clis)
	)
		throw new Error("prior report has invalid coverage");
	const checked = coverage.clis.flatMap((value) => {
		if (!value || typeof value !== "object")
			throw new Error("prior report has invalid coverage");
		const cli = /** @type {Record<string, unknown>} */ (value);
		if (cli.status !== "checked") return [];
		if (
			!validText(cli.id) ||
			!validText(cli.version) ||
			!Array.isArray(cli.checkedSurfaces) ||
			!cli.checkedSurfaces.every(validText)
		)
			throw new Error("prior report has invalid coverage");
		return [[cli.id, cli.version, [...cli.checkedSurfaces].sort()]];
	});
	return JSON.stringify([[...coverage.checks].sort(), checked.sort()]);
}

/** @param {unknown} value */
function validateReport(value) {
	if (!value || typeof value !== "object")
		throw new Error("prior report must be a JSON object");
	const report = /** @type {Record<string, unknown>} */ (value);
	if (typeof report.version !== "string" || typeof report.cwd !== "string")
		throw new Error("prior report is missing version or cwd");
	if (!report.coverage || typeof report.coverage !== "object")
		throw new Error("prior report is missing coverage");
	if (!Array.isArray(report.findings))
		throw new Error("prior report is missing findings");
	return {
		version: report.version,
		cwd: report.cwd,
		coverage: report.coverage,
		findings: report.findings.map((finding, index) =>
			validateFinding(finding, index),
		),
	};
}

/**
 * @param {unknown} value
 * @param {number} index
 * @returns {FindingReference}
 */
function validateFinding(value, index) {
	if (!value || typeof value !== "object")
		throw new Error(`prior report finding ${index + 1} is invalid`);
	const finding = /** @type {Record<string, unknown>} */ (value);
	if (
		!validText(finding.check) ||
		!validText(finding.kind) ||
		typeof finding.severity !== "string" ||
		!["error", "warning"].includes(finding.severity) ||
		typeof finding.confidence !== "string" ||
		!["confirmed", "inferred"].includes(finding.confidence) ||
		!Array.isArray(finding.evidence) ||
		finding.evidence.length === 0
	)
		throw new Error(`prior report finding ${index + 1} is invalid`);
	const evidence = finding.evidence.map((item) => {
		if (!item || typeof item !== "object")
			throw new Error(`prior report finding ${index + 1} has invalid evidence`);
		const entry = /** @type {Record<string, unknown>} */ (item);
		if (
			!validText(entry.path) ||
			(entry.pointer !== undefined &&
				(typeof entry.pointer !== "string" ||
					hasControlCharacters(entry.pointer)))
		)
			throw new Error(`prior report finding ${index + 1} has invalid evidence`);
		return entry.pointer === undefined
			? { path: entry.path }
			: { path: entry.path, pointer: entry.pointer };
	});
	return {
		check: finding.check,
		kind: finding.kind,
		severity: /** @type {"error" | "warning"} */ (finding.severity),
		confidence: /** @type {"confirmed" | "inferred"} */ (finding.confidence),
		evidence,
	};
}

/**
 * @param {unknown} value
 * @returns {value is string}
 */
function validText(value) {
	return (
		typeof value === "string" &&
		value.length > 0 &&
		!hasControlCharacters(value)
	);
}

/** @param {string} value */
function hasControlCharacters(value) {
	return [...value].some((character) => {
		const code = character.codePointAt(0) ?? 0;
		return code < 32 || code === 127;
	});
}

/** @param {FindingReference} finding */
function findingKey(finding) {
	const evidence = [...finding.evidence]
		.map(({ path, pointer = "" }) => [path, pointer])
		.sort(([pathA, pointerA], [pathB, pointerB]) =>
			pathA === pathB
				? pointerA.localeCompare(pointerB)
				: pathA.localeCompare(pathB),
		);
	return JSON.stringify([finding.check, finding.kind, evidence]);
}

/** @param {FindingReference} finding */
function reference(finding) {
	return {
		check: finding.check,
		kind: finding.kind,
		severity: finding.severity,
		confidence: finding.confidence,
		evidence: finding.evidence,
	};
}
