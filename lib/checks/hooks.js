import { createHash } from "node:crypto";
import {
	accessSync,
	closeSync,
	constants,
	existsSync,
	openSync,
	readFileSync,
	readSync,
} from "node:fs";
import { basename, dirname, extname, isAbsolute, join } from "node:path";
import { jsonEvidence } from "../evidence.js";
import { parseJson, valueAt } from "../json.js";
import {
	configFilePaths,
	configLocationPath,
	expandHome,
	findGitRoot,
	isPathLike,
	onPath,
} from "../paths.js";

const SCRIPT_INTERPRETER =
	/^(?:sh|bash|zsh|dash|fish|node|bun|deno|python|ruby|perl|powershell|pwsh|cmd)$/;
const SCRIPT_EXTENSION =
	/\.(?:sh|bash|zsh|fish|[cm]?js|ts|py|rb|pl|ps1|bat|cmd)$/i;

/**
 * @typedef {object} HookFinding
 * @property {"hooks"} check
 * @property {"parse-error" | "invalid-entry" | "removed-key" | "unknown-event" | "missing-script" | "not-executable" | "missing-binary" | "missing-interpreter"} kind
 * @property {string} path - settings file behind the finding
 * @property {string} [event] - hook event name when relevant
 * @property {string} [command] - hook command string when relevant
 * @property {import("../evidence.js").Evidence[]} evidence
 * @property {string} message
 * @property {string} suggestedFix
 */

/**
 * @typedef {object} HookEvent
 * @property {string} cli
 * @property {string} event
 * @property {"user"|"project"} scope
 * @property {string} path
 * @property {string} [digest]
 */

/**
 * Checks declared shell-command hooks: settings files the CLI cannot parse,
 * removed or unknown event keys, missing scripts/binaries, missing exec bits,
 * and shebang interpreters that are not installed.
 *
 * @param {object} opts
 * @param {string} opts.cwd
 * @param {string} opts.homeDir
 * @param {import("../data/clis.js").CliEntry[]} opts.clis
 * @param {string} [opts.pathEnv] - PATH value to resolve binaries against
 * @returns {{ findings: HookFinding[], events: HookEvent[], incompleteClis: string[] }}
 */
