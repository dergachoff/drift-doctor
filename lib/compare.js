import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename } from "node:path";

const SURFACES = /** @type {const} */ ([
	"rules",
	"skills",
	"mcp",
	"hooks",
	"memory",
]);
const CONFIGURED = new Set(["loaded", "discovered", "declared"]);
const RULE_FILENAMES = new Set([
	".clinerules",
	".cursorrules",
	".windsurfrules",
]);

/** @typedef {"configured" | "not-configured" | "unsupported" | "unknown" | "not-covered"} ComparisonState */

/**
 * @typedef {object} ComparisonSide
 * @property {ComparisonState} state
 * @property {string[]} coverage
 * @property {("project" | "user")[]} scopes
 * @property {{ path: string }[]} evidence
 * @property {{ coverage: string, state: "unknown" | "unsupported" }[]} limitations
 */

/**
 * @typedef {object} SurfaceComparison
 * @property {"rules" | "skills" | "mcp" | "hooks" | "memory"} name
 * @property {"same" | "different" | "unknown"} result
 * @property {string} reason
 * @property {ComparisonSide} from
 * @property {ComparisonSide} to
 * @property {{ fromOnly: string[], toOnly: string[], changed: string[] }} [differences]
 */

/**
 * @typedef {object} Comparison
 * @property {import("./bootstrap.js").Bootstrap["target"]} from
 * @property {import("./bootstrap.js").Bootstrap["target"]} to
 * @property {"same" | "different" | "unknown"} status
 * @property {SurfaceComparison[]} surfaces
 */

/**
 * @param {object} opts
 * @param {import("./bootstrap.js").Bootstrap} opts.from
 * @param {import("./bootstrap.js").Bootstrap} opts.to
 * @param {import("./checks/skills.js").Skill[]} opts.skills
 * @param {import("./checks/mcp.js").ServerDef[]} opts.mcpServers
 * @param {string[]} opts.mcpIncompleteClis
 * @param {import("./checks/hooks.js").HookEvent[]} opts.hookEvents
 * @param {string[]} opts.hookIncompleteClis
 * @returns {Comparison}
 */
export function buildComparison({
	from,
	to,
	skills,
	mcpServers,
	mcpIncompleteClis,
	hookEvents,
	hookIncompleteClis,
}) {
	const surfaces = SURFACES.map((name) =>
		compareSurface(
			name,
			from,
			to,
			skills,
			mcpServers,
			mcpIncompleteClis,
			hookEvents,
			hookIncompleteClis,
		),
	);
	return {
		from: from.target,
		to: to.target,
		status: surfaces.some(({ result }) => result === "different")
			? "different"
			: surfaces.some(({ result }) => result === "unknown")
				? "unknown"
				: "same",
		surfaces,
	};
}

/**
 * @param {typeof SURFACES[number]} name
 * @param {import("./bootstrap.js").Bootstrap} from
 * @param {import("./bootstrap.js").Bootstrap} to
 * @param {import("./checks/skills.js").Skill[]} skills
 * @param {import("./checks/mcp.js").ServerDef[]} mcpServers
 * @param {string[]} mcpIncompleteClis
 * @param {import("./checks/hooks.js").HookEvent[]} hookEvents
 * @param {string[]} hookIncompleteClis
 * @returns {SurfaceComparison}
 */
