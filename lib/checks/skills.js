import {
	existsSync,
	readdirSync,
	readFileSync,
	realpathSync,
	statSync,
} from "node:fs";
import { basename, join } from "node:path";
import { parseJson } from "../json.js";
import { configFilePaths, dirsUp, expandHome, findGitRoot } from "../paths.js";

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
 * @property {string[]} [clis] - CLI ids that discover the colliding copies
 * @property {string[]} [ambiguousClis] - consumers with multiple effective copies and no verified precedence
 * @property {{ paths: string[], clis: string[] }[]} [copies] - physical copies with every discovered alias and consumer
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
	/** @type {(Skill & { content: string, realPath: string })[]} */
	const found = [];
	/** @type {SkillFinding[]} */
	const findings = [];
	for (const cli of clis) {
		const config = cli.skills;
		if (!config) continue;
		const disabled = disabledSkills(config, cwd, homeDir);
		const namePattern = config.namePattern
			? new RegExp(config.namePattern)
			: null;
		const seenPaths = new Set();
		for (const location of config.locations) {
			for (const root of skillRoots(location, cwd, homeDir)) {
				for (const { path, fallbackName, rootMarkdown } of skillManifests(
					root,
					location,
					config,
					findings,
				)) {
					let realPath;
					let content;
					try {
						realPath = realpathSync(path);
						if (seenPaths.has(realPath)) continue;
						seenPaths.add(realPath);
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
					if (
						metadata.type &&
						config.types &&
						!config.types.includes(metadata.type)
					)
						continue;
					const metadataFallback =
						rootMarkdown && config.rootMarkdownMetadataFallback;
					const name =
						config.nameSource === "directory"
							? fallbackName
							: (metadata.name ??
								(metadataFallback || config.nameFallback === "directory"
									? fallbackName
									: null));
					const missingDescription =
						config.requireDescription &&
						!metadata.description &&
						!metadataFallback;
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
					if (
						(namePattern && !namePattern.test(name)) ||
						(config.nameMatchesDirectory && name !== fallbackName)
					) {
						findings.push({
							check: "skills",
							kind: "invalid-manifest",
							name,
							evidence: [{ path }],
							message: `${path} has a skill name the CLI does not accept`,
							suggestedFix: `Use a valid name matching the skill directory "${fallbackName}".`,
						});
						continue;
					}
					if (disabled.has(name)) continue;
					found.push({
						cli: cli.id,
						name,
						scope: location.scope,
						path,
						content,
						realPath,
					});
				}
			}
		}
	}

	const effective = effectiveSkills(found, clis);
	/** @type {Map<string, (Skill & { content: string, realPath: string })[]>} */
	const byName = new Map();
	for (const skill of effective) {
		const entries = byName.get(skill.name) ?? [];
		entries.push(skill);
		byName.set(skill.name, entries);
	}
	for (const [name, entries] of byName) {
		const physical = new Map();
		for (const skill of entries) {
			const copy = physical.get(skill.realPath) ?? {
				skill,
				paths: new Set(),
				clis: new Set(),
			};
			copy.paths.add(skill.path);
			copy.clis.add(skill.cli);
			physical.set(skill.realPath, copy);
		}
		const copies = [...physical.values()].map(({ skill, paths, clis }) => ({
			skill,
			paths: [...paths].sort(),
			clis: [...clis].sort(),
		}));
		const unique = copies.map(({ skill }) => skill);
		if (unique.length < 2) continue;
		const differs = new Set(unique.map((skill) => skill.content)).size > 1;
		const consumerClis = [...new Set(entries.map((skill) => skill.cli))].sort();
		const ambiguousClis = consumerClis.filter(
			(cli) =>
				new Set(
					entries
						.filter((skill) => skill.cli === cli)
						.map((skill) => skill.realPath),
				).size > 1,
		);
		findings.push({
			check: "skills",
			kind: "collision",
			name,
			clis: consumerClis,
			ambiguousClis,
			copies: copies.map(({ paths, clis }) => ({ paths, clis })),
			evidence: unique.map(({ path }) => ({ path })),
			message: `Skill "${name}" is discovered at ${unique.length} physical paths${differs ? " with different manifests" : ""} by ${consumerClis.join(", ")}${ambiguousClis.length > 0 ? `; no verified winner for ${ambiguousClis.join(", ")}` : ""}: ${unique.map(({ path }) => path).join(", ")}`,
			suggestedFix:
				ambiguousClis.length > 0
					? `Choose one canonical "${name}" skill for ${ambiguousClis.join(", ")}, or verify and declare which copy each CLI selects.`
					: `Keep "${name}" synchronized across ${consumerClis.join(", ")}, or rename intentional variants.`,
		});
	}

	return {
		skills: effective.map(({ content: _, realPath: __, ...skill }) => skill),
		findings,
	};
}