export function inspectHooks({
	cwd,
	homeDir,
	clis,
	pathEnv = process.env.PATH ?? "",
}) {
	/** @type {HookFinding[]} */
	const findings = [];
	/** @type {HookEvent[]} */
	const events = [];
	const incompleteClis = new Set();

	for (const cli of clis) {
		if (!cli.hooks) continue;
		for (const loc of cli.hooks.locations) {
			if (loc.extensions) {
				checkHookScripts(cli, loc, cwd, homeDir, pathEnv, findings, events);
				continue;
			}
			for (const filePath of configFilePaths(loc, cwd, homeDir)) {
				if (!existsSync(filePath)) continue;
				/** @type {any} */
				let parsed;
				try {
					parsed = parseJson(readFileSync(filePath, "utf8"), loc.format);
				} catch {
					incompleteClis.add(cli.id);
					const format = loc.format === "jsonc" ? "JSONC" : "JSON";
					findings.push({
						check: "hooks",
						kind: "parse-error",
						path: filePath,
						evidence: [jsonEvidence(filePath)],
						message: `${filePath} is not valid ${format}. No hook in this file would register.`,
						suggestedFix: `Fix the ${format} syntax.`,
					});
					continue;
				}
				if (loc.disabledKey && parsed?.[loc.disabledKey] === true) continue;
				const hooksKey = loc.hooksKey;
				const hooksPath = loc.hooksPath ?? (hooksKey ? [hooksKey] : []);
				if (loc.enabledPath && valueAt(parsed, loc.enabledPath) !== true)
					continue;
				const table = loc.bareHooks
					? parsed
					: hooksPath.length > 0
						? valueAt(parsed, hooksPath)
						: undefined;
				if (table === undefined) continue;
				if (
					table === null ||
					typeof table !== "object" ||
					Array.isArray(table)
				) {
					incompleteClis.add(cli.id);
					findings.push({
						check: "hooks",
						kind: "invalid-entry",
						path: filePath,
						evidence: [
							loc.bareHooks
								? jsonEvidence(filePath)
								: jsonEvidence(filePath, ...hooksPath),
						],
						message: `${filePath}: ${loc.bareHooks ? "the document" : `"${hooksPath.join(".")}"`} is not an object, no hooks load from it`,
						suggestedFix: `Make ${loc.bareHooks ? "the document" : `"${hooksPath.join(".")}"`} an object mapping hook names or events to handlers.`,
					});
					continue;
				}
				const ctx = {
					cwd:
						loc.commandBase === "plugin-root"
							? dirname(dirname(filePath))
							: loc.commandBase === "config-dir"
								? dirname(filePath)
								: loc.root === "git-root"
									? (findGitRoot(cwd) ?? cwd)
									: cwd,
					homeDir,
					pathEnv,
				};
				if ((loc.shape ?? cli.hooks.shape) === "named-event-matchers") {
					for (const [name, definition] of Object.entries(table)) {
						if (
							definition === null ||
							typeof definition !== "object" ||
							Array.isArray(definition)
						) {
							incompleteClis.add(cli.id);
							findings.push({
								check: "hooks",
								kind: "invalid-entry",
								path: filePath,
								evidence: [jsonEvidence(filePath, ...hooksPath, name)],
								message: `${filePath}: hook "${name}" is not an object and would not register`,
								suggestedFix: `Fix or remove the "${name}" entry in ${filePath}.`,
							});
							continue;
						}
						if (definition.enabled === false) continue;
						for (const [event, groups] of Object.entries(definition)) {
							if (event !== "enabled") {
								if (ignoredHookEvent(cli, loc, event)) continue;
								if (cli.hooks?.removedEvents?.[event] || !Array.isArray(groups))
									incompleteClis.add(cli.id);
								recordHookEvent(cli, loc, event, groups, events, filePath);
								checkEvent(
									cli,
									loc,
									filePath,
									[name],
									event,
									groups,
									findings,
									ctx,
								);
							}
						}
					}
				} else {
					if (hooksPath.length === 0) continue;
					const entries = Object.entries(table);
					const winners = new Map();
					if (loc.aliases)
						for (const [event, groups] of entries) {
							if (
								Array.isArray(groups) &&
								mixedCommands(groups, cli.hooks).length
							)
								winners.set(knownHookEvent(cli, event, loc), event);
						}
					for (const [event, groups] of entries) {
						const winner = winners.get(knownHookEvent(cli, event, loc));
						if (winner && winner !== event) continue;
						if (ignoredHookEvent(cli, loc, event)) continue;
						if (cli.hooks?.removedEvents?.[event] || !Array.isArray(groups))
							incompleteClis.add(cli.id);
						recordHookEvent(cli, loc, event, groups, events, filePath);
						checkEvent(
							cli,
							loc,
							filePath,
							hooksPath,
							event,
							groups,
							findings,
							ctx,
						);
					}
				}
			}
		}
	}
	return {
		events,
		incompleteClis: [...incompleteClis],
		findings: [
			...new Map(
				findings.map((finding) => [JSON.stringify(finding), finding]),
			).values(),
		],
	};
}

/** @param {Parameters<typeof inspectHooks>[0]} opts */
export function checkHooks(opts) {
	return inspectHooks(opts).findings;
}

/**
 * @param {import("../data/clis.js").CliEntry} cli
 * @param {import("../data/clis.js").HookLocation} loc
 * @param {string} cwd
 * @param {string} homeDir
 * @param {string} pathEnv
 * @param {HookFinding[]} findings
 * @param {HookEvent[]} events
 */
function checkHookScripts(cli, loc, cwd, homeDir, pathEnv, findings, events) {
	const directory = configLocationPath(loc, cwd, homeDir);
	if (!existsSync(directory)) return;
	for (const filePath of configFilePaths(loc, cwd, homeDir)) {
		const extension = extname(filePath);
		const fileEvent = basename(filePath, extension);
		const event = cli.hooks?.caseInsensitiveEvents
			? cli.hooks.events.find(
					(candidate) => candidate.toLowerCase() === fileEvent.toLowerCase(),
				)
			: fileEvent;
		const evidence = [{ path: filePath }];
		if (!event || !cli.hooks?.events.includes(event)) {
			findings.push({
				check: "hooks",
				kind: "unknown-event",
				path: filePath,
				event: fileEvent,
				evidence,
				message: `${filePath}: "${fileEvent}" is not a known ${cli.name} hook event as of ${cli.verified}; it would not register${cli.hooks?.docsUrl ? `. Known events: ${cli.hooks.docsUrl}` : ""}`,
				suggestedFix: `Rename or remove ${filePath}, or ignore this if it targets a newer ${cli.name} version.`,
			});
			continue;
		}
		events.push({ cli: cli.id, event, scope: loc.scope, path: filePath });
		const tokens = hookFileCommand(filePath);
		checkCommand(
			tokens,
			filePath,
			event,
			findings,
			{
				cwd: loc.root === "git-root" ? (findGitRoot(cwd) ?? cwd) : cwd,
				homeDir,
				pathEnv,
			},
			evidence,
		);
	}
}

