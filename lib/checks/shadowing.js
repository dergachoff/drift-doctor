import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * @typedef {object} Finding
 * @property {"shadowing"} check
 * @property {string} cli - CliEntry id
 * @property {string} path - shadowed file
 * @property {string} shadowedBy - file that wins
 * @property {string} message
 * @property {string} suggestedFix
 * @property {string} source - URL backing the precedence claim
 * @property {string} verified - YYYY-MM-DD the claim was verified
 */

/**
 * Flags rule files that exist but would not load, because a higher-precedence
 * file in the same directory masks them and the contents differ.
 *
 * @param {object} opts
 * @param {string[]} opts.projectDirs - directories searched for project-scope files
 * @param {string} opts.homeDir
 * @param {import("../data/clis.js").CliEntry[]} opts.clis
 * @returns {Finding[]}
 */
export function checkShadowing({ projectDirs, homeDir, clis }) {
	/** @type {Finding[]} */
	const findings = [];
	for (const cli of clis) {
		for (const rule of cli.rules) {
			if (rule.coLoad) continue;
			const dirs = rule.walkUp
				? projectDirs
				: rule.baseDir
					? [expandHome(rule.baseDir, homeDir)]
					: [];
			for (const dir of dirs) {
				const present = rule.filenames.filter((filename) =>
					existsSync(join(dir, filename)),
				);
				for (const loser of present.slice(1)) {
					const path = join(dir, loser);
					const shadowedBy = join(dir, present[0]);
					if (readFileSync(path, "utf8") === readFileSync(shadowedBy, "utf8"))
						continue;
					findings.push({
						check: "shadowing",
						cli: cli.id,
						path,
						shadowedBy,
						message: `${cli.name} loads ${present[0]} here, not ${loser}: ${path} is shadowed by ${shadowedBy}`,
						suggestedFix: `Merge anything worth keeping from ${loser} into ${present[0]}, then delete ${loser}.`,
						source: cli.sources[0],
						verified: cli.verified,
					});
				}
			}
		}
	}
	return findings;
}

/**
 * @param {string} dir
 * @param {string} homeDir
 * @returns {string}
 */
function expandHome(dir, homeDir) {
	return dir.startsWith("~/") ? join(homeDir, dir.slice(2)) : dir;
}
