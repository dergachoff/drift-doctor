import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { dirsUp, expandHome, findGitRoot } from "../paths.js";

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
	const deterministicCollisions = new Set(
		clis.filter((cli) => cli.skills?.collision).map((cli) => cli.id),
	);
	/** @type {(Skill & { content: string })[]} */
	const found = [];
	/** @type {SkillFinding[]} */
	const findings = [];
	for (const cli of clis) {
		const config = cli.skills;
		if (!config) continue;
		for (const location of config.locations) {
			for (const root of skillRoots(location, cwd, homeDir)) {
				for (const { path, fallbackName } of skillManifests(
					root,
					location,
					config,
					findings,
				)) {
					let content;
					try {
						content = readFileSync(path, "utf8");
					} catch (error) {
						findings.push({
							check: "skills",
							kind: "unreadable-manifest",
							name: fallbackName,
							evidence: [{ path }],
							message: `${path} cannot be read: ${error instanceof Error ? error.message : String(error)}`,
							suggestedFix: `Fix the path or permissions for ${path}.`,
						});
						continue;
					}
					const metadata = skillMetadata(content);
					if (
						config.manifestEnabled &&
						(metadata.enabled === false || metadata.disabled === true)
					)
						continue;
					const name =
						config.nameSource === "directory"
							? fallbackName
							: (metadata.name ??
								(config.nameFallback === "directory" ? fallbackName : null));
					const missingDescription =
						config.requireDescription && !metadata.description;
					if (!name || missingDescription) {
						const missing = name ? "description" : "name";
						findings.push({
							check: "skills",
							kind: "invalid-manifest",
							name: fallbackName,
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
		if (entries.every((skill) => deterministicCollisions.has(skill.cli)))
			continue;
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
	if (location.root === "git-root")
		return [join(findGitRoot(cwd) ?? cwd, location.path)];
	const dirs = location.walkUp ? dirsUp(cwd, "git-root") : [cwd];
	return dirs.map((dir) => join(dir, location.path));
}

/**
 * @param {string} root
 * @param {import("../data/clis.js").SkillLocation} location
 * @param {import("../data/clis.js").SkillsConfig} config
 * @param {SkillFinding[]} findings
 * @param {boolean} [includeRootMarkdown]
 * @returns {{ path: string, fallbackName: string }[]}
 */
function skillManifests(
	root,
	location,
	config,
	findings,
	includeRootMarkdown = true,
) {
	if (!existsSync(root)) return [];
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
		return [];
	}

	const manifest = join(root, "SKILL.md");
	if (existsSync(manifest))
		return [{ path: manifest, fallbackName: basename(root) }];

	const manifests =
		includeRootMarkdown && location.rootMarkdown
			? entries
					.filter(
						(entry) =>
							entry.name.endsWith(".md") && isFile(join(root, entry.name)),
					)
					.map((entry) => ({
						path: join(root, entry.name),
						fallbackName: basename(root),
					}))
			: [];
	for (const entry of entries) {
		if (config.ignoreHidden && entry.name.startsWith(".")) continue;
		if (config.ignoreDirectories?.includes(entry.name)) continue;
		const dir = join(root, entry.name);
		if (!isDirectory(dir)) continue;
		if (location.recursive) {
			manifests.push(...skillManifests(dir, location, config, findings, false));
			continue;
		}
		const path = join(dir, "SKILL.md");
		if (existsSync(path)) manifests.push({ path, fallbackName: entry.name });
	}
	return manifests;
}

/** @param {string} path */
function isDirectory(path) {
	try {
		return statSync(path).isDirectory();
	} catch {
		return false;
	}
}

/** @param {string} path */
function isFile(path) {
	try {
		return statSync(path).isFile();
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
