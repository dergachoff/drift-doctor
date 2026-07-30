import {
	accessSync,
	closeSync,
	constants,
	existsSync,
	openSync,
	readFileSync,
	readSync,
} from "node:fs";
import { isAbsolute, join } from "node:path";
import { expandHome, isPathLike, onPath } from "../paths.js";

/**
 * @typedef {object} HookFinding
 * @property {"hooks"} check
 * @property {"parse-error" | "invalid-entry" | "removed-key" | "unknown-event" | "missing-script" | "not-executable" | "missing-binary" | "missing-interpreter"} kind
 * @property {string} path - settings file behind the finding
 * @property {string} [event] - hook event name when relevant
 * @property {string} [command] - hook command string when relevant
 * @property {string} message
 * @property {string} suggestedFix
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
 * @returns {HookFinding[]}
 */
export function checkHooks({
	cwd,
	homeDir,
	clis,
	pathEnv = process.env.PATH ?? "",
}) {
	/** @type {HookFinding[]} */
	const findings = [];

	for (const cli of clis) {
		if (!cli.hooks) continue;
		for (const loc of cli.hooks.locations) {
			const filePath =
				loc.scope === "user"
					? expandHome(loc.path, homeDir)
					: join(cwd, loc.path);
			if (!existsSync(filePath)) continue;
			/** @type {any} */
			let parsed;
			try {
				parsed = JSON.parse(readFileSync(filePath, "utf8"));
			} catch (err) {
				findings.push({
					check: "hooks",
					kind: "parse-error",
					path: filePath,
					message: `${filePath} is not valid JSON: ${err instanceof Error ? err.message : String(err)}. No hook in this file would register.`,
					suggestedFix: "Fix the JSON syntax or remove the file.",
				});
				continue;
			}
			const table = parsed?.[loc.hooksKey];
			if (table === undefined) continue;
			if (table === null || typeof table !== "object" || Array.isArray(table)) {
				findings.push({
					check: "hooks",
					kind: "invalid-entry",
					path: filePath,
					message: `${filePath}: "${loc.hooksKey}" is not an object, no hooks load from it`,
					suggestedFix: `Make "${loc.hooksKey}" an object mapping event names to matcher groups.`,
				});
				continue;
			}
			for (const [event, groups] of Object.entries(table)) {
				checkEvent(cli, filePath, event, groups, findings, {
					cwd,
					homeDir,
					pathEnv,
				});
			}
		}
	}
	return findings;
}

/**
 * @param {import("../data/clis.js").CliEntry} cli
 * @param {string} filePath
 * @param {string} event
 * @param {any} groups
 * @param {HookFinding[]} findings
 * @param {{ cwd: string, homeDir: string, pathEnv: string }} ctx
 */
function checkEvent(cli, filePath, event, groups, findings, ctx) {
	const removed = cli.hooks?.removedEvents?.[event];
	if (removed) {
		findings.push({
			check: "hooks",
			kind: "removed-key",
			path: filePath,
			event,
			message: `${filePath}: hook event "${event}" was removed from ${cli.name}. ${removed.note} (${removed.issue})`,
			suggestedFix: `Remove the "${event}" key from ${filePath}.`,
		});
		return;
	}
	if (!cli.hooks?.events.includes(event)) {
		findings.push({
			check: "hooks",
			kind: "unknown-event",
			path: filePath,
			event,
			message: `${filePath}: "${event}" is not a known ${cli.name} hook event as of ${cli.verified}; it would not register${cli.hooks?.docsUrl ? `. Known events: ${cli.hooks.docsUrl}` : ""}`,
			suggestedFix: `Fix the event name in ${filePath}, or ignore this if it targets a newer ${cli.name} version.`,
		});
		return;
	}
	if (!Array.isArray(groups)) return;
	for (const group of groups) {
		if (
			group === null ||
			typeof group !== "object" ||
			!Array.isArray(group.hooks)
		)
			continue;
		for (const hook of group.hooks) {
			if (hook?.type === "command" && typeof hook.command === "string") {
				// args present = exec form: command is the executable, args pass
				// verbatim with no shell tokenization
				const tokens = Array.isArray(hook.args)
					? [
							hook.command,
							...hook.args.filter(
								(/** @type {unknown} */ a) => typeof a === "string",
							),
						]
					: tokenize(hook.command);
				checkCommand(hook.command, tokens, filePath, event, findings, ctx);
			}
		}
	}
}

/**
 * @param {string} command - raw command string, kept on findings as evidence
 * @param {string[]} tokens
 * @param {string} filePath
 * @param {string} event
 * @param {HookFinding[]} findings
 * @param {{ cwd: string, homeDir: string, pathEnv: string }} ctx
 */
function checkCommand(command, tokens, filePath, event, findings, ctx) {
	// ponytail: no shell grammar beyond quotes. `cd x && ./y` chains and
	// command substitutions resolve wrong; a real parser is the upgrade if
	// false positives show up.
	const programIndex = tokens.findIndex(
		(t) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(t),
	);
	if (programIndex === -1) return;
	const program = tokens[programIndex];

	if (!program.includes("$")) {
		if (isPathLike(program)) {
			const resolved = resolveToken(program, ctx);
			if (!existsSync(resolved)) {
				push(findings, filePath, event, command, {
					kind: "missing-script",
					message: `${filePath}: ${event} hook runs ${program}, which does not exist (resolved against ${ctx.cwd})`,
					suggestedFix: `Update the path in the ${event} hook or remove it.`,
				});
			} else {
				checkExecAndShebang(resolved, filePath, event, command, findings, ctx);
			}
		} else if (!onPath(program, ctx.pathEnv)) {
			push(findings, filePath, event, command, {
				kind: "missing-binary",
				message: `${filePath}: ${event} hook runs "${program}", which is not on PATH`,
				suggestedFix: `Install ${program} or fix the ${event} hook command.`,
			});
		}
	}

	for (let i = programIndex + 1; i < tokens.length; i++) {
		const token = tokens[i];
		if (
			token.startsWith("-") ||
			token.includes("$") ||
			token.includes(">") ||
			token.includes("<") ||
			/^[0-9&]*>>?$/.test(tokens[i - 1]) ||
			tokens[i - 1] === "<" ||
			!isPathLike(token)
		)
			continue;
		if (!existsSync(resolveToken(token, ctx))) {
			push(findings, filePath, event, command, {
				kind: "missing-script",
				message: `${filePath}: ${event} hook passes argument ${token}, which does not exist (resolved against ${ctx.cwd})`,
				suggestedFix: `Update the path in the ${event} hook or remove it.`,
			});
		}
	}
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
 */
function checkExecAndShebang(
	resolved,
	filePath,
	event,
	command,
	findings,
	ctx,
) {
	if (process.platform !== "win32") {
		try {
			accessSync(resolved, constants.X_OK);
		} catch {
			push(findings, filePath, event, command, {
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
		push(findings, filePath, event, command, {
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
 * @param {{ kind: HookFinding["kind"], message: string, suggestedFix: string }} rest
 */
function push(findings, filePath, event, command, rest) {
	findings.push({ check: "hooks", path: filePath, event, command, ...rest });
}