/**
 * @param {import("../data/clis.js").CliEntry} cli
 * @param {import("../data/clis.js").HookLocation} loc
 * @param {string} event
 * @param {any} groups
 * @param {HookEvent[]} events
 * @param {string} filePath
 */
function recordHookEvent(cli, loc, event, groups, events, filePath) {
	const knownEvent = knownHookEvent(cli, event, loc);
	if (
		!knownEvent ||
		!cli.hooks?.events.includes(knownEvent) ||
		cli.hooks?.removedEvents?.[event] ||
		!Array.isArray(groups)
	)
		return;
	const direct = cli.hooks?.directEvents?.includes(knownEvent);
	const commands = (loc.shape ?? cli.hooks.shape) === "commands";
	const declared = cli.hooks.mixedCommands
		? mixedCommands(groups, cli.hooks).length > 0
		: direct
			? groups.some((/** @type {any} */ hook) => hookCommand(hook))
			: commands
				? groups.some((/** @type {any} */ hook) =>
						flatHookCommand(hook, cli.hooks?.commandKeys),
					)
				: groups.some(
						(/** @type {any} */ group) =>
							Array.isArray(group?.hooks) &&
							group.hooks.some(
								(/** @type {any} */ hook) =>
									hookCommand(hook) || typeof hook?.type === "string",
							),
					);
	if (declared)
		events.push({
			cli: cli.id,
			event: knownEvent,
			scope: loc.scope,
			path: filePath,
			digest: createHash("sha256")
				.update(
					JSON.stringify(groups, (_, value) =>
						value && typeof value === "object" && !Array.isArray(value)
							? Object.fromEntries(
									Object.keys(value)
										.sort()
										.map((k) => [k, value[k]]),
								)
							: value,
					),
				)
				.digest("hex"),
		});
}

/**
 * @param {string} filePath
 * @param {NodeJS.Platform} [platform]
 */
export function hookFileCommand(filePath, platform = process.platform) {
	const shebang = readShebang(filePath);
	if (shebang) {
		const parts = tokenize(shebang);
		if (parts[0]?.endsWith("/env") || parts[0] === "env") {
			parts.shift();
			if (parts[0] === "-S") parts.shift();
		}
		if (parts.length > 0) return [...parts, filePath];
	}
	const extension = extname(filePath).toLowerCase();
	if ([".js", ".mjs", ".cjs"].includes(extension)) return ["node", filePath];
	if ([".ts", ".mts", ".cts"].includes(extension))
		return ["bun", "run", filePath];
	if (extension === ".py")
		return platform === "win32"
			? ["py", "-3", filePath]
			: ["python3", filePath];
	if (extension === ".ps1")
		return [platform === "win32" ? "powershell" : "pwsh", "-File", filePath];
	return ["bash", filePath];
}

/**
 * @param {import("../data/clis.js").CliEntry} cli
 * @param {import("../data/clis.js").HookLocation} loc
 * @param {string} filePath
 * @param {string[]} pathKeys
 * @param {string} event
 * @param {any} groups
 * @param {HookFinding[]} findings
 * @param {{ cwd: string, homeDir: string, pathEnv: string }} ctx
 */
