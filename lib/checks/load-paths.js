import { existsSync } from "node:fs";
import { join } from "node:path";
import { dirsUp, expandHome } from "../paths.js";

/**
 * @typedef {object} ResolvedFile
 * @property {string} path
 * @property {boolean} loads
 * @property {string} reason - why the file loads or does not
 */

/**
 * @typedef {object} CliResolution
 * @property {string} cli - CliEntry id
 * @property {"project" | "user"} scope
 * @property {ResolvedFile[]} files - discovered candidates, in load order
 */

/**
 * Resolves which rule files each CLI would actually load, per scope.
 *
 * @param {object} opts
 * @param {string} opts.cwd
 * @param {string} opts.homeDir
 * @param {import("../data/clis.js").CliEntry[]} opts.clis
 * @returns {CliResolution[]}
 */
export function resolveLoadPaths({ cwd, homeDir, clis }) {
	/** @type {CliResolution[]} */
	const resolutions = [];
	for (const cli of clis) {
		for (const rule of cli.rules) {
			resolutions.push(
				rule.walkUp
					? resolveProject(cli, rule, cwd)
					: resolveUser(cli, rule, homeDir),
			);
		}
	}
	return resolutions;
}

/**
 * @param {import("../data/clis.js").CliEntry} cli
 * @param {import("../data/clis.js").RuleLocation} rule
 * @param {string} cwd
 * @returns {CliResolution}
 */
function resolveProject(cli, rule, cwd) {
	const walkUp = rule.walkUp;
	if (!walkUp)
		throw new Error("resolveProject called for a rule without walkUp");
	// An unpinned ("unknown") limit is searched up to the git root; with mode
	// "nearest" the winner is the nearest match regardless of the real limit.
	const dirs = dirsUp(cwd, walkUp.limit === "fs-root" ? "fs-root" : "git-root");

	/** @type {{ path: string, dir: string, filename: string }[]} */
	const found = [];
	for (const dir of dirs) {
		for (const filename of rule.filenames) {
			const path = join(dir, filename);
			if (existsSync(path)) found.push({ path, dir, filename });
		}
	}

	/** @type {ResolvedFile[]} */
	const files = [];
	if (rule.coLoad || walkUp.mode === "concatenate") {
		for (const dir of dirs.slice().reverse()) {
			for (const filename of rule.filenames) {
				const path = join(dir, filename);
				if (existsSync(path)) {
					files.push({
						path,
						loads: true,
						reason: "loads (walk-up, all levels combined)",
					});
				}
			}
		}
	} else if (found.length > 0) {
		const winner = found[0];
		for (const file of found) {
			if (file === winner) {
				files.push({
					path: file.path,
					loads: true,
					reason: "loads (nearest match wins)",
				});
			} else if (file.dir === winner.dir) {
				files.push({
					path: file.path,
					loads: false,
					reason: `masked by ${winner.filename} in the same directory`,
				});
			} else {
				files.push({
					path: file.path,
					loads: false,
					reason: `masked by nearer ${winner.path}`,
				});
			}
		}
	}
	return { cli: cli.id, scope: rule.scope, files };
}

/**
 * @param {import("../data/clis.js").CliEntry} cli
 * @param {import("../data/clis.js").RuleLocation} rule
 * @param {string} homeDir
 * @returns {CliResolution}
 */
function resolveUser(cli, rule, homeDir) {
	if (!rule.baseDir)
		throw new Error("resolveUser called for a rule without baseDir");
	const dir = expandHome(rule.baseDir, homeDir);
	/** @type {ResolvedFile[]} */
	const files = [];
	for (const filename of rule.filenames) {
		const path = join(dir, filename);
		if (!existsSync(path)) continue;
		const blocker = rule.onlyWhen?.absent?.find((p) =>
			existsSync(expandHome(p, homeDir)),
		);
		files.push({
			path,
			loads: !blocker,
			reason: blocker
				? `masked: only used when ${expandHome(blocker, homeDir)} is absent`
				: "loads",
		});
	}
	return { cli: cli.id, scope: rule.scope, files };
}
