import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { dirsUp, expandHome, findGitRoot } from "../paths.js";

/**
 * @typedef {object} ResolvedFile
 * @property {string} path
 * @property {boolean} loads
 * @property {string} reason - why the file loads or does not; empty when self-evident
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
	/** @type {Map<string, CliResolution>} */
	const byCliScope = new Map();
	for (const cli of clis) {
		for (const rule of cli.rules) {
			const resolved = rule.walkUp
				? resolveProject(cli, rule, cwd)
				: resolveUser(cli, rule, homeDir);
			const existing = byCliScope.get(`${resolved.cli}\0${resolved.scope}`);
			if (existing) existing.files.push(...resolved.files);
			else byCliScope.set(`${resolved.cli}\0${resolved.scope}`, resolved);
		}
	}
	return [...byCliScope.values()];
}

/**
 * @param {string} path
 * @param {import("../data/clis.js").RuleLocation} rule
 */
export function ruleFileExists(path, rule) {
	return existsSync(path) && (!rule.skipEmpty || statSync(path).size > 0);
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
	const searchedDirs =
		walkUp.mode !== "root"
			? dirs
			: walkUp.limit === "fs-root"
				? dirs.slice(-1)
				: [findGitRoot(cwd) ?? cwd];

	/** @type {{ path: string, dir: string, filename: string }[]} */
	const found = [];
	for (const dir of searchedDirs) {
		for (const filename of rule.filenames) {
			const path = join(dir, filename);
			if (ruleFileExists(path, rule)) found.push({ path, dir, filename });
		}
	}

	/** @type {ResolvedFile[]} */
	const files = [];
	if (rule.coLoad) {
		for (const dir of searchedDirs.slice().reverse()) {
			for (const filename of rule.filenames) {
				const path = join(dir, filename);
				if (ruleFileExists(path, rule)) {
					files.push({
						path,
						loads: true,
						reason:
							walkUp.mode === "root"
								? "project root"
								: "walk-up, all levels combined",
					});
				}
			}
		}
	} else if (walkUp.mode === "concatenate") {
		for (const dir of searchedDirs.slice().reverse()) {
			const present = rule.filenames
				.map((filename) => ({ filename, path: join(dir, filename) }))
				.filter(({ path }) => ruleFileExists(path, rule));
			for (const [index, file] of present.entries()) {
				files.push({
					path: file.path,
					loads: index === 0,
					reason:
						index === 0
							? "walk-up, all levels combined"
							: `masked by ${present[0].filename} in the same directory`,
				});
			}
		}
	} else if (found.length > 0) {
		const winner = found[0];
		for (const file of found) {
			if (file === winner) {
				files.push({
					path: file.path,
					loads: true,
					reason: "nearest match wins",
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
	const present = rule.filenames
		.map((filename) => ({ filename, path: join(dir, filename) }))
		.filter(({ path }) => ruleFileExists(path, rule));
	for (const [index, file] of present.entries()) {
		const blocker = rule.onlyWhen?.absent?.find((p) =>
			existsSync(expandHome(p, homeDir)),
		);
		const masked = !rule.coLoad && index > 0;
		files.push({
			path: file.path,
			loads: !blocker && !masked,
			reason: blocker
				? `only used when ${expandHome(blocker, homeDir)} is absent`
				: masked
					? `masked by ${present[0].filename} in the same directory`
					: "",
		});
	}
	return { cli: cli.id, scope: rule.scope, files };
}
