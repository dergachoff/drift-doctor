import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { expandHome } from "./paths.js";

/**
 * @typedef {object} ConfigFinding
 * @property {"config"} check
 * @property {"invalid-config-value" | "unreadable-config"} kind
 * @property {string} cli
 * @property {string} path
 * @property {import("./evidence.js").Evidence[]} evidence
 * @property {string} message
 * @property {string} suggestedFix
 */

/**
 * @param {object} opts
 * @param {import("./data/clis.js").CliEntry[]} opts.clis
 * @param {string} opts.cwd
 * @param {string} opts.homeDir
 * @param {Record<string, string | undefined>} opts.env
 * @param {NodeJS.Platform} [opts.platform]
 * @returns {{ clis: import("./data/clis.js").CliEntry[], findings: ConfigFinding[] }}
 */
export function resolveAgentConfig({
	clis,
	cwd,
	homeDir,
	env,
	platform = process.platform,
}) {
	/** @type {ConfigFinding[]} */
	const findings = [];
	const supported = (
		/** @type {{ platforms?: NodeJS.Platform[] }} */ location,
	) => !location.platforms || location.platforms.includes(platform);
	const resolvedClis = clis.map((cli) => {
		const baseConfig = cli.configHome;
		const config = baseConfig?.byPlatform?.[platform] ?? baseConfig;
		const configuredHome = config ? env[config.env] : undefined;
		const expandedConfiguredHome = configuredHome
			? expandHome(configuredHome, homeDir)
			: null;
		const configHome = config
			? expandedConfiguredHome
				? join(
						isAbsolute(expandedConfiguredHome)
							? expandedConfiguredHome
							: resolve(cwd, expandedConfiguredHome),
						config.envSuffix ?? "",
					)
				: expandHome(config.default, homeDir)
			: null;
		/** @param {string | undefined} path */
		const relocate = (path) =>
			baseConfig && configHome
				? replaceConfigHome(path, configHome, baseConfig.default, homeDir)
				: path;
		const configPath = configHome ? join(configHome, "config.toml") : null;
		const fallbackKey = cli.rules.find(
			(rule) => rule.fallbackConfigKey,
		)?.fallbackConfigKey;
		/** @type {string[]} */
		let fallbacks = [];
		const budget = cli.rules.find((rule) => rule.projectBudget)?.projectBudget;
		let bytes = budget?.bytes;
		if (budget && configPath) {
			for (const path of [configPath, join(cwd, budget.projectPath)]) {
				if (!existsSync(path)) continue;
				try {
					const lines = readFileSync(path, "utf8").split(/\r?\n/);
					for (const line of lines) {
						if (line.trimStart().startsWith("[")) break;
						const pair = line.split("=");
						if (pair[0].trim() !== budget.key) continue;
						const raw = pair[1]?.split("#")[0].trim();
						if (raw && /^\d+(?:_\d+)*$/.test(raw))
							bytes = Number(raw.replaceAll("_", ""));
					}
				} catch {
					/* Unreadable overrides cannot establish a larger budget. */
				}
			}
		}
		if (fallbackKey && configPath && existsSync(configPath)) {
			try {
				const parsed = tomlStringArray(
					readFileSync(configPath, "utf8"),
					fallbackKey,
				);
				fallbacks = parsed ?? [];
			} catch (error) {
				findings.push({
					check: "config",
					kind:
						error instanceof SyntaxError
							? "invalid-config-value"
							: "unreadable-config",
					cli: cli.id,
					path: configPath,
					evidence: [{ path: configPath }],
					message:
						error instanceof SyntaxError
							? `${configPath}: invalid ${fallbackKey} array`
							: `Cannot read ${configPath}`,
					suggestedFix: `Fix ${fallbackKey} or the file permissions in ${configPath}.`,
				});
			}
		}

		return {
			...cli,
			rules: cli.rules.filter(supported).map((rule) => ({
				...rule,
				...(rule.projectBudget && bytes !== undefined
					? { projectBudget: { ...rule.projectBudget, bytes } }
					: {}),
				filenames: rule.fallbackConfigKey
					? [...new Set([...rule.filenames, ...fallbacks])]
					: rule.filenames,
				baseDir: relocate(rule.baseDir),
				...(rule.onlyWhen
					? {
							onlyWhen: {
								absent: rule.onlyWhen.absent?.map(
									(path) => relocate(path) ?? path,
								),
							},
						}
					: {}),
			})),
			mcp: cli.mcp?.filter(supported).map((location) => ({
				...location,
				path: relocate(location.path) ?? location.path,
			})),
			hooks: cli.hooks
				? {
						...cli.hooks,
						locations: cli.hooks.locations
							.filter(supported)
							.map((location) => ({
								...location,
								path: relocate(location.path) ?? location.path,
							})),
					}
				: undefined,
			skills: cli.skills
				? {
						...cli.skills,
						locations: cli.skills.locations
							.filter(supported)
							.map((location) => ({
								...location,
								path: relocate(location.path) ?? location.path,
							})),
					}
				: undefined,
			unsupportedConfigs: cli.unsupportedConfigs?.map((config) => ({
				...config,
				locations: config.locations.filter(supported).map((location) => ({
					...location,
					path: relocate(location.path) ?? location.path,
				})),
			})),
			migrationConfigs: cli.migrationConfigs?.map((config) => ({
				...config,
				legacyLocations: config.legacyLocations
					.filter(supported)
					.map((location) => ({
						...location,
						path: relocate(location.path) ?? location.path,
					})),
				currentLocations: config.currentLocations
					.filter(supported)
					.map((location) => ({
						...location,
						path: relocate(location.path) ?? location.path,
					})),
			})),
			unknownConfigs: cli.unknownConfigs?.map((config) => ({
				...config,
				locations: config.locations.filter(supported).map((location) => ({
					...location,
					path: relocate(location.path) ?? location.path,
				})),
			})),
		};
	});
	return { clis: resolvedClis, findings };
}

