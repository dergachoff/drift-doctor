import { lstatSync, readlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { dirsUp, expandHome, fileIdentity } from "../paths.js";
import { ruleFilenames } from "./load-paths.js";

/**
 * @typedef {object} SymlinkFinding
 * @property {"symlinks"} check
 * @property {"dangling" | "loop" | "multi-hop"} kind
 * @property {string[]} clis - ids of CLIs that consider this path
 * @property {string} path - the symlink itself
 * @property {string[]} hops - resolved targets, one per symlink hop
 * @property {import("../evidence.js").Evidence[]} evidence
 * @property {string} message
 * @property {string} suggestedFix
 */

/**
 * Checks rule-file candidates that are symlinks for dangling targets, loops,
 * and multi-hop chains.
 *
 * @param {object} opts
 * @param {string} opts.cwd
 * @param {string} opts.homeDir
 * @param {import("../data/clis.js").CliEntry[]} opts.clis
 * @returns {SymlinkFinding[]}
 */
export function checkSymlinks({ cwd, homeDir, clis }) {
	/** @type {Map<string, string[]>} */
	const candidates = new Map();
	/** @type {Map<string, string>} */
	const pathsByIdentity = new Map();
	for (const cli of clis) {
		for (const rule of cli.rules) {
			const dirs = rule.walkUp
				? rule.walkUp.mode === "cwd"
					? [cwd]
					: dirsUp(
							cwd,
							rule.walkUp.limit === "fs-root" ||
								rule.walkUp.limit === "git-parent"
								? rule.walkUp.limit
								: "git-root",
						)
				: rule.baseDir
					? [expandHome(rule.baseDir, homeDir)]
					: [];
			for (const dir of dirs) {
				for (const filename of ruleFilenames(rule, dir, homeDir)) {
					const path = join(dir, filename);
					const identity = fileIdentity(path);
					const candidatePath = pathsByIdentity.get(identity) ?? path;
					pathsByIdentity.set(identity, candidatePath);
					const ids = candidates.get(candidatePath) ?? [];
					if (!ids.includes(cli.id)) ids.push(cli.id);
					candidates.set(candidatePath, ids);
				}
			}
		}
	}

	/** @type {SymlinkFinding[]} */
	const findings = [];
	for (const [path, cliIds] of candidates) {
		const stat = lstatSync(path, { throwIfNoEntry: false });
		if (!stat?.isSymbolicLink()) continue;
		const link = inspectLink(path);
		if (link.kind === "ok") continue;
		findings.push(describe(path, cliIds, link));
	}
	return findings;
}

/**
 * @param {string} path
 * @returns {{ kind: "ok", hops: string[] } | { kind: "dangling" | "loop" | "multi-hop", hops: string[] }}
 */
function inspectLink(path) {
	const seen = new Set([path]);
	/** @type {string[]} */
	const hops = [];
	let current = path;
	for (;;) {
		const resolved = resolve(dirname(current), readlinkSync(current));
		hops.push(resolved);
		if (seen.has(resolved)) return { kind: "loop", hops };
		const stat = lstatSync(resolved, { throwIfNoEntry: false });
		if (!stat) return { kind: "dangling", hops };
		seen.add(resolved);
		if (!stat.isSymbolicLink()) {
			return { kind: hops.length > 1 ? "multi-hop" : "ok", hops };
		}
		current = resolved;
	}
}

/**
 * @param {string} path
 * @param {string[]} clis
 * @param {{ kind: "dangling" | "loop" | "multi-hop", hops: string[] }} link
 * @returns {SymlinkFinding}
 */
function describe(path, clis, link) {
	const who = clis.join(", ");
	const lastHop = link.hops[link.hops.length - 1];
	switch (link.kind) {
		case "dangling":
			return {
				check: "symlinks",
				kind: "dangling",
				clis,
				path,
				hops: link.hops,
				evidence: [{ path }],
				message: `${path} is a symlink to ${lastHop} which does not exist; ${who} will not load it`,
				suggestedFix: `Point ${path} at an existing file or remove it.`,
			};
		case "loop":
			return {
				check: "symlinks",
				kind: "loop",
				clis,
				path,
				hops: link.hops,
				evidence: [{ path }],
				message: `${path} is part of a symlink loop ending back at ${lastHop}; ${who} will not load it`,
				suggestedFix: `Replace ${path} with a real file or a symlink to an existing target.`,
			};
		case "multi-hop":
			return {
				check: "symlinks",
				kind: "multi-hop",
				clis,
				path,
				hops: link.hops,
				evidence: [{ path }],
				message: `${path} resolves through ${link.hops.length} symlinks before reaching ${lastHop}; every intermediate link is a breakage point`,
				suggestedFix: `Point ${path} directly at ${lastHop}.`,
			};
	}
}
