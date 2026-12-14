import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { serverEntries } from "./checks/mcp.js";
import { parseJson, valueAt } from "./json.js";
import {
	configFilePaths,
	configLocationPath,
	expandHome,
	findGitRoot,
} from "./paths.js";
import { parseTomlServers } from "./toml.js";
import { parseYamlSection } from "./yaml.js";

/** @typedef {"loaded" | "discovered" | "declared" | "not-configured" | "unsupported" | "unknown"} SurfaceState */

/**
 * @typedef {object} BootstrapSurface
 * @property {"rules" | "skills" | "mcp" | "hooks" | "memory" | "agents"} name
 * @property {"project" | "user"} [scope]
 * @property {string} coverage
 * @property {SurfaceState} state
 * @property {{ path: string }[]} evidence
 */

/**
 * @typedef {object} BootstrapStep
 * @property {"resolve-finding" | "configure" | "inspect" | "verify"} action
 * @property {string} instruction
 * @property {"rules" | "skills" | "mcp" | "hooks" | "memory" | "agents"} [surface]
 * @property {"project" | "user"} [scope]
 * @property {string} [check]
 * @property {"error" | "warning"} [severity]
 * @property {"confirmed" | "inferred"} [confidence]
 * @property {{ path: string }[]} [evidence]
 */

/**
 * @typedef {object} Bootstrap
 * @property {{ id: string, name: string, status: string, version: string | null, verifiedVersion: string, assumed: boolean, verified: string, sources: string[] }} target
 * @property {"ready" | "needs-attention" | "unknown"} status
 * @property {BootstrapSurface[]} surfaces
 * @property {BootstrapStep[]} steps
 * @property {string[]} guardrails
 */

/**
 * Builds a target-specific, read-only setup plan from the same verified facts
 * as the diagnostic report.
 *
 * @param {object} opts
 * @param {string} opts.targetId
 * @param {string} opts.cwd
 * @param {string} opts.homeDir
 * @param {import("./coverage.js").Coverage} opts.coverage
 * @param {import("./data/clis.js").CliEntry[]} opts.clis
 * @param {import("./checks/load-paths.js").CliResolution[]} opts.loadPaths
 * @param {import("./checks/skills.js").Skill[]} opts.skills
 * @param {import("./checks/memory.js").MemoryRepository[]} opts.memoryRepositories
 * @param {import("./report.js").ReportedFinding[]} opts.findings
 * @returns {Bootstrap}
 */
export function buildBootstrap({
	targetId,
	cwd,
	homeDir,
	coverage,
	clis,
	loadPaths,
	skills,
	memoryRepositories,
	findings,
}) {
	const cli = clis.find((entry) => entry.id === targetId);
	const target = coverage.clis.find((entry) => entry.id === targetId);
	if (!cli || !target) {
		throw new Error(
			`unknown target "${targetId}"; known targets: ${clis.map(({ id }) => id).join(", ")}`,
		);
	}

	/** @type {BootstrapSurface[]} */
	const surfaces =
		target.status === "checked"
			? checkedSurfaces({
					cli,
					target,
					cwd,
					homeDir,
					loadPaths,
					skills,
					memoryRepositories,
				})
			: target.supportedSurfaces.flatMap((coverageName) => {
					const name = surfaceName(coverageName);
					return surfaceScopes(cli, name).map((scope) => ({
						name,
						scope,
						coverage: coverageName,
						state: /** @type {const} */ ("unknown"),
						evidence: [],
					}));
				});
	const steps =
		target.status === "checked"
			? setupSteps({
					cli,
					targetId,
					cwd,
					homeDir,
					clis: clis.filter(
						(entry) =>
							coverage.clis.find(({ id }) => id === entry.id)?.status ===
							"checked",
					),
					loadPaths,
					skills,
					findings,
					surfaces,
				})
			: [unknownStep(cli, target)];
	steps.push({
		action: "verify",
		instruction: `Rerun drift-doctor --target ${targetId} after changes and confirm each intended target surface from its reported evidence; unknown surfaces still need adapter verification.`,
	});

	return {
		target: {
			id: target.id,
			name: target.name,
			status: target.status,
			version: target.version,
			verifiedVersion: target.verifiedVersion,
			assumed: target.assumed,
			verified: cli.verified,
			sources: cli.sources,
		},
		status:
			target.status !== "checked"
				? "unknown"
				: surfaces.some((surface) => surface.state === "unknown")
					? "unknown"
					: steps.some((step) => step.action !== "verify")
						? "needs-attention"
						: "ready",
		surfaces,
		steps,
		guardrails: [
			"Do not overwrite conflicting workflow files or choose a majority winner; reconcile their intent first.",
			"Never print or copy secret values while translating MCP or hook configuration; preserve secret references instead.",
			"Never read or copy agent memory contents or remote values; use provenance metadata only.",
		],
	};
}

