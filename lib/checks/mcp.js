import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve as resolvePath } from "node:path";
import { jsonEvidence } from "../evidence.js";
import { parseJson, valueAt } from "../json.js";
import { configFilePaths, expandHome, isPathLike, onPath } from "../paths.js";
import { parseTomlServers } from "../toml.js";
import { parseYamlSection } from "../yaml.js";

/**
 * @typedef {object} McpFinding
 * @property {"mcp"} check
 * @property {"unverified-config" | "parse-error" | "invalid-entry" | "missing-binary" | "dead-path" | "drifted"} kind
 * @property {string} [path] - config file behind the finding (not set for "drifted")
 * @property {string} [server] - server name when relevant
 * @property {{ cli: string, path: string, command: string }[]} [definitions] - "drifted" only
 * @property {import("../evidence.js").Evidence[]} evidence
 * @property {string} message
 * @property {string} suggestedFix
 */

/**
 * @typedef {object} ServerDef
 * @property {string} name
 * @property {string} cli
 * @property {"project"|"user"} scope
 * @property {string} configPath
 * @property {"stdio" | "remote"} transport
 * @property {string[]} parts - command plus arguments
 * @property {string[]} envKeys - sorted environment variable names (values are never read)
 * @property {string | undefined} cwd
 * @property {string} fingerprint - digest of non-output launch identity
 * @property {boolean} opaque - true when hidden values prevent proving equality
 * @property {import("../evidence.js").Evidence} evidence
 */

const REMOTE_TYPES = new Set([
	"http",
	"sse",
	"ws",
	"streamable-http",
	"streamableHttp",
	"streamable_http",
	"remote",
]);

/**
 * Checks MCP server definitions across CLI configs: unreadable files, entries
 * the CLI would skip, missing command binaries, dead paths, and the same
 * server name defined with drifted commands/env in multiple configs.
 *
 * @param {object} opts
 * @param {string} opts.cwd
 * @param {string} opts.homeDir
 * @param {import("../data/clis.js").CliEntry[]} opts.clis
 * @param {string} [opts.pathEnv] - PATH value to resolve binaries against
 * @returns {{ findings: McpFinding[], servers: ServerDef[], disabled:{cli:string,scope:"project"|"user",name:string,configPath:string}[], incompleteClis: string[] }}
 */