/**
 * @param {string | undefined} path
 * @param {string} configHome
 * @param {string} defaultHome
 * @param {string} homeDir
 */
function replaceConfigHome(path, configHome, defaultHome, homeDir) {
	if (!path) return path;
	if (!path.startsWith("~/") && !isAbsolute(path)) return path;
	const defaultPath = expandHome(defaultHome, homeDir);
	const expanded = expandHome(path, homeDir);
	const suffix = relative(defaultPath, expanded);
	return suffix === "" || (!suffix.startsWith("..") && !isAbsolute(suffix))
		? join(configHome, suffix)
		: path;
}

/**
 * Reads one top-level TOML array containing only strings.
 *
 * @param {string} content
 * @param {string} key
 * @returns {string[] | null}
 */
export function tomlStringArray(content, key) {
	const lines = content.split(/\r?\n/);
	let value = null;
	for (let index = 0; index < lines.length; index += 1) {
		const line = lines[index];
		if (/^\s*\[/.test(line)) break;
		const match = line.match(new RegExp(`^\\s*${key}\\s*=\\s*(.*)$`));
		if (!match) continue;
		value = [match[1], ...lines.slice(index + 1)].join("\n");
		break;
	}
	if (value === null) return null;

	let index = 0;
	const result = [];
	const skip = () => {
		for (;;) {
			while (/\s/.test(value[index] ?? "")) index += 1;
			if (value[index] !== "#") return;
			while (index < value.length && value[index] !== "\n") index += 1;
		}
	};
	skip();
	if (value[index] !== "[") throw new SyntaxError(`${key} must be an array`);
	index += 1;
	for (;;) {
		skip();
		if (value[index] === "]") return result;
		const quote = value[index];
		if (quote !== '"' && quote !== "'") {
			throw new SyntaxError(`${key} must contain only strings`);
		}
		const start = index;
		index += 1;
		while (index < value.length) {
			if (value[index] === quote && (quote === "'" || !isEscaped(value, index)))
				break;
			index += 1;
		}
		if (value[index] !== quote)
			throw new SyntaxError(`${key} has an unclosed string`);
		const token = value.slice(start, index + 1);
		result.push(quote === '"' ? JSON.parse(token) : token.slice(1, -1));
		index += 1;
		skip();
		if (value[index] === "]") return result;
		if (value[index] !== ",")
			throw new SyntaxError(`${key} needs commas between strings`);
		index += 1;
	}
}

/** @param {string} value @param {number} index */
function isEscaped(value, index) {
	let slashes = 0;
	while (value[index - slashes - 1] === "\\") slashes += 1;
	return slashes % 2 === 1;
}