function checkEvent(
	cli,
	loc,
	filePath,
	pathKeys,
	event,
	groups,
	findings,
	ctx,
) {
	const eventEvidence = [jsonEvidence(filePath, ...pathKeys, event)];
	const knownEvent = knownHookEvent(cli, event, loc);
	const removed = cli.hooks?.removedEvents?.[event];
	if (removed) {
		findings.push({
			check: "hooks",
			kind: "removed-key",
			path: filePath,
			event,
			evidence: eventEvidence,
			message: `${filePath}: hook event "${event}" was removed from ${cli.name}. ${removed.note} (${removed.issue})`,
			suggestedFix: `Remove the "${event}" key from ${filePath}.`,
		});
		return;
	}
	if (!knownEvent || !cli.hooks?.events.includes(knownEvent)) {
		findings.push({
			check: "hooks",
			kind: "unknown-event",
			path: filePath,
			event,
			evidence: eventEvidence,
			message: `${filePath}: "${event}" is not a known ${cli.name} hook event as of ${cli.verified}; it would not register${cli.hooks?.docsUrl ? `. Known events: ${cli.hooks.docsUrl}` : ""}`,
			suggestedFix: `Fix the event name in ${filePath}, or ignore this if it targets a newer ${cli.name} version.`,
		});
		return;
	}
	if (!Array.isArray(groups)) {
		findings.push({
			check: "hooks",
			kind: "invalid-entry",
			path: filePath,
			event: knownEvent,
			evidence: eventEvidence,
			message: `${filePath}: hook event "${event}" is not a list of handlers and would not register`,
			suggestedFix: `Make the "${event}" hook an array of handler groups in ${filePath}.`,
		});
		return;
	}
	if (cli.hooks?.directEvents?.includes(knownEvent)) {
		for (const [hookIndex, hook] of groups.entries()) {
			const selected = hookCommand(hook);
			if (!selected) continue;
			checkCommand(
				tokenize(selected.command),
				filePath,
				knownEvent,
				findings,
				ctx,
				[jsonEvidence(filePath, ...pathKeys, event, hookIndex, selected.key)],
			);
		}
		return;
	}
	if (cli.hooks.mixedCommands) {
		for (const { entry, selected, keys } of mixedCommands(groups, cli.hooks)) {
			checkCommand(
				tokenize(selected.command),
				filePath,
				knownEvent,
				findings,
				hookContext(ctx, entry.cwd),
				[jsonEvidence(filePath, ...pathKeys, event, ...keys, selected.key)],
			);
		}
		return;
	}
	if ((loc.shape ?? cli.hooks?.shape) === "commands") {
		for (const [hookIndex, hook] of groups.entries()) {
			const selected = flatHookCommand(hook, cli.hooks?.commandKeys);
			if (!selected) continue;
			const commandContext = hookContext(ctx, hook.cwd);
			checkCommand(
				tokenize(selected.command),
				filePath,
				knownEvent,
				findings,
				commandContext,
				[jsonEvidence(filePath, ...pathKeys, event, hookIndex, selected.key)],
			);
		}
		return;
	}
	for (const [groupIndex, group] of groups.entries()) {
		if (
			group === null ||
			typeof group !== "object" ||
			!Array.isArray(group.hooks)
		)
			continue;
		for (const [hookIndex, hook] of group.hooks.entries()) {
			const selected = hookCommand(hook);
			if (
				selected &&
				((typeof hook?.type === "string" &&
					(cli.hooks?.commandTypes ?? ["command"]).includes(hook.type)) ||
					(hook?.type === undefined && cli.hooks?.defaultCommandType) ||
					(loc.shape ?? cli.hooks?.shape) === "named-event-matchers")
			) {
				// args present = exec form: command is the executable, args pass
				// verbatim with no shell tokenization
				const tokens = Array.isArray(hook.args)
					? [
							selected.command,
							...hook.args.filter(
								(/** @type {unknown} */ a) => typeof a === "string",
							),
						]
					: tokenize(selected.command);
				checkCommand(tokens, filePath, knownEvent, findings, ctx, [
					jsonEvidence(
						filePath,
						...pathKeys,
						event,
						groupIndex,
						"hooks",
						hookIndex,
						selected.key,
					),
				]);
			}
		}
	}
}

/** @param {unknown[]} groups @param {import("../data/clis.js").HooksConfig} hooks */
function mixedCommands(groups, hooks) {
	const result = [];
	for (const [i, group] of groups.entries()) {
		const nested =
			group &&
			typeof group === "object" &&
			"hooks" in group &&
			Array.isArray(group.hooks)
				? group.hooks
				: null;
		for (const [j, entry] of (nested ?? [group]).entries()) {
			if (
				!entry ||
				typeof entry !== "object" ||
				(entry.type !== undefined && entry.type !== "command")
			)
				continue;
			const selected = flatHookCommand(entry, hooks.commandKeys);
			if (selected)
				result.push({ entry, selected, keys: nested ? [i, "hooks", j] : [i] });
		}
	}
	return result;
}

/** @param {import("../data/clis.js").CliEntry} cli @param {string} event @param {import("../data/clis.js").HookLocation} loc */
function knownHookEvent(cli, event, loc) {
	if (loc.aliases && Object.hasOwn(loc.aliases, event))
		return loc.aliases[event];
	return cli.hooks?.eventNormalization === "case-insensitive-snake"
		? cli.hooks.events.find(
				(candidate) => normalizeEvent(candidate) === normalizeEvent(event),
			)
		: event;
}