export function inspectMcp({
	cwd,
	homeDir,
	clis,
	pathEnv = process.env.PATH ?? "",
}) {
	/** @type {McpFinding[]} */
	const findings = [];
	/** @type {ServerDef[]} */
	const servers = [];
	const incompleteClis = new Set();
	/** @type {{cli:string,scope:"project"|"user",name:string,configPath:string}[]} */
	const disabled = [];

	for (const cli of clis) {
		const configuredScopes = new Set();
		for (const loc of cli.mcp ?? []) {
			if (loc.fallback && configuredScopes.has(loc.scope)) continue;
			for (const configPath of configFilePaths(loc, cwd, homeDir)) {
				if (!existsSync(configPath)) continue;
				/** @type {any} */
				let parsed;
				try {
					const content = readFileSync(configPath, "utf8");
					if (loc.skipEmpty && content.trim().length === 0) continue;
					parsed =
						loc.format === "toml"
							? parseTomlServers(content, loc.serversKey ?? "")
							: loc.format === "yaml"
								? parseYamlSection(content, loc.serversKey ?? "")
								: parseJson(content, loc.format);
				} catch {
					incompleteClis.add(cli.id);
					const format =
						loc.format === "jsonc"
							? "JSONC"
							: loc.format === "yaml"
								? "YAML"
								: "JSON";
					findings.push({
						check: "mcp",
						kind: loc.format === "toml" ? "unverified-config" : "parse-error",
						path: configPath,
						evidence: [jsonEvidence(configPath)],
						message:
							loc.format === "toml"
								? `Cannot verify MCP tables in ${configPath}. The TOML is unreadable or uses unsupported syntax.`
								: `${configPath} is not valid ${format}. The CLI cannot read any server from this file.`,
						suggestedFix:
							loc.format === "toml"
								? "Verify server tables with the CLI."
								: `Fix the ${format} syntax.`,
					});
					continue;
				}
				const serversPath = loc.serversPath?.map((key) =>
					key === "{cwd}" ? cwd : key,
				) ?? [loc.serversKey ?? ""];
				const nested = valueAt(parsed, serversPath);
				const bare = nested === undefined && loc.bareServers;
				const table = bare ? parsed : nested;
				if (table === undefined) continue;
				const wrongShape = loc.serversList
					? !Array.isArray(table)
					: table === null || typeof table !== "object" || Array.isArray(table);
				if (wrongShape) {
					incompleteClis.add(cli.id);
					const expected = loc.serversList
						? "a list of server definitions"
						: "an object mapping server names to definitions";
					findings.push({
						check: "mcp",
						kind: "invalid-entry",
						path: configPath,
						evidence: [
							bare
								? jsonEvidence(configPath)
								: jsonEvidence(configPath, ...serversPath),
						],
						message: `${configPath}: ${bare ? "the document" : `"${serversPath.join(".")}"`} is not ${expected}, no servers load from it`,
						suggestedFix: `Make ${bare ? "the document" : `"${serversPath.join(".")}"`} ${expected}.`,
					});
					continue;
				}
				const entries = serverEntries(table, cli.mcpTable);
				if (entries.length) configuredScopes.add(loc.scope);
				for (const { key: entryKey, value: def, group } of entries) {
					const sourcePath = group ? [...serversPath, group] : serversPath;
					if (
						loc.referenceKey &&
						def &&
						typeof def === "object" &&
						typeof def[loc.referenceKey] === "string"
					)
						continue;
					const name = loc.serversList ? def?.name : entryKey;
					if (typeof name !== "string" || !name) {
						incompleteClis.add(cli.id);
						findings.push({
							check: "mcp",
							kind: "invalid-entry",
							path: configPath,
							server: `#${Number(entryKey) + 1}`,
							evidence: [jsonEvidence(configPath, ...sourcePath, entryKey)],
							message: `${configPath}: server entry ${Number(entryKey) + 1} has no usable name`,
							suggestedFix: `Add a non-empty "name" to server entry ${Number(entryKey) + 1} in ${configPath}.`,
						});
						continue;
					}
					if (cli.mcpCollision === "last-wins") {
						for (let index = servers.length - 1; index >= 0; index--) {
							if (servers[index].cli === cli.id && servers[index].name === name)
								servers.splice(index, 1);
						}
					}
					if (
						def &&
						(def.enabled === false ||
							(loc.disabledKey &&
								def[loc.disabledKey] === true &&
								!(cli.mcpTable && def.enabled === true)) ||
							(loc.enabledKey && def[loc.enabledKey] === false) ||
							(loc.coerceBooleanStrings &&
								typeof def.enabled === "string" &&
								["false", "0"].includes(def.enabled.toLowerCase())))
					) {
						disabled.push({ cli: cli.id, scope: loc.scope, name, configPath });
						continue;
					}
					collectServer(
						cli,
						loc,
						configPath,
						bare ? null : sourcePath,
						name,
						def,
						servers,
						findings,
						incompleteClis,
						cwd,
						homeDir,
						entryKey,
					);
				}
			}
		}
	}

	const inventory = uniqueServers(servers, true);
	const definitions = uniqueServers(servers, false);
	for (const server of definitions) {
		if (server.transport === "stdio")
			checkLaunch(server, cwd, homeDir, pathEnv, findings);
	}
	checkDrift(definitions, findings);
	return {
		servers: inventory,
		disabled,
		incompleteClis: [...incompleteClis],
		findings: [
			...new Map(
				findings.map((finding) => [
					finding.kind === "parse-error"
						? `${finding.kind}\0${finding.path}`
						: JSON.stringify(finding),
					finding,
				]),
			).values(),
		],
	};
}

