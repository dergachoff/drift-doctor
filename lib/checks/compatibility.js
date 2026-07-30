import { existsSync } from "node:fs";
import { join } from "node:path";
import { expandHome, findGitRoot } from "../paths.js";

/**
 * @typedef {object} CompatibilityFinding
 * @property {"compatibility"} check
 * @property {"unsupported-config"} kind
 * @property {string} cli
 * @property {string} surface
 * @property {import("../evidence.js").Evidence[]} evidence
 * @property {string} message
 * @property {string} suggestedFix
 */

/**
 * @param {object} opts
 * @param {string} opts.cwd
 * @param {string} opts.homeDir
 * @param {import("../data/clis.js").CliEntry[]} opts.clis
 * @returns {CompatibilityFinding[]}
 */
export function checkCompatibility({ cwd, homeDir, clis }) {
	const projectDir = findGitRoot(cwd) ?? cwd;
	/** @type {CompatibilityFinding[]} */
	const findings = [];
	for (const cli of clis) {
		for (const config of cli.unsupportedConfigs ?? []) {
			const paths = config.locations
				.map((location) =>
					location.scope === "user"
						? expandHome(location.path, homeDir)
						: join(location.root === "cwd" ? cwd : projectDir, location.path),
				)
				.filter((path) => existsSync(path));
			if (paths.length === 0) continue;
			findings.push({
				check: "compatibility",
				kind: "unsupported-config",
				cli: cli.id,
				surface: config.surface,
				evidence: paths.map((path) => ({ path })),
				message: `${cli.name} ${cli.detect.verifiedVersion} ignores configured ${config.surface} at ${paths.join(", ")}. ${config.reason}`,
				suggestedFix: config.suggestedFix,
			});
		}
	}
	return findings;
}
