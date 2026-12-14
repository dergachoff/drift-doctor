import {
	existsSync,
	lstatSync,
	readdirSync,
	readFileSync,
	statSync,
} from "node:fs";
import { basename, extname, join, relative } from "node:path";
import { dirsUp, expandHome, fileIdentity, findGitRoot } from "../paths.js";
import { parseYamlSection } from "../yaml.js";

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
 * @property {{bytes:number,limit:number}} [overBudget]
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
				? resolveProject(cli, rule, cwd, homeDir)
				: resolveUser(cli, rule, homeDir);
			const existing = byCliScope.get(`${resolved.cli}\0${resolved.scope}`);
			if (existing) {
				const byPath = new Map(existing.files.map((file) => [file.path, file]));
				for (const file of resolved.files) {
					const duplicate = byPath.get(file.path);
					if (!duplicate) {
						existing.files.push(file);
						byPath.set(file.path, file);
					} else if (!duplicate.loads && file.loads)
						Object.assign(duplicate, file);
				}
			} else byCliScope.set(`${resolved.cli}\0${resolved.scope}`, resolved);
		}
	}
	return [...byCliScope.values()];
}

/**
 * @param {string} path
 * @param {import("../data/clis.js").RuleLocation} rule
 */
export function ruleFileExists(path, rule) {
	if (!existsSync(path) || (rule.skipEmpty && statSync(path).size === 0))
		return false;
	if (!rule.section && !rule.activation) return true;
	try {
		const content = readFileSync(path, "utf8");
		if (rule.section) {
			const value = parseYamlSection(content, rule.section)[rule.section];
			return Array.isArray(value)
				? value.length > 0
				: Boolean(
						value && typeof value === "object"
							? Object.keys(value).length
							: value,
					);
		}
		return rule.activation ? isActivatedRule(content, rule.activation) : false;
	} catch {
		return false;
	}
}

/**
 * @param {string} content
 * @param {NonNullable<import("../data/clis.js").RuleLocation["activation"]>} activation
 */
function isActivatedRule(content, activation) {
	const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
	const frontmatter = match?.[1] ?? "";
	const markdown = match ? content.slice(match[0].length) : content;
	if (!markdown.trim()) return false;
	/** @param {string} key */
	const field = (key) => parseYamlSection(frontmatter, key)[key];
	if (activation === "cursor-always-apply")
		return field("alwaysApply") === true;
	if (activation === "windsurf-always-on")
		return field("trigger") === "always_on";
	if (field("invokable") === true) return false;
	const alwaysApply = field("alwaysApply");
	return (
		alwaysApply === true ||
		(alwaysApply === undefined && !field("globs") && !field("regex"))
	);
}

/**
 * @param {import("../data/clis.js").CliEntry} cli
 * @param {import("../data/clis.js").RuleLocation} rule
 * @param {string} cwd
 * @param {string} homeDir
 * @returns {CliResolution}
 */