/**
 * @param {Record<string,any>} table
 * @param {import("../data/clis.js").CliEntry["mcpTable"]} layout
 */
export function serverEntries(table, layout) {
	const flat = new Map(Object.entries(table));
	/** @type {Map<string, unknown>} */
	const grouped = new Map();
	if (layout) {
		for (const [key, value] of flat) {
			if (!value || typeof value !== "object" || Array.isArray(value)) continue;
			if (
				layout.discriminators.some(
					(k) =>
						Object.hasOwn(value, k) &&
						(value[k] === null ||
							typeof value[k] !== "object" ||
							Array.isArray(value[k])),
				)
			)
				continue;
			if (key === layout.group) {
				flat.delete(key);
				for (const [name, def] of Object.entries(value)) grouped.set(name, def);
			} else if (
				Object.hasOwn(layout.settings, key) &&
				Object.keys(value).every(
					(k) =>
						layout.settings[key].includes(k) &&
						Number.isInteger(value[k]) &&
						value[k] > 0,
				)
			)
				flat.delete(key);
		}
	}
	return [
		...Array.from(flat, ([key, value]) => ({ key, value, group: undefined })),
		...Array.from(grouped)
			.filter(([key]) => !flat.has(key))
			.map(([key, value]) => ({ key, value, group: layout?.group })),
	];
}

/** @param {Parameters<typeof inspectMcp>[0]} opts */
export function checkMcp(opts) {
	return inspectMcp(opts).findings;
}

/**
 * @param {import("../data/clis.js").CliEntry} cli
 * @param {import("../data/clis.js").McpConfigLocation} loc
 * @param {string} configPath
 * @param {string[] | null} serversPath
 * @param {string} name
 * @param {any} def
 * @param {ServerDef[]} servers
 * @param {McpFinding[]} findings
 * @param {Set<string>} incompleteClis
 * @param {string} runCwd
 * @param {string} homeDir
 * @param {string} [entryKey]
 */
