import { existsSync, readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { jsonEvidence } from "../evidence.js";
import { parseJson } from "../json.js";
import { configFilePaths, expandHome, onPath } from "../paths.js";

/**
 * @typedef {object} AgentRegistryFinding
 * @property {"agents"} check
 * @property {"parse-error" | "invalid-entry" | "duplicate-agent" | "missing-binary" | "relative-launch"} kind
 * @property {string} cli
 * @property {string} path
 * @property {string} [agent]
 * @property {import("../evidence.js").Evidence[]} evidence
 * @property {string} message
 * @property {string} suggestedFix
 */

/**
 * @typedef {object} DistributionContext
 * @property {string} cli
 * @property {string} path
 * @property {string} agent
 * @property {any} distribution
 * @property {string[]} segments
 * @property {string | null} target
 * @property {string} homeDir
 * @property {string} pathEnv
 * @property {AgentRegistryFinding[]} findings
 */

/**
 * @param {object} opts
 * @param {string} opts.cwd
 * @param {string} opts.homeDir
 * @param {import("../data/clis.js").CliEntry[]} opts.clis
 * @param {string} [opts.pathEnv]
 * @param {NodeJS.Platform} [opts.platform]
 * @param {NodeJS.Architecture} [opts.arch]
 * @returns {AgentRegistryFinding[]}
 */
export function inspectAgentRegistries({
	cwd,
	homeDir,
	clis,
	pathEnv = process.env.PATH ?? "",
	platform = process.platform,
	arch = process.arch,
}) {
	/** @type {AgentRegistryFinding[]} */
	const findings = [];
	const target = targetName(platform, arch);
	for (const cli of clis) {
		for (const location of cli.agentRegistry?.locations ?? []) {
			if (location.platforms && !location.platforms.includes(platform))
				continue;
			for (const path of configFilePaths(location, cwd, homeDir)) {
				if (!existsSync(path)) continue;
				let parsed;
				try {
					parsed = parseJson(readFileSync(path, "utf8"));
				} catch {
					findings.push({
						check: "agents",
						kind: "parse-error",
						cli: cli.id,
						path,
						evidence: [jsonEvidence(path)],
						message: `${path} is not valid JSON, so its ACP agents cannot load.`,
						suggestedFix: `Fix the JSON syntax in ${path}.`,
					});
					continue;
				}
				if (
					!parsed ||
					typeof parsed !== "object" ||
					!semver(parsed.version) ||
					!Array.isArray(parsed.agents)
				) {
					findings.push(
						invalid(cli.id, path, null, [], "needs a version and agents list"),
					);
					continue;
				}
				const ids = new Set();
				for (let index = 0; index < parsed.agents.length; index += 1) {
					const agent = parsed.agents[index];
					const segments = ["agents", String(index)];
					if (!agent || typeof agent !== "object" || Array.isArray(agent)) {
						findings.push(
							invalid(cli.id, path, null, segments, "must be an object"),
						);
						continue;
					}
					const id = /^[a-z][a-z0-9-]*$/.test(agent.id) ? agent.id : null;
					if (
						!id ||
						!text(agent.name) ||
						!semver(agent.version) ||
						!text(agent.description)
					) {
						findings.push(
							invalid(
								cli.id,
								path,
								null,
								segments,
								"is missing required metadata",
							),
						);
						continue;
					}
					if (ids.has(id)) {
						findings.push({
							check: "agents",
							kind: "duplicate-agent",
							cli: cli.id,
							path,
							agent: id,
							evidence: [jsonEvidence(path, ...segments, "id")],
							message: `${path}: ACP agent "${id}" is declared more than once.`,
							suggestedFix: `Keep one "${id}" entry in ${path}.`,
						});
						continue;
					}
					ids.add(id);
					checkDistribution({
						cli: cli.id,
						path,
						agent: id,
						distribution: agent.distribution,
						segments: [...segments, "distribution"],
						target,
						homeDir,
						pathEnv,
						findings,
					});
				}
			}
		}
	}
	return findings;
}

/** @param {DistributionContext} context */
function checkDistribution(context) {
	const { cli, path, agent, distribution, segments, target, homeDir, pathEnv } =
		context;
	const { findings } = context;
	if (
		!distribution ||
		typeof distribution !== "object" ||
		Array.isArray(distribution)
	) {
		findings.push(
			invalid(cli, path, agent, segments, "needs a distribution object"),
		);
		return;
	}
	const runner = distribution.npx ? "npx" : distribution.uvx ? "uvx" : null;
	if (runner) {
		const definition = distribution[runner];
		if (
			!text(definition.package) ||
			!validArgs(definition.args) ||
			!validEnv(definition.env)
		) {
			findings.push(
				invalid(
					cli,
					path,
					agent,
					[...segments, runner],
					`has an invalid ${runner} launch`,
				),
			);
		} else if (!onPath(runner, pathEnv)) {
			findings.push(missing(cli, path, agent, [...segments, runner]));
		}
		return;
	}
	const definition = target ? distribution.binary?.[target] : null;
	if (!target || !definition || typeof definition !== "object") {
		findings.push(
			invalid(
				cli,
				path,
				agent,
				[...segments, "binary"],
				"has no binary for this system",
			),
		);
		return;
	}
	if (
		typeof definition.archive !== "string" ||
		!text(definition.cmd) ||
		!validArgs(definition.args) ||
		!validEnv(definition.env)
	) {
		findings.push(
			invalid(
				cli,
				path,
				agent,
				[...segments, "binary", target],
				"has an invalid binary launch",
			),
		);
		return;
	}
	const command = expandHome(definition.cmd, homeDir);
	const evidence = [...segments, "binary", target, "cmd"];
	if (
		isAbsolute(command)
			? !existsSync(command)
			: !/[\\/]/.test(command) && !onPath(command, pathEnv)
	) {
		findings.push(missing(cli, path, agent, evidence));
	} else if (!isAbsolute(command) && /[\\/]/.test(command)) {
		findings.push({
			check: "agents",
			kind: "relative-launch",
			cli,
			path,
			agent,
			evidence: [jsonEvidence(path, ...evidence)],
			message: `${path}: ACP agent "${agent}" uses a relative launcher whose Devin Desktop base directory is unverified.`,
			suggestedFix: `Verify "${agent}" launches in Devin Desktop, or use a PATH command or absolute path.`,
		});
	}
}

/** @param {string} cli @param {string} path @param {string | null} agent @param {string[]} segments @param {string} reason */
function invalid(cli, path, agent, segments, reason) {
	const label = agent
		? `ACP agent "${agent}"`
		: segments.length
			? `ACP registry entry ${Number(segments[1]) + 1}`
			: "ACP registry";
	return {
		check: /** @type {const} */ ("agents"),
		kind: /** @type {const} */ ("invalid-entry"),
		cli,
		path,
		...(agent ? { agent } : {}),
		evidence: [jsonEvidence(path, ...segments)],
		message: `${path}: ${label} ${reason}.`,
		suggestedFix: `Fix or remove ${agent ? `the "${agent}" entry` : "that entry"} in ${path}.`,
	};
}

/** @param {string} cli @param {string} path @param {string} agent @param {string[]} segments */
function missing(cli, path, agent, segments) {
	return {
		check: /** @type {const} */ ("agents"),
		kind: /** @type {const} */ ("missing-binary"),
		cli,
		path,
		agent,
		evidence: [jsonEvidence(path, ...segments)],
		message: `${path}: ACP agent "${agent}" has no discoverable local launcher.`,
		suggestedFix: `Install the local launcher for "${agent}" or fix its registry command.`,
	};
}

/** @param {NodeJS.Platform} platform @param {NodeJS.Architecture} arch */
function targetName(platform, arch) {
	const os =
		platform === "darwin"
			? "darwin"
			: platform === "linux"
				? "linux"
				: platform === "win32"
					? "windows"
					: null;
	const cpu = arch === "arm64" ? "aarch64" : arch === "x64" ? "x86_64" : null;
	return os && cpu ? `${os}-${cpu}` : null;
}

/** @param {unknown} value */
function text(value) {
	return typeof value === "string" && value.length > 0;
}

/** @param {unknown} args */
function validArgs(args) {
	return (
		args === undefined ||
		(Array.isArray(args) && args.every((arg) => typeof arg === "string"))
	);
}

/** @param {unknown} env */
function validEnv(env) {
	return (
		env === undefined ||
		(env !== null &&
			typeof env === "object" &&
			!Array.isArray(env) &&
			Object.values(/** @type {Record<string, unknown>} */ (env)).every(
				(value) => typeof value === "string",
			))
	);
}

/** @param {unknown} value */
function semver(value) {
	return typeof value === "string" && /^\d+\.\d+\.\d+/.test(value);
}