function resolveProject(cli, rule, cwd, homeDir) {
	const walkUp = rule.walkUp;
	if (!walkUp)
		throw new Error("resolveProject called for a rule without walkUp");
	const searchedDirs = projectRuleDirs(cwd, homeDir, walkUp);
	const byDir = searchedDirs.map((dir) => ({
		dir,
		files: ruleCandidates(dir, {
			...rule,
			filenames: ruleFilenames(rule, dir, homeDir),
		}),
	}));
	const found = byDir.flatMap(({ dir, files }) =>
		files.map((file) => ({ ...file, dir })),
	);

	/** @type {ResolvedFile[]} */
	const files = [];
	if (rule.coLoad) {
		const primary =
			rule.fallbackFilenames &&
			found.find((file) => rule.filenames.includes(file.filename));
		for (const { files: present } of byDir.slice().reverse()) {
			for (const file of present) {
				const masked =
					primary && rule.fallbackFilenames?.includes(file.filename);
				files.push({
					path: file.path,
					loads: !masked,
					reason: masked
						? `fallback suppressed by ${primary.path}`
						: walkUp.mode === "cwd"
							? "working directory"
							: walkUp.mode === "root"
								? "project root"
								: "walk-up, all levels combined",
				});
			}
		}
	} else if (walkUp.mode === "filename-major") {
		const filename = rule.filenames.find((name) =>
			byDir.some(({ files: present }) =>
				present.some((file) => file.filename === name),
			),
		);
		for (const { files: present } of byDir) {
			for (const file of present) {
				const loads = file.filename === filename;
				files.push({
					path: file.path,
					loads,
					reason: loads
						? "walk-up, first available filename at every level"
						: present.some((f) => f.filename === filename)
							? `masked by ${filename} in the same directory`
							: `masked because ${filename} exists at another searched level`,
				});
			}
		}
	} else if (walkUp.mode === "concatenate") {
		for (const { files: present } of byDir.slice().reverse()) {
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
	if (rule.projectBudget) {
		const bytes = files.reduce(
			(sum, file) =>
				sum +
				(file.loads
					? (statSync(file.path, { throwIfNoEntry: false })?.size ?? 0)
					: 0),
			0,
		);
		if (bytes > rule.projectBudget.bytes)
			return {
				cli: cli.id,
				scope: rule.scope,
				files,
				overBudget: { bytes, limit: rule.projectBudget.bytes },
			};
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
	const present = ruleCandidates(dir, rule);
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

/**
 * @param {string} dir
 * @param {import("../data/clis.js").RuleLocation} rule
 */
function ruleCandidates(dir, rule) {
	if (!rule.directory) {
		return uniqueCandidates(
			rule.filenames
				.map((filename) => ({ filename, path: join(dir, filename) }))
				.filter(({ path }) => ruleFileExists(path, rule)),
		);
	}
	const extensions = new Set(rule.extensions ?? []);
	return uniqueCandidates(
		rule.filenames.flatMap((filename) => {
			const path = join(dir, filename);
			try {
				if (rule.acceptFile && statSync(path).isFile())
					return [{ filename, path }];
				return readdirSync(path, {
					encoding: "utf8",
					recursive: rule.recursive,
				})
					.filter((name) => {
						const candidate = join(path, name);
						const stat = lstatSync(candidate);
						return (
							(stat.isFile() || stat.isSymbolicLink()) &&
							(extensions.size === 0 ||
								extensions.has(extname(name).toLowerCase())) &&
							ruleFileExists(candidate, rule)
						);
					})
					.map((name) => ({
						filename: join(filename, name),
						path: join(path, name),
					}))
					.sort((a, b) => a.path.localeCompare(b.path));
			} catch {
				return [];
			}
		}),
	);
}

/** @param {{ filename: string, path: string }[]} candidates */
function uniqueCandidates(candidates) {
	const seen = new Set();
	return candidates.filter(({ path }) => {
		const key = fileIdentity(path);
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
}

/**
 * @param {import("../data/clis.js").RuleLocation} rule
 * @param {string} dir
 * @param {string} homeDir
 */
export function ruleFilenames(rule, dir, homeDir) {
	if (!rule.fallbackFilenames) return rule.filenames;
	const names = [...rule.filenames, ...rule.fallbackFilenames];
	// Nested config files at the home level belong to the user scope.
	return dir === homeDir ? names.filter((name) => !name.includes("/")) : names;
}

/** @param {string} cwd @param {string} homeDir @param {import("../data/clis.js").WalkUp} walk */
export function projectRuleDirs(cwd, homeDir, walk) {
	if (walk.mode === "cwd") return [cwd];
	if (walk.limit === "workspace-home") {
		const repo = findGitRoot(cwd);
		const all = dirsUp(cwd, "fs-root");
		const home = all.findIndex((dir) => relative(dir, homeDir) === "");
		const root = repo ? all.indexOf(repo) : -1;
		const end = repo
			? home >= root
				? home
				: root + 1
			: home >= 0
				? home + 1
				: all.length - 1;
		return all.slice(0, end).filter((dir) => !basename(dir).startsWith("."));
	}
	const dirs = dirsUp(cwd, walk.limit === "unknown" ? "git-root" : walk.limit);
	if (walk.mode !== "root") return dirs;
	return walk.limit === "fs-root" || walk.limit === "git-parent"
		? dirs.slice(-1)
		: [findGitRoot(cwd) ?? cwd];
}
