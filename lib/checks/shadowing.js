import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expandHome } from "../paths.js";
import { resolveLoadPaths, ruleFileExists } from "./load-paths.js";

/**
 * @typedef {object} Finding
 * @property {"shadowing"} check
 * @property {"shadowed"} kind
 * @property {string} cli - CliEntry id
 * @property {string} path - shadowed file
 * @property {string} shadowedBy - file that wins
 * @property {import("../evidence.js").Evidence[]} evidence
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
	const names = new Map(clis.map((cli) => [cli.id, cli.name]));
	/** @type {Map<string, Set<string>>} */
	const consumers = new Map();
	for (const resolution of resolveLoadPaths({
		cwd: projectDirs[0] ?? homeDir,
		homeDir,
		clis,
	})) {
		for (const file of resolution.files) {
			if (!file.loads) continue;
			const ids = consumers.get(file.path) ?? new Set();
			ids.add(resolution.cli);
			consumers.set(file.path, ids);
		}
	}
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
					ruleFileExists(join(dir, filename), rule),
				);
				for (const loser of present.slice(1)) {
					const path = join(dir, loser);
					const shadowedBy = join(dir, present[0]);
					if (
						!consumers.get(shadowedBy)?.has(cli.id) ||
						consumers.get(path)?.has(cli.id)
					)
						continue;
					if (readFileSync(path, "utf8") === readFileSync(shadowedBy, "utf8"))
						continue;
					const loadedBy = [...(consumers.get(path) ?? [])]
						.map((id) => names.get(id) ?? id)
						.join(", ");
					findings.push({
						check: "shadowing",
						kind: "shadowed",
						cli: cli.id,
						path,
						shadowedBy,
						evidence: [{ path }, { path: shadowedBy }],
						message: `${cli.name} loads ${present[0]} here, not ${loser}: ${path} is shadowed by ${shadowedBy}`,
						suggestedFix: loadedBy
							? `Merge anything ${cli.name} needs from ${loser} into ${present[0]}; keep ${loser} because ${loadedBy} also loads it.`
							: `Review ${loser} for instructions ${cli.name} needs in ${present[0]}. Check other consumers before removing files.`,
						source: cli.sources[0],
						verified: cli.verified,
					});
				}
			}
		}
	}
	return findings;
}