/** @param {string} coverage */
function surfaceName(coverage) {
	if (coverage.startsWith("rules")) return /** @type {const} */ ("rules");
	if (coverage.startsWith("skills")) return /** @type {const} */ ("skills");
	if (coverage.startsWith("mcp")) return /** @type {const} */ ("mcp");
	if (coverage.startsWith("memory")) return /** @type {const} */ ("memory");
	if (coverage.startsWith("agents")) return /** @type {const} */ ("agents");
	return /** @type {const} */ ("hooks");
}

/**
 * @param {object} opts
 * @param {import("./data/clis.js").CliEntry} opts.cli
 * @param {import("./coverage.js").CliCoverage} opts.target
 * @param {string} opts.cwd
 * @param {string} opts.homeDir
 * @param {import("./checks/load-paths.js").CliResolution[]} opts.loadPaths
 * @param {import("./checks/skills.js").Skill[]} opts.skills
 * @param {import("./checks/memory.js").MemoryRepository[]} opts.memoryRepositories
 */
function checkedSurfaces({
	cli,
	target,
	cwd,
	homeDir,
	loadPaths,
	skills,
	memoryRepositories,
}) {
	/** @type {BootstrapSurface[]} */
	const surfaces = target.checkedSurfaces.flatMap((coverageName) => {
		const name = surfaceName(coverageName);
		return surfaceScopes(cli, name).map((scope) => {
			let paths = [];
			if (name === "rules") {
				paths = loadPaths
					.filter((entry) => entry.cli === cli.id && entry.scope === scope)
					.flatMap((entry) =>
						entry.files.filter((file) => file.loads).map(({ path }) => path),
					);
			} else if (name === "skills") {
				paths = skills
					.filter((skill) => skill.cli === cli.id && skill.scope === scope)
					.map(({ path }) => path);
			} else if (name === "memory") {
				paths = memoryRepositories
					.filter(
						(repository) =>
							repository.cli === cli.id && repository.scope === scope,
					)
					.map(({ path }) => path);
			} else if (name === "agents") {
				paths = existingLocations(
					(cli.agentRegistry?.locations ?? []).filter(
						(location) => location.scope === scope,
					),
					cwd,
					homeDir,
				);
			} else {
				const locations =
					name === "mcp" ? (cli.mcp ?? []) : (cli.hooks?.locations ?? []);
				paths = declarations(locations, cwd, homeDir, cli.mcpTable)
					.filter((entry) => entry.scope === scope)
					.map(({ path }) => path);
			}
			/** @type {SurfaceState} */
			const state =
				paths.length === 0
					? "not-configured"
					: name === "rules"
						? "loaded"
						: name === "skills" || name === "memory"
							? "discovered"
							: "declared";
			return {
				name,
				scope,
				coverage: coverageName,
				state,
				evidence: paths.map((path) => ({ path })),
			};
		});
	});
	for (const unsupported of target.unsupportedSurfaces) {
		surfaces.push({
			name: surfaceName(unsupported),
			coverage: unsupported,
			state: "unsupported",
			evidence: existingLocations(
				cli.unsupportedConfigs?.find(({ surface }) => surface === unsupported)
					?.locations ?? [],
				cwd,
				homeDir,
			).map((path) => ({ path })),
		});
	}
	for (const unknown of target.unknownSurfaces) {
		surfaces.push({
			name: surfaceName(unknown),
			coverage: unknown,
			state: "unknown",
			evidence: existingLocations(
				cli.unknownConfigs?.find(({ surface }) => surface === unknown)
					?.locations ?? [],
				cwd,
				homeDir,
			).map((path) => ({ path })),
		});
	}
	return surfaces;
}

