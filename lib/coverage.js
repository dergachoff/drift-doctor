import { spawnSync } from "node:child_process";
import { lstatSync } from "node:fs";
import { resolveCliVersion } from "./data/clis.js";
import { expandHome, findGitRoot, findOnPath } from "./paths.js";

/** @typedef {"rules" | "rules-user-config" | "rules-core" | "rules-root-files" | "mcp" | "mcp-native" | "mcp-root-files" | "hooks" | "hooks-json" | "skills" | "skills-local" | "skills-native" | "memory-git" | "agents-acp-registry"} Surface */

/**
 * @typedef {object} CliCoverage
 * @property {string} id
 * @property {string} name
 * @property {boolean} detected
 * @property {string | null} command
 * @property {string | null} path
 * @property {string | null} version
 * @property {string} verifiedVersion
 * @property {boolean} supported
 * @property {Surface[]} supportedSurfaces
 * @property {Surface[]} checkedSurfaces
 * @property {string[]} unsupportedSurfaces
 * @property {string[]} migrationSurfaces
 * @property {string[]} unknownSurfaces
 * @property {"not-detected" | "state-only" | "unsupported" | "unknown-version" | "unverified-version" | "checked"} status
 * @property {boolean} assumed - checked against a newer release than verified
 */

/**
 * @typedef {object} Coverage
 * @property {number} detected
 * @property {number} checked
 * @property {string[]} checks - checks executed for at least one CLI
 * @property {CliCoverage[]} clis
 */

/**
 * Detects known agent CLIs and checks the surfaces verified in the data table.
 * Releases newer than the verified version are checked with the newest
 * verified contract and flagged `assumed`; older unverified releases are not.
 *
 * @param {object} opts
 * @param {import("./data/clis.js").CliEntry[]} opts.clis
 * @param {string} opts.pathEnv
 * @param {string} [opts.homeDir]
 * @param {string} [opts.cwd]
 * @param {NodeJS.Platform} [opts.platform]
 * @param {(path: string, args: string[], timeoutMs?: number) => string | null} [opts.runVersion]
 * @returns {Coverage}
 */
export function resolveCoverage({
	clis,
	pathEnv,
	homeDir,
	cwd,
	platform = process.platform,
	runVersion = readVersion,
}) {
	const rows = clis.map((cli) => {
		const executable = cli.detect.commands
			.map((command) => ({ command, path: findOnPath(command, pathEnv) }))
			.find(({ path }) => path !== null);
		const found = executable?.path
			? {
					...executable,
					version: parseVersion(
						runVersion(
							executable.path,
							cli.detect.versionArgs,
							cli.detect.versionTimeoutMs,
						),
					),
				}
			: detectMetadata(cli, pathEnv, homeDir, platform, runVersion);
		if (!found) {
			const statePath = homeDir
				? cli.detect.statePaths
						?.map((path) => expandHome(path, homeDir))
						.find(stateExists)
				: undefined;
			return row(cli, surfaces(cli), {
				path: statePath,
				status: statePath ? "state-only" : "not-detected",
				cwd,
			});
		}

		const { version } = found;
		const resolved = version ? resolveCliVersion(cli, version) : null;
		const supportedSurfaces = surfaces(resolved ?? cli);
		if (supportedSurfaces.length === 0) {
			return row(resolved ?? cli, supportedSurfaces, {
				...found,
				version,
				status: "unsupported",
				cwd,
			});
		}
		if (version === null) {
			return row(cli, supportedSurfaces, {
				...found,
				status: "unknown-version",
				cwd,
			});
		}
		if (!resolved) {
			return row(cli, supportedSurfaces, {
				...found,
				version,
				status: "unverified-version",
				cwd,
			});
		}
		return row(resolved, supportedSurfaces, {
			...found,
			version,
			status: "checked",
			assumed: resolved.detect.verifiedVersion !== version,
			cwd,
		});
	});

	return {
		detected: rows.filter((cli) => cli.detected).length,
		checked: rows.filter((cli) => cli.status === "checked").length,
		checks: checkedChecks(rows),
		clis: rows,
	};
}

/**
 * @param {import("./data/clis.js").CliEntry} cli
 * @param {string} pathEnv
 * @param {string | undefined} homeDir
 * @param {NodeJS.Platform} platform
 * @param {(path: string, args: string[], timeoutMs?: number) => string | null} runVersion
 */
function detectMetadata(cli, pathEnv, homeDir, platform, runVersion) {
	for (const probe of cli.detect.metadata ?? []) {
		if (!probe.platforms.includes(platform)) continue;
		const statePath = probe.statePaths
			?.map((path) => (homeDir ? expandHome(path, homeDir) : path))
			.find(stateExists);
		if (probe.statePaths && !statePath) continue;
		const command = probe.commands
			.map((name) => findOnPath(name, pathEnv))
			.find((path) => path !== null);
		if (!command) {
			if (statePath) return { command: null, path: statePath, version: null };
			continue;
		}
		const args = probe.versionArgs.map((arg) =>
			arg.replaceAll("{path}", statePath ?? ""),
		);
		const version = parseVersion(
			runVersion(command, args, cli.detect.versionTimeoutMs),
		);
		if (statePath || version)
			return { command: null, path: statePath ?? null, version };
	}
	return null;
}

