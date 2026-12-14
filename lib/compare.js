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
 * @property {ScopedChange[]} items
 * @property {{agent:string,reason:string,instruction:string}[]} blockers
 */

/**
 * @typedef {object} ScopedChange
 * @property {"skills"|"hooks"|"mcp"|"rules"} surface
 * @property {string} name
 * @property {"user"|"project"} scope
 * @property {"fromOnly"|"toOnly"|"changed"|"disabledFrom"|"disabledTo"|"otherScope"|"overBudget"} kind
 * @property {"project"|"user"} [fromScope]
 * @property {"project"|"user"} [toScope]
 * @property {string[]} from
 * @property {string[]} to
 */

/**
 * @typedef {object} Entry
 * @property {string} cli
 * @property {string} name
 * @property {"user"|"project"} scope
 * @property {string} path
 * @property {string|null} [digest]
 * @property {boolean} [disabled]
 * @property {boolean} [opaque]
 */

/**
 * @param {object} opts
 * @param {import("./checks/load-paths.js").CliResolution[]} opts.loadPaths
 * @param {import("./bootstrap.js").Bootstrap} opts.from
 * @param {import("./bootstrap.js").Bootstrap} opts.to
 * @param {import("./checks/skills.js").Skill[]} opts.skills
 * @param {import("./checks/mcp.js").ServerDef[]} opts.mcpServers
 * @param {ReturnType<typeof import("./checks/mcp.js").inspectMcp>["disabled"]} opts.disabled
 * @param {string[]} opts.mcpIncompleteClis
 * @param {import("./checks/hooks.js").HookEvent[]} opts.hookEvents
 * @param {string[]} opts.hookIncompleteClis
 * @returns {Comparison}
 */
export function buildComparison({
	loadPaths,
	from,
	to,
	skills,
	mcpServers,
	disabled,
	mcpIncompleteClis,
	hookEvents,
	hookIncompleteClis,
}) {
	const ids = [from.target.id, to.target.id];
	const blockers = [from, to]
		.filter((b) => b.target.status !== "checked")
		.map((b) => ({
			agent: b.target.name,
			reason: b.target.status,
			instruction: b.steps[0].instruction,
		}));

	/** @type {Record<typeof SURFACES[number], Entry[]>} */
	const inventory = {
		skills: skills
			.filter((s) => ids.includes(s.cli))
			.map((s) => ({ ...s, digest: fileDigest(s.path) })),
		hooks: hookEvents.map((e) => ({ ...e, name: e.event })),
		mcp: [
			...mcpServers.map((s) => ({
				...s,
				path: s.configPath,
				digest: s.fingerprint,
			})),
			...disabled.map((s) => ({ ...s, path: s.configPath, disabled: true })),
		],
		rules: [from, to].flatMap((b) =>
			b.surfaces.flatMap((r) =>
				r.name === "rules" && r.scope && CONFIGURED.has(r.state)
					? r.evidence.map((e) => ({
							cli: b.target.id,
							scope: r.scope ?? "project",
							name: "instructions",
							path: e.path,
							digest: plainRulePath(e.path) ? fileDigest(e.path) : null,
						}))
					: [],
			),
		),
		memory: [],
	};
	/** @type {ScopedChange[]} */
	const items = [];
	for (const { cli, files, overBudget } of loadPaths) {
		if (!overBudget || !ids.includes(cli) || blockers.length) continue;
		const paths = files.filter((f) => f.loads).map((f) => f.path);
		items.push({
			scope: "project",
			surface: "rules",
			kind: "overBudget",
			name: `${cli} · ${overBudget.bytes} bytes exceed ${overBudget.limit}`,
			from: cli === ids[0] ? paths : [],
			to: cli === ids[1] ? paths : [],
		});
	}
	const surfaces = SURFACES.map((name) => {
		const incomplete =
			name === "mcp"
				? mcpIncompleteClis
				: name === "hooks"
					? hookIncompleteClis
					: [];
		return compareSurface(
			name,
			from,
			to,
			inventory[name].filter((e) => ids.includes(e.cli)),
			ids.some((id) => incomplete.includes(id)),
			items,
		);
	});
	return {
		from: from.target,
		to: to.target,
		blockers,
		items,
		surfaces,
		status: surfaces.some((s) => s.result === "different")
			? "different"
			: surfaces.some((s) => s.result === "unknown")
				? "unknown"
				: "same",
	};
}

/**
 * @param {typeof SURFACES[number]} name
 * @param {import("./bootstrap.js").Bootstrap} from
 * @param {import("./bootstrap.js").Bootstrap} to
 * @param {Entry[]} entries
 * @param {boolean} incomplete
 * @param {ScopedChange[]} items
 * @returns {SurfaceComparison}
 */