/** @param {import("./data/clis.js").CliEntry} cli @param {"rules" | "skills" | "mcp" | "hooks" | "memory" | "agents"} surface */
function surfaceScopes(cli, surface) {
	const locations =
		surface === "rules"
			? cli.rules
			: surface === "skills"
				? cli.skills?.locations
				: surface === "mcp"
					? cli.mcp
					: surface === "memory"
						? cli.memory?.roots
						: surface === "agents"
							? cli.agentRegistry?.locations
							: cli.hooks?.locations;
	return [...new Set((locations ?? []).map(({ scope }) => scope))];
}

/**
 * @param {object} opts
 * @param {import("./data/clis.js").CliEntry} opts.cli
 * @param {string} opts.targetId
 * @param {string} opts.cwd
 * @param {string} opts.homeDir
 * @param {import("./data/clis.js").CliEntry[]} opts.clis
 * @param {import("./checks/load-paths.js").CliResolution[]} opts.loadPaths
 * @param {import("./checks/skills.js").Skill[]} opts.skills
 * @param {import("./report.js").ReportedFinding[]} opts.findings
 * @param {BootstrapSurface[]} opts.surfaces
 * @returns {BootstrapStep[]}
 */
function setupSteps({
	cli,
	targetId,
	cwd,
	homeDir,
	clis,
	loadPaths,
	skills,
	findings,
	surfaces,
}) {
	const targetSkills = skills.filter((skill) => skill.cli === targetId);
	const targetPaths = new Set([
		...loadPaths
			.filter((entry) => entry.cli === targetId)
			.flatMap((entry) => entry.files.map(({ path }) => path)),
		...targetSkills.map(({ path }) => path),
		...existingLocations(
			[
				...(cli.mcp ?? []),
				...(cli.hooks?.locations ?? []),
				...(cli.agentRegistry?.locations ?? []),
			],
			cwd,
			homeDir,
		),
	]);
	const targetFindings = findings.filter((finding) => {
		if (
			finding.check === "skills" &&
			"kind" in finding &&
			finding.kind === "collision"
		)
			return finding.ambiguousClis?.includes(targetId) ?? false;
		return "cli" in finding
			? finding.cli === targetId
			: finding.evidence.some(({ path }) => targetPaths.has(path));
	});
	const skillCollisions = targetFindings.filter(
		(finding) =>
			finding.check === "skills" &&
			"kind" in finding &&
			finding.kind === "collision",
	);
	const hasSkillCollisions = skillCollisions.length > 0;
	/** @type {BootstrapStep[]} */
	const steps = targetFindings
		.filter((finding) => !skillCollisions.includes(finding))
		.sort(
			(a, b) => Number(b.severity === "error") - Number(a.severity === "error"),
		)
		.map((finding) => ({
			action: /** @type {const} */ ("resolve-finding"),
			surface: "surface" in finding ? surfaceName(finding.surface) : undefined,
			check: finding.check,
			severity: finding.severity,
			confidence: finding.confidence,
			instruction:
				finding.check === "compatibility"
					? `${finding.suggestedFix} Then verify adapter evidence for the new installed version before relying on that surface.`
					: finding.suggestedFix,
			evidence: finding.evidence,
		}));
	if (hasSkillCollisions) {
		const names = skillCollisions
			.flatMap((finding) => ("name" in finding ? [finding.name] : []))
			.sort();
		const collisionStep = {
			action: /** @type {const} */ ("resolve-finding"),
			surface: /** @type {const} */ ("skills"),
			check: "skills",
			severity: skillCollisions[0].severity,
			confidence: skillCollisions[0].confidence,
			instruction: `Resolve ${names.length} same-name skill collision${names.length === 1 ? "" : "s"} with no verified ${cli.name} winner: ${names.join(", ")}. Choose one canonical physical copy per name, or verify and declare ${cli.name}'s collision precedence.`,
			evidence: [
				...new Map(
					skillCollisions
						.flatMap((finding) =>
							"copies" in finding && finding.copies
								? finding.copies.flatMap(({ paths }) =>
										paths.map((path) => ({ path })),
									)
								: finding.evidence,
						)
						.map((item) => [item.path, item]),
				).values(),
			],
		};
		const firstAdvisory = steps.findIndex((step) => step.severity !== "error");
		steps.splice(
			firstAdvisory === -1 ? steps.length : firstAdvisory,
			0,
			collisionStep,
		);
	}
	for (const surface of surfaces) {
		if (surface.state === "unknown") {
			const config = cli.unknownConfigs?.find(
				({ surface: name }) => name === surface.coverage,
			);
			if (config) {
				steps.push({
					action: "inspect",
					surface: surface.name,
					instruction: config.reason,
					evidence: surface.evidence,
				});
			}
			continue;
		}
		if (surface.state !== "not-configured") continue;
		if (!surface.scope) continue;
		const peers = [
			...new Map(
				peerEvidence(
					surface.name,
					targetId,
					cwd,
					homeDir,
					clis,
					loadPaths,
					skills,
					surface.scope,
				).map((evidence) => [evidence.path, evidence]),
			).values(),
		];
		if (peers.length === 0) continue;
		const destination = preferredLocation(
			surface.name,
			cli,
			cwd,
			homeDir,
			surface.scope,
		);
		if (!destination) continue;
		steps.push({
			action: "configure",
			surface: surface.name,
			scope: surface.scope,
			instruction: instruction(surface.name, destination, cli.ruleBootstrap),
			evidence: peers.map(({ path }) => ({ path })),
		});
	}
	return steps;
}