/**
 * @param {(Skill & { content: string, realPath: string })[]} found
 * @param {import("../data/clis.js").CliEntry[]} clis
 */
function effectiveSkills(found, clis) {
	const configs = new Map(clis.map((cli) => [cli.id, cli.skills]));
	/** @type {(Skill & { content: string, realPath: string })[]} */
	const effective = [];
	const positions = new Map();
	for (const skill of found) {
		const config = configs.get(skill.cli);
		const collision = config?.collision;
		if (!collision) {
			effective.push(skill);
			continue;
		}
		const name = config?.caseInsensitiveNames
			? skill.name.toLowerCase()
			: skill.name;
		const key = `${skill.cli}\0${name}`;
		const position = positions.get(key);
		if (position === undefined) {
			positions.set(key, effective.length);
			effective.push(skill);
		} else if (collision === "last-wins") {
			effective[position] = skill;
		}
	}
	return effective;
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
 * @returns {{ path: string, fallbackName: string, rootMarkdown: boolean }[]}
 */
function skillManifests(
	root,
	location,
	config,
	findings,
	includeRootMarkdown = true,
	depth = 0,
	visited = new Set(),
) {
	if (!existsSync(root)) return [];
	let entries;
	try {
		if (location.recursive) {
			const resolved = realpathSync(root);
			if (visited.has(resolved)) return [];
			visited.add(resolved);
		}
		entries = readdirSync(root, { withFileTypes: true }).sort((a, b) =>
			a.name.localeCompare(b.name),
		);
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

	const filenames = config.manifestFilenames ?? ["SKILL.md"];
	const manifest = filenames
		.map((filename) => join(root, filename))
		.find(existsSync);
	const manifests = manifest
		? [{ path: manifest, fallbackName: basename(root), rootMarkdown: false }]
		: [];
	if (manifest && !config.nestedManifests) return manifests;

	const directorySkills = config.directoryShadowsRootMarkdown
		? new Set(
				entries
					.filter((entry) =>
						filenames.some((filename) =>
							existsSync(join(root, entry.name, filename)),
						),
					)
					.map((entry) => entry.name),
			)
		: new Set();

	const rootManifests =
		includeRootMarkdown && location.rootMarkdown
			? entries
					.filter(
						(entry) =>
							entry.name.endsWith(".md") &&
							!directorySkills.has(basename(entry.name, ".md")) &&
							isFile(join(root, entry.name)),
					)
					.map((entry) => ({
						path: join(root, entry.name),
						fallbackName: basename(entry.name, ".md"),
						rootMarkdown: true,
					}))
			: [];
	for (const entry of entries) {
		if (config.ignoreHidden && entry.name.startsWith(".")) continue;
		if (config.ignoreDirectories?.includes(entry.name)) continue;
		const dir = join(root, entry.name);
		if (!isDirectory(dir)) continue;
		if (location.recursive) {
			if (config.maxDepth === undefined || depth < config.maxDepth)
				manifests.push(
					...skillManifests(
						dir,
						location,
						config,
						findings,
						false,
						depth + 1,
						visited,
					),
				);
			continue;
		}
		const path = filenames
			.map((filename) => join(dir, filename))
			.find(existsSync);
		if (path)
			manifests.push({ path, fallbackName: entry.name, rootMarkdown: false });
	}
	return config.directoryShadowsRootMarkdown
		? [...manifests, ...rootManifests]
		: [...rootManifests, ...manifests];
}

/**
 * @param {import("../data/clis.js").SkillsConfig} config
 * @param {string} cwd
 * @param {string} homeDir
 */
function disabledSkills(config, cwd, homeDir) {
	const names = new Set();
	for (const location of config.disabledLocations ?? []) {
		for (const path of configFilePaths(location, cwd, homeDir)) {
			if (!existsSync(path)) continue;
			try {
				const parsed = parseJson(readFileSync(path, "utf8"));
				const configured = parsed?.[location.key];
				if (!Array.isArray(configured)) continue;
				for (const name of configured) {
					if (typeof name === "string") names.add(name);
				}
			} catch {}
		}
	}
	return names;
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
		type: field("type"),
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