function collectServer(
	cli,
	loc,
	configPath,
	serversPath,
	name,
	def,
	servers,
	findings,
	incompleteClis,
	runCwd,
	homeDir,
	entryKey = name,
) {
	const { scope } = loc;
	const evidence = serversPath
		? jsonEvidence(configPath, ...serversPath, entryKey)
		: jsonEvidence(configPath, name);
	/** @param {string} reason */
	const invalid = (reason) => {
		incompleteClis.add(cli.id);
		findings.push({
			check: "mcp",
			kind: "invalid-entry",
			path: configPath,
			server: name,
			evidence: [evidence],
			message: `${configPath}: server "${name}" ${reason}`,
			suggestedFix: `Fix or remove the "${name}" entry in ${configPath}.`,
		});
	};

	if (def === null || typeof def !== "object") {
		invalid("is not an object");
		return;
	}
	if (loc.ignoredTypes?.includes(def[typeKeyFor(def, loc)])) return;
	const nested = loc.definitionKey ? def[loc.definitionKey] : undefined;
	if (
		nested !== undefined &&
		(nested === null || typeof nested !== "object" || Array.isArray(nested))
	) {
		invalid(`has no usable "${loc.definitionKey}" definition`);
		return;
	}
	const launch = nested ?? def;
	const typeKey = typeKeyFor(launch, loc);
	const type = launch[typeKey];
	if (
		loc.types &&
		((type === undefined && !loc.typeOptional) ||
			(typeof type === "string" && !loc.types.includes(type)) ||
			(type !== undefined && typeof type !== "string"))
	) {
		invalid(`has a missing or unsupported "${typeKey}"`);
		return;
	}
	if (
		loc.definitionTypes &&
		((nested !== undefined && typeof type !== "string") ||
			(typeof type === "string" && !loc.definitionTypes.includes(type)))
	) {
		invalid(`has an unsupported "${loc.definitionKey}" type`);
		return;
	}
	const remoteKey = (loc.remoteKeys ?? ["url"]).find(
		(key) => launch[key] !== undefined,
	);
	if (remoteKey) {
		if (type === undefined && loc.urlRequiresType) {
			invalid(
				`has a "${remoteKey}" but no "${typeKey}"; the CLI reads it as a stdio server and skips it`,
			);
			return;
		}
		if (typeof type === "string" && !REMOTE_TYPES.has(type)) {
			invalid(`has a "${remoteKey}" with non-remote ${typeKey} "${type}"`);
			return;
		}
		if (typeof launch[remoteKey] !== "string" || !launch[remoteKey]) {
			invalid(`has no usable "${remoteKey}"`);
			return;
		}
		const headerKeys = objectKeys(launch.headers);
		servers.push({
			scope,
			name,
			cli: cli.id,
			configPath,
			transport: "remote",
			parts: [],
			envKeys: headerKeys,
			cwd: undefined,
			fingerprint: fingerprint(["remote", launch[remoteKey], headerKeys]),
			opaque: true,
			evidence,
		});
		return;
	}
	if (REMOTE_TYPES.has(type)) {
		invalid("has no usable remote URL");
		return;
	}

	const parts = commandParts(launch, loc.commandStyle, loc.commandKey);
	if (!parts) {
		invalid("has no usable command");
		return;
	}
	if (launch.cwd !== undefined && typeof launch.cwd !== "string") {
		invalid('has a non-string "cwd"');
		return;
	}
	const env =
		launch[
			loc.envKey ?? (loc.commandStyle === "array" ? "environment" : "env")
		];
	const envKeys = [
		...new Set([
			...objectKeys(env),
			...(loc.format === "toml" ? (launch.env_vars ?? []) : []),
		]),
	].sort();
	const configuredCwd = launch.cwd;
	const cwd =
		loc.commandBase === "config-dir"
			? configuredCwd === undefined
				? dirname(configPath)
				: isAbsolute(configuredCwd)
					? configuredCwd
					: resolvePath(dirname(configPath), configuredCwd)
			: configuredCwd;
	servers.push({
		scope,
		name,
		cli: cli.id,
		configPath,
		transport: "stdio",
		parts,
		envKeys,
		cwd,
		fingerprint: fingerprint([
			"stdio",
			parts,
			envKeys,
			resolveWorkingDirectory(cwd, runCwd, homeDir),
		]),
		opaque: envKeys.length > 0,
		evidence,
	});
}

/** @param {unknown} value */
function objectKeys(value) {
	return value && typeof value === "object" && !Array.isArray(value)
		? Object.keys(value).sort()
		: [];
}