/**
 * @param {"rules" | "skills" | "mcp" | "hooks" | "memory" | "agents"} surface
 * @param {string} targetId
 * @param {string} cwd
 * @param {string} homeDir
 * @param {import("./data/clis.js").CliEntry[]} clis
 * @param {import("./checks/load-paths.js").CliResolution[]} loadPaths
 * @param {import("./checks/skills.js").Skill[]} skills
 * @param {"project" | "user"} scope
 */
function peerEvidence(
	surface,
	targetId,
	cwd,
	homeDir,
	clis,
	loadPaths,
	skills,
	scope,
) {
	if (surface === "memory" || surface === "agents") return [];
	if (surface === "rules") {
		return loadPaths
			.filter((entry) => entry.cli !== targetId && entry.scope === scope)
			.flatMap((entry) =>
				entry.files
					.filter((file) => file.loads)
					.map(({ path }) => ({ path, scope: entry.scope })),
			);
	}
	if (surface === "skills") {
		return skills
			.filter((skill) => skill.cli !== targetId && skill.scope === scope)
			.map(({ path, scope }) => ({ path, scope }));
	}
	return clis
		.filter((entry) => entry.id !== targetId)
		.flatMap((entry) =>
			declarations(
				surface === "mcp" ? (entry.mcp ?? []) : (entry.hooks?.locations ?? []),
				cwd,
				homeDir,
				entry.mcpTable,
			).filter((entry) => entry.scope === scope),
		);
}

/**
 * @param {"rules" | "skills" | "mcp" | "hooks" | "memory" | "agents"} surface
 * @param {import("./data/clis.js").CliEntry} cli
 * @param {string} cwd
 * @param {string} homeDir
 * @param {"project" | "user"} scope
 */
function preferredLocation(surface, cli, cwd, homeDir, scope) {
	if (surface === "memory" || surface === "agents") return null;
	if (surface === "rules") {
		const scoped = cli.rules.filter((entry) => entry.scope === scope);
		const rule = scoped.find((entry) => entry.preferred) ?? scoped[0];
		if (!rule) return null;
		if (rule.scope === "user") {
			return rule.baseDir
				? join(expandHome(rule.baseDir, homeDir), rule.filenames[0])
				: null;
		}
		return join(
			rule.walkUp?.mode === "cwd" ? cwd : (findGitRoot(cwd) ?? cwd),
			rule.filenames[0],
		);
	}
	const locations =
		surface === "skills"
			? cli.skills?.locations
			: surface === "mcp"
				? cli.mcp
				: cli.hooks?.locations;
	const location = locations?.find((entry) => entry.scope === scope);
	if (!location) return null;
	const path = configLocationPath(location, cwd, homeDir);
	return "directory" in location && location.directory && !location.extensions
		? join(path, "hooks.json")
		: path;
}