/**
 * @param {import("../data/clis.js").CliEntry} cli
 * @param {import("../data/clis.js").HookLocation} loc
 * @param {string} event
 */
function ignoredHookEvent(cli, loc, event) {
	const knownEvent = knownHookEvent(cli, event, loc);
	return Boolean(
		loc.ignoreUnknownEvents &&
			(!knownEvent || !cli.hooks?.events.includes(knownEvent)),
	);
}

/** @param {string} event */
function normalizeEvent(event) {
	return event.replaceAll("_", "").toLowerCase();
}

/**
 * @param {any} hook
 * @param {Partial<Record<NodeJS.Platform, string[]>> | undefined} commandKeys
 * @param {NodeJS.Platform} [platform]
 */
export function flatHookCommand(
	hook,
	commandKeys,
	platform = process.platform,
) {
	for (const key of commandKeys?.[platform] ?? ["command"]) {
		if (typeof hook?.[key] === "string" && hook[key].length > 0)
			return { command: hook[key], key };
	}
	return null;
}

/**
 * @param {{ cwd: string, homeDir: string, pathEnv: string }} ctx
 * @param {unknown} configured
 */
function hookContext(ctx, configured) {
	if (typeof configured !== "string" || configured.includes("$")) return ctx;
	return { ...ctx, cwd: resolveToken(configured, ctx) };
}

/**
 * @param {any} hook
 * @param {NodeJS.Platform} [platform]
 * @returns {{ command: string, key: "command" | "commandWindows" } | null}
 */
export function hookCommand(hook, platform = process.platform) {
	if (platform === "win32" && typeof hook?.commandWindows === "string") {
		return { command: hook.commandWindows, key: "commandWindows" };
	}
	return typeof hook?.command === "string"
		? { command: hook.command, key: "command" }
		: null;
}

/**
 * @param {string[]} tokens
 * @param {string} filePath
 * @param {string} event
 * @param {HookFinding[]} findings
 * @param {{ cwd: string, homeDir: string, pathEnv: string }} ctx
 * @param {import("../evidence.js").Evidence[]} evidence
 */
function checkCommand(tokens, filePath, event, findings, ctx, evidence) {
	const programIndex = tokens.findIndex(
		(t) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(t),
	);
	if (programIndex === -1) return;
	const program = tokens[programIndex];
	const script = findScriptArgument(program, tokens.slice(programIndex + 1));
	const commandLabel = script ? `${program} ${script}` : program;

	if (!program.includes("$")) {
		if (isPathLike(program)) {
			const resolved = resolveToken(program, ctx);
			if (!existsSync(resolved)) {
				push(findings, filePath, event, commandLabel, evidence, {
					kind: "missing-script",
					message: `${filePath}: ${event} hook runs ${program}, which does not exist (resolved against ${ctx.cwd})`,
					suggestedFix: `Update the path in the ${event} hook or remove it.`,
				});
			} else {
				checkExecAndShebang(
					resolved,
					filePath,
					event,
					commandLabel,
					findings,
					ctx,
					evidence,
				);
			}
		} else if (!onPath(program, ctx.pathEnv)) {
			push(findings, filePath, event, commandLabel, evidence, {
				kind: "missing-binary",
				message: `${filePath}: ${event} hook runs "${program}", which is not on PATH`,
				suggestedFix: `Install ${program} or fix the ${event} hook command.`,
			});
		}
	}

	// Shell bodies are opaque; only an interpreter's explicit script is reliable.
	if (script && !existsSync(resolveToken(script, ctx))) {
		push(findings, filePath, event, commandLabel, evidence, {
			kind: "missing-script",
			message: `${filePath}: ${event} hook passes argument ${script}, which does not exist (resolved against ${ctx.cwd})`,
			suggestedFix: `Update the path in the ${event} hook or remove it.`,
		});
	}
}

/**
 * @param {string} program
 * @param {string[]} args
 */
function findScriptArgument(program, args) {
	let name = program.split(/[\\/]/).at(-1)?.toLowerCase() ?? "";
	name = name.replace(/\.(?:exe|cmd|bat)$/, "");
	if (/^python\d+(?:\.\d+)?$/.test(name)) name = "python";
	if (!SCRIPT_INTERPRETER.test(name)) return undefined;
	for (const arg of args) {
		if (isInlineCodeArgument(name, arg)) return undefined;
		if (!arg.includes("$") && SCRIPT_EXTENSION.test(arg)) return arg;
	}
}