/** @param {string} path */
function stateExists(path) {
	try {
		return Boolean(lstatSync(path, { throwIfNoEntry: false }));
	} catch {
		return false;
	}
}

/** @param {CliCoverage[]} rows */
function checkedChecks(rows) {
	const surfaces = new Set(rows.flatMap((cli) => cli.checkedSurfaces));
	const checks = [];
	if ([...surfaces].some((surface) => surface.startsWith("rules"))) {
		checks.push("load-paths", "shadowing", "symlinks");
	}
	if ([...surfaces].some((surface) => surface.startsWith("mcp"))) {
		checks.push("mcp");
	}
	if (surfaces.has("hooks") || surfaces.has("hooks-json")) checks.push("hooks");
	if ([...surfaces].some((surface) => surface.startsWith("skills"))) {
		checks.push("skills");
	}
	if ([...surfaces].some((surface) => surface.startsWith("memory"))) {
		checks.push("memory");
	}
	if ([...surfaces].some((surface) => surface.startsWith("agents"))) {
		checks.push("agents");
	}
	if (
		rows.some(
			(cli) =>
				cli.status === "checked" &&
				(cli.unsupportedSurfaces.length > 0 ||
					cli.migrationSurfaces.length > 0),
		)
	) {
		checks.push("compatibility");
	}
	return checks;
}

/**
 * @param {import("./data/clis.js").CliEntry} cli
 * @returns {Surface[]}
 */
function surfaces(cli) {
	/** @type {Surface[]} */
	const result = [];
	if (cli.rules.length > 0) result.push(cli.ruleSurface ?? "rules");
	if ((cli.mcp?.length ?? 0) > 0) result.push(cli.mcpSurface ?? "mcp");
	if (cli.hooks) result.push(cli.hooks.surface ?? "hooks");
	if (cli.skills) result.push(cli.skills.surface ?? "skills");
	if (cli.memory) result.push(cli.memory.surface);
	if (cli.agentRegistry) result.push(cli.agentRegistry.surface);
	return result;
}

/**
 * @param {import("./data/clis.js").CliEntry} cli
 * @param {Surface[]} supportedSurfaces
 * @param {Partial<CliCoverage> & Pick<CliCoverage, "status"> & { cwd?: string }} state
 * @returns {CliCoverage}
 */
function row(cli, supportedSurfaces, state) {
	const detected = state.status !== "not-detected";
	return {
		id: cli.id,
		name: cli.name,
		detected,
		command: state.command ?? null,
		path: state.path ?? null,
		version: state.version ?? null,
		verifiedVersion: cli.detect.verifiedVersion,
		supported: supportedSurfaces.length > 0,
		supportedSurfaces,
		checkedSurfaces: state.status === "checked" ? supportedSurfaces : [],
		unsupportedSurfaces:
			state.status === "checked"
				? (cli.unsupportedConfigs?.map((config) => config.surface) ?? [])
				: [],
		migrationSurfaces:
			state.status === "checked"
				? (cli.migrationConfigs?.map((config) => config.surface) ?? [])
				: [],
		unknownSurfaces:
			state.status === "checked"
				? (cli.unknownConfigs
						?.filter((config) => unknownApplies(config.condition, state.cwd))
						.map((config) => config.surface) ?? [])
				: [],
		status: state.status,
		assumed: state.assumed ?? false,
	};
}

/** @param {import("./data/clis.js").UnknownConfig["condition"]} condition @param {string | undefined} cwd */
function unknownApplies(condition, cwd) {
	if (condition === undefined) return true;
	if (cwd === undefined) return false;
	return condition === "non-ascii-cwd"
		? Buffer.byteLength(cwd) !== cwd.length
		: findGitRoot(cwd) === null;
}

/** @param {string | null} output */
function parseVersion(output) {
	return (
		output?.match(/\bv?(\d+(?:\.\d+)+(?:-[0-9A-Za-z.-]+)?\b)/)?.[1] ?? null
	);
}

/**
 * @param {string} path
 * @param {string[]} args
 * @param {number} [timeoutMs]
 */
export function readVersion(path, args, timeoutMs = 2_000) {
	const result = spawnSync(path, args, {
		encoding: "utf8",
		shell: process.platform === "win32" && /\.(?:cmd|bat)$/i.test(path),
		timeout: timeoutMs,
	});
	if (result.status !== 0 || result.error) return null;
	return `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
}