/**
 * @param {"rules" | "skills" | "mcp" | "hooks" | "memory" | "agents"} surface
 * @param {string} destination
 * @param {import("./data/clis.js").CliEntry["ruleBootstrap"]} ruleBootstrap
 */
function instruction(surface, destination, ruleBootstrap) {
	if (surface === "rules") {
		if (ruleBootstrap === "read-list")
			return `Add the applicable peer instruction paths listed in evidence to the read list in ${destination}; keep project paths relative to the invocation directory.`;
		return `Reconcile the loaded peer instructions listed in evidence, then create ${destination} with only the portable shared rules.`;
	}
	if (surface === "skills") {
		return `Review the peer skill manifests listed in evidence and install only target-compatible skills under ${destination}.`;
	}
	return `Translate the peer ${surface.toUpperCase()} declarations listed in evidence into ${destination} using this target's syntax.`;
}

/**
 * @param {import("./data/clis.js").CliEntry} cli
 * @param {import("./coverage.js").CliCoverage} target
 * @returns {BootstrapStep}
 */
function unknownStep(cli, target) {
	const commands = cli.detect.commands.join(" or ");
	let instruction;
	if (target.status === "state-only")
		instruction = `Configuration exists at ${target.path}, but ${commands || cli.name} was not detected. Check the installation and review the old settings before migrating.`;
	else if (target.status === "not-detected")
		instruction = commands
			? `Install ${cli.name} or put ${commands} on PATH, then rerun.`
			: `Check that ${cli.name} is installed on a supported platform.`;
	else if (target.status === "unknown-version")
		instruction = `Check that ${cli.name} can report its version, then rerun.`;
	else
		instruction = `Verify support for ${cli.name} ${target.version ?? ""} against the cited sources. The adapter was checked at ${target.verifiedVersion}.`;
	return { action: "inspect", instruction };
}

/**
 * @param {{ scope: "project" | "user", path: string, root?: "git-root" | "cwd", directory?: boolean }[]} locations
 * @param {string} cwd
 * @param {string} homeDir
 */
function existingLocations(locations, cwd, homeDir) {
	return locations
		.flatMap((location) => configFilePaths(location, cwd, homeDir))
		.filter((path) => existsSync(path));
}

/**
 * @param {{ scope: "project" | "user", path: string, root?: "git-root" | "cwd", walkUp?: boolean | "bounded" | "nearest-directory", directory?: boolean, extensions?: string[], format?: "jsonc" | "yaml" | "toml", serversPath?: string[], serversKey?: string, hooksKey?: string, bareServers?: boolean, bareHooks?: boolean, disabledKey?:string }[]} locations
 * @param {string} cwd
 * @param {string} homeDir
 * @param {import("./data/clis.js").CliEntry["mcpTable"]} [layout]
 */
function declarations(locations, cwd, homeDir, layout) {
	return locations
		.flatMap((location) =>
			configFilePaths(location, cwd, homeDir).map((path) => {
				if (!existsSync(path)) return null;
				if (location.extensions) return { path, scope: location.scope };
				try {
					const key = location.serversKey ?? location.hooksKey ?? "";
					const content = readFileSync(path, "utf8");
					const parsed =
						location.format === "toml"
							? parseTomlServers(content, key)
							: location.format === "yaml"
								? parseYamlSection(content, key)
								: parseJson(content, location.format);
					if (
						location.hooksKey &&
						location.disabledKey &&
						parsed?.[location.disabledKey] === true
					)
						return null;
					const nested = location.serversPath
						? valueAt(
								parsed,
								location.serversPath.map((k) => (k === "{cwd}" ? cwd : k)),
							)
						: parsed?.[key];
					const value =
						nested === undefined && (location.bareServers || location.bareHooks)
							? parsed
							: nested;
					return value &&
						typeof value === "object" &&
						(layout && location.serversKey
							? serverEntries(value, layout).length
							: Object.keys(value).length) > 0
						? { path, scope: location.scope }
						: null;
				} catch {
					return null;
				}
			}),
		)
		.filter((path) => path !== null);
}