/**
 * @param {string} name
 * @param {string} arg
 */
function isInlineCodeArgument(name, arg) {
	const lower = arg.toLowerCase();
	if (["sh", "bash", "zsh", "dash", "fish"].includes(name))
		return /^-[^-]*c/.test(lower);
	if (["node", "bun"].includes(name))
		return /^(?:-e|-p|--eval(?:=|$)|--print(?:=|$))/.test(lower);
	if (name === "deno") return lower === "eval";
	if (name === "python") return ["-c", "-m"].includes(lower);
	if (["ruby", "perl"].includes(name)) return lower === "-e";
	if (["powershell", "pwsh"].includes(name))
		return /^-(?:c|command|e|ec|enc|encodedcommand)$/.test(lower);
	return false;
}

/**
 * Splits a shell command on whitespace, keeping single/double-quoted
 * segments (including spaces inside them) as one token.
 *
 * @param {string} command
 * @returns {string[]}
 */
function tokenize(command) {
	/** @type {string[]} */
	const tokens = [];
	let current = "";
	/** @type {string | null} */
	let quote = null;
	for (const ch of command) {
		if (quote !== null) {
			if (ch === quote) quote = null;
			else current += ch;
		} else if (ch === '"' || ch === "'") {
			quote = ch;
		} else if (/\s/.test(ch)) {
			if (current) {
				tokens.push(current);
				current = "";
			}
		} else {
			current += ch;
		}
	}
	if (current) tokens.push(current);
	return tokens;
}

/**
 * @param {string} resolved
 * @param {string} filePath
 * @param {string} event
 * @param {string} command
 * @param {HookFinding[]} findings
 * @param {{ pathEnv: string }} ctx
 * @param {import("../evidence.js").Evidence[]} evidence
 */
function checkExecAndShebang(
	resolved,
	filePath,
	event,
	command,
	findings,
	ctx,
	evidence,
) {
	if (process.platform !== "win32") {
		try {
			accessSync(resolved, constants.X_OK);
		} catch {
			push(findings, filePath, event, command, evidence, {
				kind: "not-executable",
				message: `${filePath}: ${event} hook runs ${resolved}, which is not executable`,
				suggestedFix: `chmod +x ${resolved}, or invoke it through an interpreter.`,
			});
			return;
		}
	}
	const shebang = readShebang(resolved);
	if (!shebang) return;
	const parts = shebang.split(/\s+/).filter(Boolean);
	const interpreter =
		parts[0].endsWith("/env") || parts[0] === "env"
			? parts.slice(1).find((p) => !p.startsWith("-"))
			: parts[0];
	if (!interpreter) return;
	const installed = isPathLike(interpreter)
		? existsSync(interpreter)
		: onPath(interpreter, ctx.pathEnv);
	if (!installed) {
		push(findings, filePath, event, command, evidence, {
			kind: "missing-interpreter",
			message: `${filePath}: ${event} hook runs ${resolved}, whose shebang interpreter "${interpreter}" is not installed`,
			suggestedFix: `Install ${interpreter} or fix the shebang in ${resolved}.`,
		});
	}
}

/**
 * @param {string} path
 * @returns {string | null}
 */
function readShebang(path) {
	let fd;
	try {
		fd = openSync(path, "r");
		const buf = Buffer.alloc(256);
		const bytes = readSync(fd, buf, 0, 256, 0);
		const head = buf.subarray(0, bytes).toString("utf8");
		if (!head.startsWith("#!")) return null;
		const end = head.indexOf("\n");
		return head.slice(2, end === -1 ? undefined : end).trim();
	} catch {
		return null;
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
}

/**
 * @param {string} token
 * @param {{ cwd: string, homeDir: string }} ctx
 * @returns {string}
 */
function resolveToken(token, { cwd, homeDir }) {
	const expanded = expandHome(token, homeDir);
	return isAbsolute(expanded) ? expanded : join(cwd, expanded);
}

/**
 * @param {HookFinding[]} findings
 * @param {string} filePath
 * @param {string} event
 * @param {string} command
 * @param {import("../evidence.js").Evidence[]} evidence
 * @param {{ kind: HookFinding["kind"], message: string, suggestedFix: string }} rest
 */
function push(findings, filePath, event, command, evidence, rest) {
	findings.push({
		check: "hooks",
		path: filePath,
		event,
		command,
		evidence,
		...rest,
	});
}