function compareSurface(
	name,
	from,
	to,
	skills,
	mcpServers,
	mcpIncompleteClis,
	hookEvents,
	hookIncompleteClis,
) {
	const left = comparisonSide(from, name);
	const right = comparisonSide(to, name);
	const base = { name, from: left, to: right };
	const hasUnknownCoverage = [...left.limitations, ...right.limitations].some(
		({ state }) => state === "unknown",
	);
	if (left.state === "unknown" || right.state === "unknown") {
		return {
			...base,
			result: "unknown",
			reason: `${left.state === "unknown" ? from.target.name : to.target.name}'s ${name} state is unknown`,
		};
	}
	if (
		name === "memory" &&
		left.state === "not-covered" &&
		right.state === "not-covered"
	) {
		return {
			...base,
			result: "same",
			reason: "neither harness exposes a checked memory surface",
		};
	}
	if (left.state === "not-covered" || right.state === "not-covered") {
		return {
			...base,
			result: "unknown",
			reason: `${left.state === "not-covered" ? from.target.name : to.target.name}'s ${name} surface is not covered`,
		};
	}
	if (left.state !== right.state) {
		return {
			...base,
			result: "different",
			reason: `${from.target.name} is ${left.state}; ${to.target.name} is ${right.state}`,
		};
	}
	if (left.state !== "configured") {
		return {
			...base,
			result: "same",
			reason: `both are ${left.state}`,
		};
	}
	if (name === "memory") {
		return {
			...base,
			result: "unknown",
			reason:
				"memory provenance is inventoried; memory contents are deliberately not compared",
		};
	}
	if (name === "hooks") {
		if (
			hookIncompleteClis.includes(from.target.id) ||
			hookIncompleteClis.includes(to.target.id)
		)
			return {
				...base,
				result: "unknown",
				reason: "a checked hook configuration is invalid or unreadable",
			};
		const differences = hookDifferences(
			from.target.id,
			to.target.id,
			hookEvents,
		);
		const same = differences.fromOnly.length + differences.toOnly.length === 0;
		return {
			...base,
			result: same ? "unknown" : "different",
			reason: same
				? "checked hook event names match; handler identity is not compared"
				: hasUnknownCoverage
					? "checked hook event names differ; additional coverage is unknown"
					: "checked hook event names differ",
			differences,
		};
	}
	if (name === "mcp") {
		if (
			mcpIncompleteClis.includes(from.target.id) ||
			mcpIncompleteClis.includes(to.target.id)
		)
			return {
				...base,
				result: "unknown",
				reason: "an effective MCP definition is invalid or unreadable",
			};
		const { opaque, ...differences } = mcpDifferences(
			from.target.id,
			to.target.id,
			mcpServers,
		);
		const same = Object.values(differences).every(
			(entries) => entries.length === 0,
		);
		if (same && (opaque || hasUnknownCoverage))
			return {
				...base,
				result: "unknown",
				reason: opaque
					? "checked MCP launch shape matches; environment or header values are not compared"
					: "checked MCP definitions match; additional coverage is unknown",
				differences,
			};
		return {
			...base,
			result: same ? "same" : "different",
			reason: same
				? "checked MCP definitions match by name and non-secret launch shape"
				: hasUnknownCoverage
					? "checked MCP definitions differ; additional coverage is unknown"
					: "checked MCP definitions differ by name or launch shape",
			differences,
		};
	}
	if (name === "skills") {
		const differences = skillDifferences(from.target.id, to.target.id, skills);
		if (!differences) {
			return {
				...base,
				result: "unknown",
				reason: "a discovered skill manifest could not be read",
			};
		}
		const same = Object.values(differences).every(
			(entries) => entries.length === 0,
		);
		if (same && hasUnknownCoverage) {
			return {
				...base,
				result: "unknown",
				reason: "checked skill manifests match; additional coverage is unknown",
				differences,
			};
		}
		return {
			...base,
			result: same ? "same" : "different",
			reason: same
				? "effective skill manifests match by name and scope"
				: hasUnknownCoverage
					? "checked skill manifests differ; additional coverage is unknown"
					: "effective skill manifests differ by name or content",
			differences,
		};
	}
	const leftRules = ruleSignatures(from);
	const rightRules = ruleSignatures(to);
	if (!leftRules || !rightRules) {
		return {
			...base,
			result: "unknown",
			reason:
				"a rule source is unreadable or is a config declaration rather than plain rules",
		};
	}
	const same = JSON.stringify(leftRules) === JSON.stringify(rightRules);
	if (same && hasUnknownCoverage) {
		return {
			...base,
			result: "unknown",
			reason: "checked rule content matches; additional coverage is unknown",
		};
	}
	return {
		...base,
		result: same ? "same" : "different",
		reason: same
			? "effective rule content matches by scope"
			: hasUnknownCoverage
				? "checked rule content differs; additional coverage is unknown"
				: "effective rule content differs by scope",
	};
}

/**
 * @param {string} fromId
 * @param {string} toId
 * @param {import("./checks/hooks.js").HookEvent[]} events
 */
function hookDifferences(fromId, toId, events) {
	/** @param {string} id */
	const collect = (id) =>
		new Set(events.filter(({ cli }) => cli === id).map(({ event }) => event));
	const from = collect(fromId);
	const to = collect(toId);
	return {
		fromOnly: [...from].filter((event) => !to.has(event)).sort(),
		toOnly: [...to].filter((event) => !from.has(event)).sort(),
		changed: [],
	};
}

/**
 * @param {string} fromId
 * @param {string} toId
 * @param {import("./checks/mcp.js").ServerDef[]} servers
 */