function compareSurface(name, from, to, entries, incomplete, items) {
	const left = comparisonSide(from, name);
	const right = comparisonSide(to, name);
	const base = { name, from: left, to: right };
	for (const b of [from, to]) {
		if (
			b.target.status !== "checked" ||
			!b.surfaces.some((r) => r.name === name && r.scope)
		)
			return {
				...base,
				result: "unknown",
				reason: `${b.target.name} ${name} not checked`,
			};
	}
	if (name === "memory")
		return {
			...base,
			result: "unknown",
			reason: "Memory contents are not compared",
		};
	if (incomplete)
		return {
			...base,
			result: "unknown",
			reason: "A configuration is unreadable or unsupported",
		};
	if (entries.some((e) => !e.disabled && e.digest === null))
		return {
			...base,
			result: "unknown",
			reason: "A source cannot be compared",
		};
	const changes = scopedChanges(name, entries, from.target.id);
	items.push(...changes);
	const differences = {
		fromOnly: /** @type {string[]} */ ([]),
		toOnly: /** @type {string[]} */ ([]),
		changed: /** @type {string[]} */ ([]),
	};
	for (const change of changes) {
		const kind =
			change.kind === "fromOnly" || change.kind === "toOnly"
				? change.kind
				: "changed";
		differences[kind].push(
			name === "skills" ? `${change.scope}:${change.name}` : change.name,
		);
	}
	for (const list of Object.values(differences)) list.sort();
	const detail = name === "rules" ? base : { ...base, differences };
	if (name === "rules" && items.some((i) => i.kind === "overBudget"))
		return {
			...detail,
			result: "unknown",
			reason: "Project instructions may be truncated",
		};
	if (changes.length)
		return {
			...detail,
			result: "different",
			reason: "Differences listed above",
		};
	if (entries.some((e) => e.opaque))
		return {
			...detail,
			result: "unknown",
			reason:
				"Launch settings match, environment or header values are not compared",
		};
	if (name === "hooks" && entries.length)
		return {
			...detail,
			result: "unknown",
			reason:
				"Hook declarations match or lack comparable handlers. Behavior unverified",
		};
	if (
		[...left.limitations, ...right.limitations].some(
			(l) => l.state === "unknown",
		)
	)
		return {
			...detail,
			result: "unknown",
			reason: `No differences found in checked ${name}. Coverage is partial`,
		};
	return {
		...detail,
		result: "same",
		reason: entries.length
			? `Checked ${name} match`
			: "Neither side configured",
	};
}

/**
 * @param {ScopedChange["surface"]} surface
 * @param {Entry[]} entries
 * @param {string} source
 */
function scopedChanges(surface, entries, source) {
	/** @type {Map<string,Entry[]>} */
	const groups = new Map();
	for (const entry of entries) {
		const group = groups.get(entry.name) ?? [];
		group.push(entry);
		groups.set(entry.name, group);
	}
	/** @type {ScopedChange[]} */
	const changes = [];
	for (const [name, group] of groups) {
		const from = group.filter((e) => e.cli === source);
		const to = group.filter((e) => e.cli !== source);
		const separate =
			from.length > 0 &&
			to.length > 0 &&
			!from.some((a) => to.some((b) => a.scope === b.scope));
		for (const scope of /** @type {const} */ (["project", "user"])) {
			if (separate && scope === "user") continue;
			const [a, b] = [from, to].map((side) =>
				separate ? side : side.filter((e) => e.scope === scope),
			);
			const [x, y] = [a, b].map((side) => side.filter((e) => !e.disabled));
			if (!x.length && !y.length) continue;
			/** @type {ScopedChange["kind"]} */
			let kind;
			if (!x.length)
				kind = a.length
					? "disabledFrom"
					: from.length
						? "otherScope"
						: "toOnly";
			else if (!y.length)
				kind = b.length ? "disabledTo" : to.length ? "otherScope" : "fromOnly";
			else if (separate) kind = "otherScope";
			else {
				const [l, r] = [x, y].map((side) => side.map((e) => e.digest));
				if (surface !== "rules") {
					l.sort();
					r.sort();
				}
				if (JSON.stringify(l) === JSON.stringify(r)) continue;
				kind = "changed";
			}
			changes.push({
				surface,
				name,
				scope,
				kind,
				fromScope: (a[0] ?? from[0])?.scope,
				toScope: (b[0] ?? to[0])?.scope,
				from: (a.length ? a : from).map((e) => e.path),
				to: (b.length ? b : to).map((e) => e.path),
			});
		}
	}
	return changes;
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