/** @param {unknown} value */
function fingerprint(value) {
	return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

/** @param {string | undefined} configured @param {string} cwd @param {string} homeDir */
function resolveWorkingDirectory(configured, cwd, homeDir) {
	const expanded = expandHome(configured ?? cwd, homeDir);
	return isAbsolute(expanded) ? expanded : resolvePath(cwd, expanded);
}

/**
 * @param {Record<string, any>} definition
 * @param {import("../data/clis.js").McpConfigLocation} location
 */
function typeKeyFor(definition, location) {
	const keys = location.typeKeys ?? [location.typeKey ?? "type"];
	return keys.find((key) => definition[key] !== undefined) ?? keys[0];
}

/** @param {ServerDef[]} servers @param {boolean} perCli */
function uniqueServers(servers, perCli) {
	return [
		...new Map(
			servers.map((server) => [
				`${perCli ? `${server.cli}\0` : ""}${server.configPath}\0${server.evidence.pointer ?? ""}`,
				server,
			]),
		).values(),
	];
}

/**
 * @param {any} def
 * @param {"string-args" | "array"} style
 * @param {string} [commandKey]
 * @returns {string[] | null}
 */
function commandParts(def, style, commandKey = "command") {
	if (style === "array") {
		return Array.isArray(def[commandKey]) &&
			def[commandKey].every((/** @type {unknown} */ p) => typeof p === "string")
			? def[commandKey]
			: null;
	}
	if (typeof def[commandKey] !== "string") return null;
	const args = Array.isArray(def.args)
		? def.args.filter((/** @type {unknown} */ a) => typeof a === "string")
		: [];
	return [def[commandKey], ...args];
}

/**
 * @param {ServerDef} server
 * @param {string} cwd
 * @param {string} homeDir
 * @param {string} pathEnv
 * @param {McpFinding[]} findings
 */
function checkLaunch(server, cwd, homeDir, pathEnv, findings) {
	/** @param {string} what @param {string} p */
	const dead = (what, p) =>
		findings.push({
			check: "mcp",
			kind: "dead-path",
			path: server.configPath,
			server: server.name,
			evidence: [server.evidence],
			message: `${server.configPath}: server "${server.name}" ${what} ${p}, which does not exist`,
			suggestedFix: `Update the path for "${server.name}" or remove the server.`,
		});

	const launchDir = resolveWorkingDirectory(server.cwd, cwd, homeDir);
	if (!existsSync(launchDir)) {
		dead("uses working directory", server.cwd ?? launchDir);
		return;
	}
	/** @param {string} path */
	const resolveLaunchPath = (path) => {
		const expanded = expandHome(path, homeDir);
		return isAbsolute(expanded) ? expanded : resolvePath(launchDir, expanded);
	};
	const [cmd, ...args] = server.parts;
	if (isPathLike(cmd)) {
		if (!existsSync(resolveLaunchPath(cmd))) dead("runs", cmd);
	} else if (!onPath(cmd, pathEnv)) {
		findings.push({
			check: "mcp",
			kind: "missing-binary",
			path: server.configPath,
			server: server.name,
			evidence: [server.evidence],
			message: `${server.configPath}: server "${server.name}" runs "${cmd}", which is not on PATH`,
			suggestedFix: `Install ${cmd} or fix the command for "${server.name}".`,
		});
	}
	for (const [index, arg] of args.entries()) {
		if (isPathArg(arg) && !existsSync(resolveLaunchPath(arg)))
			dead("passes a missing path at argument", String(index + 1));
	}
}

/**
 * @param {ServerDef[]} servers
 * @param {McpFinding[]} findings
 */
function checkDrift(servers, findings) {
	/** @type {Map<string, ServerDef[]>} */
	const byName = new Map();
	for (const server of servers) {
		const list = byName.get(server.name) ?? [];
		list.push(server);
		byName.set(server.name, list);
	}
	for (const [name, list] of byName) {
		if (list.length < 2) continue;
		if (list.every((server) => server.fingerprint === list[0].fingerprint))
			continue;
		const definitions = list.map((s) => ({
			cli: s.cli,
			path: s.configPath,
			command: s.transport === "stdio" ? s.parts[0] : "remote",
		}));
		findings.push({
			check: "mcp",
			kind: "drifted",
			server: name,
			definitions,
			evidence: list.map((server) => server.evidence),
			message: `MCP server "${name}" is defined in ${list.length} configs with drifted command/env: ${definitions
				.map((d) => `${d.cli} (${d.path})`)
				.join(", ")}`,
			suggestedFix:
				"Align the definitions, or rename the servers if the difference is intentional.",
		});
	}
}

/**
 * @param {string} arg
 * @returns {boolean}
 */
function isPathArg(arg) {
	if (arg.startsWith("-") || arg.includes("${")) return false;
	return isAbsolute(arg) || arg.startsWith("~/") || /^[A-Za-z]:[\\/]/.test(arg);
}