function mcpDifferences(fromId, toId, servers) {
	/** @param {string} id */
	const collect = (id) => {
		const definitions = new Map();
		let opaque = false;
		for (const server of servers.filter(({ cli }) => cli === id)) {
			const fingerprints = definitions.get(server.name) ?? [];
			fingerprints.push(server.fingerprint);
			definitions.set(server.name, fingerprints);
			opaque ||= server.opaque;
		}
		for (const fingerprints of definitions.values()) fingerprints.sort();
		return { definitions, opaque };
	};
	const from = collect(fromId);
	const to = collect(toId);
	return {
		fromOnly: [...from.definitions.keys()]
			.filter((name) => !to.definitions.has(name))
			.sort(),
		toOnly: [...to.definitions.keys()]
			.filter((name) => !from.definitions.has(name))
			.sort(),
		changed: [...from.definitions.keys()]
			.filter(
				(name) =>
					to.definitions.has(name) &&
					JSON.stringify(from.definitions.get(name)) !==
						JSON.stringify(to.definitions.get(name)),
			)
			.sort(),
		opaque: from.opaque || to.opaque,
	};
}

/** @param {import("./bootstrap.js").Bootstrap} bootstrap @param {typeof SURFACES[number]} name */
function comparisonSide(bootstrap, name) {
	const rows = bootstrap.surfaces.filter((surface) => surface.name === name);
	const active = rows.filter(({ state }) => CONFIGURED.has(state));
	const evidence = [
		...new Map(
			active.flatMap((row) => row.evidence).map((item) => [item.path, item]),
		).values(),
	];
	const limitations = rows
		.filter(({ state }) => state === "unknown" || state === "unsupported")
		.map(({ coverage, state }) => ({
			coverage,
			state: /** @type {"unknown" | "unsupported"} */ (state),
		}));
	/** @type {ComparisonState} */
	let state;
	if (bootstrap.target.status !== "checked") state = "unknown";
	else if (active.length > 0) state = "configured";
	else if (rows.some((row) => row.state === "unknown")) state = "unknown";
	else if (rows.some((row) => row.state === "not-configured"))
		state = "not-configured";
	else if (rows.some((row) => row.state === "unsupported"))
		state = "unsupported";
	else state = "not-covered";
	return {
		state,
		coverage: [...new Set(rows.map((row) => row.coverage))],
		scopes: /** @type {("project" | "user")[]} */ ([
			...new Set(active.flatMap(({ scope }) => (scope ? [scope] : []))),
		]),
		evidence,
		limitations,
	};
}

/** @param {import("./bootstrap.js").Bootstrap} bootstrap */
function ruleSignatures(bootstrap) {
	const rows = bootstrap.surfaces.filter(
		(surface) => surface.name === "rules" && CONFIGURED.has(surface.state),
	);
	/** @type {[string, string][]} */
	const entries = [];
	const seen = new Set();
	for (const row of rows) {
		for (const { path } of row.evidence) {
			const scope = row.scope ?? "";
			const key = `${scope}\0${path}`;
			if (seen.has(key)) continue;
			seen.add(key);
			if (!plainRulePath(path)) return null;
			const digest = fileDigest(path);
			if (!digest) return null;
			entries.push([scope, digest]);
		}
	}
	return entries.sort(([left], [right]) => left.localeCompare(right));
}

/**
 * @param {string} fromId
 * @param {string} toId
 * @param {import("./checks/skills.js").Skill[]} skills
 */
function skillDifferences(fromId, toId, skills) {
	/** @param {string} id */
	const collect = (id) => {
		const result = new Map();
		for (const skill of skills.filter(({ cli }) => cli === id)) {
			const digest = fileDigest(skill.path);
			if (!digest) return null;
			result.set(`${skill.scope}:${skill.name}`, digest);
		}
		return result;
	};
	const from = collect(fromId);
	const to = collect(toId);
	if (!from || !to) return null;
	return {
		fromOnly: [...from.keys()].filter((name) => !to.has(name)).sort(),
		toOnly: [...to.keys()].filter((name) => !from.has(name)).sort(),
		changed: [...from.keys()]
			.filter((name) => to.has(name) && from.get(name) !== to.get(name))
			.sort(),
	};
}

/** @param {string} path */
function plainRulePath(path) {
	return /\.(?:md|mdc)$/i.test(path) || RULE_FILENAMES.has(basename(path));
}

/** @param {string} path */
function fileDigest(path) {
	try {
		return createHash("sha256").update(readFileSync(path)).digest("hex");
	} catch {
		return null;
	}
}
