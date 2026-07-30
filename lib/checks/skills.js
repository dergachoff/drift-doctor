import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { dirsUp, expandHome } from "../paths.js";

/**
 * @typedef {object} Skill
 * @property {string} cli
 * @property {string} name
 * @property {"project" | "user"} scope
 * @property {string} path
 */

/**
 * @typedef {object} SkillFinding
 * @property {"skills"} check
 * @property {"invalid-manifest" | "unreadable-manifest" | "unreadable-root" | "collision"} kind
 * @property {string} name
 * @property {import("../evidence.js").Evidence[]} evidence
 * @property {string} message
 * @property {string} suggestedFix
 */

/**
 * @param {object} opts
 * @param {string} opts.cwd
 * @param {string} opts.homeDir
 * @param {import("../data/clis.js").CliEntry[]} opts.clis
 * @returns {{ skills: Skill[], findings: SkillFinding[] }}
 */
export function inspectSkills({ cwd, homeDir, clis }) {
	const firstWins = new Set(
		clis
			.filter((cli) => cli.skills?.collision === "first-wins")
			.map((cli) => cli.id),
	);
	/** @type {(Skill & { content: string })[]} */
	const found = [];
	/** @type {SkillFinding[]} */
	const findings = [];
	for (const cli of clis) {
		for (const location of cli.skills?.locations ?? []) {
			for (const root of skillRoots(location, cwd, homeDir)) {
				if (!existsSync(root)) continue;
				let entries;
				try {
					entries = readdirSync(root, { withFileTypes: true });
				} catch (error) {
					findings.push({
						check: "skills",
						kind: "unreadable-root",
						name: root,
						evidence: [{ path: root }],
						message: `${root} cannot be read as a skill directory: ${error instanceof Error ? error.message : String(error)}`,
						suggestedFix: `Fix the path or permissions for ${root}.`,
					});
					continue;
				}
				for (const entry of entries) {
					if (cli.skills?.ignoreHidden && entry.name.startsWith(".")) continue;
					const dir = join(root, entry.name);
					if (!isDirectory(dir)) continue;
					const path = join(dir, "SKILL.md");
					if (!existsSync(path)) continue;
					let content;
					try {
						content = readFileSync(path, "utf8");
					} catch (error) {
						findings.push({
							check: "skills",
							kind: "unreadable-manifest",
							name: entry.name,
							evidence: [{ path }],
							message: `${path} cannot be read: ${error instanceof Error ? error.message : String(error)}`,
							suggestedFix: `Fix the path or permissions for ${path}.`,
						});
						continue;
					}
					const metadata = skillMetadata(content);
					if (
						cli.skills?.manifestEnabled &&
						(metadata.enabled === false || metadata.disabled === true)
					)
						continue;
					const name =
						metadata.name ??
						(cli.skills?.nameFallback === "directory" ? entry.name : null);
					const missingDescription =
						cli.skills?.requireDescription && !metadata.description;
					if (!name || missingDescription) {
						const missing = name ? "description" : "name";
						findings.push({
							check: "skills",
							kind: "invalid-manifest",
							name: entry.name,
							evidence: [{ path }],
							message: `${path} has no readable ${missing} in YAML frontmatter`,
							suggestedFix: `Add YAML frontmatter with a non-empty ${missing} to ${path}.`,
						});
						continue;
					}
					found.push({
						cli: cli.id,
						name,
						scope: location.scope,
						path,
						content,
					});
				}
			}
		}
	}

	/** @type {Map<string, (Skill & { content: string })[]>} */
	const byName = new Map();
	for (const skill of found) {
		const entries = byName.get(skill.name) ?? [];
		entries.push(skill);
		byName.set(skill.name, entries);
	}
	for (const [name, entries] of byName) {
		if (entries.every((skill) => firstWins.has(skill.cli))) continue;
		const unique = [
			...new Map(entries.map((skill) => [skill.path, skill])).values(),
		];
		if (unique.length < 2) continue;
		const differs = new Set(unique.map((skill) => skill.content)).size > 1;
		findings.push({
			check: "skills",
			kind: "collision",
			name,
			evidence: unique.map(({ path }) => ({ path })),
			message: `Skill "${name}" is discovered at ${unique.length} paths${differs ? " with different manifests" : ""}: ${unique.map(({ path }) => path).join(", ")}`,
			suggestedFix: `Choose one canonical "${name}" skill or rename the intentional variants so agents can select them unambiguously.`,
		});
	}

	return {
		skills: found.map(({ content: _, ...skill }) => skill),
		findings,
	};
}

/**
 * @param {import("../data/clis.js").SkillLocation} location
 * @param {string} cwd
 * @param {string} homeDir
 */
function skillRoots(location, cwd, homeDir) {
	if (location.scope === "user") return [expandHome(location.path, homeDir)];
	const dirs = location.walkUp ? dirsUp(cwd, "git-root") : [cwd];
	return dirs.map((dir) => join(dir, location.path));
}

/** @param {string} path */
function isDirectory(path) {
	try {
		return statSync(path).isDirectory();
	} catch {
		return false;
	}
}

/** @param {string} content */
function skillMetadata(content) {
	const frontmatter = content.match(
		/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/,
	)?.[1];
	/** @param {string} key */
	const field = (key) => {
		const raw = frontmatter?.match(
			new RegExp(`^${key}:\\s*(.*?)\\s*$`, "m"),
		)?.[1];
		if (!raw) return null;
		const quoted = raw.match(/^(["'])(.*)\1$/);
		return (quoted?.[2] ?? raw).trim() || null;
	};
	const enabled = frontmatter?.match(/^enabled:\s*(.*?)\s*$/m)?.[1];
	const disabled = frontmatter?.match(/^disabled:\s*(.*?)\s*$/m)?.[1];
	return {
		name: field("name"),
		description: field("description"),
		enabled:
			enabled && !/^["']/.test(enabled) && /^false$/i.test(enabled)
				? false
				: undefined,
		disabled:
			disabled && !/^["']/.test(disabled) && /^true$/i.test(disabled)
				? true
				: undefined,
	};
}
