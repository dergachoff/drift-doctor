import { existsSync, lstatSync, readdirSync } from "node:fs";
import { delimiter, dirname, extname, join } from "node:path";

/**
 * @param {string} dir
 * @param {string} homeDir
 * @returns {string}
 */
export function expandHome(dir, homeDir) {
	return dir === "~"
		? homeDir
		: dir.startsWith("~/") || dir.startsWith("~\\")
			? join(homeDir, dir.slice(2))
			: dir;
}

/**
 * @param {string} cwd
 * @returns {string | null} directory containing .git, or null outside any repo
 */
export function findGitRoot(cwd) {
	let dir = cwd;
	for (;;) {
		if (existsSync(join(dir, ".git"))) return dir;
		const parent = dirname(dir);
		if (parent === dir) return null;
		dir = parent;
	}
}

/**
 * @param {{ scope: "project" | "user", path: string, root?: "git-root" | "cwd" }} location
 * @param {string} cwd
 * @param {string} homeDir
 */
export function configLocationPath(location, cwd, homeDir) {
	if (location.scope === "user" || location.path.startsWith("~/"))
		return expandHome(location.path, homeDir);
	return join(
		location.root === "git-root" ? (findGitRoot(cwd) ?? cwd) : cwd,
		location.path,
	);
}

/**
 * @param {{ scope: "project" | "user", path: string, root?: "git-root" | "cwd", walkUp?: boolean | "bounded" | "nearest-directory", directory?: boolean, extensions?: string[], childrenPath?: string, pathTemplate?: "cwd-slug" }} location
 * @param {string} cwd
 * @param {string} homeDir
 */
export function configFilePaths(location, cwd, homeDir) {
	const relativePath = renderedPath(location.path, location.pathTemplate, cwd);
	if (relativePath === null) return [];
	const resolvedLocation = { ...location, path: relativePath };
	if (location.scope !== "project" || !location.walkUp)
		return configPathsAt(
			location,
			configLocationPath(resolvedLocation, cwd, homeDir),
		);
	const dirs =
		location.walkUp === "bounded" || location.walkUp === "nearest-directory"
			? findGitRoot(cwd)
				? dirsUp(cwd, "git-root")
				: [cwd]
			: dirsUp(cwd, "git-root");
	const paths = dirs.map((dir) => join(dir, relativePath));
	if (location.walkUp === "nearest-directory") {
		const nearest = paths.find((path) => existsSync(dirname(path)));
		return nearest ? configPathsAt(location, nearest) : [];
	}
	return paths.flatMap((path) => configPathsAt(location, path));
}

/** @param {string} path @param {"cwd-slug" | undefined} template @param {string} cwd */
function renderedPath(path, template, cwd) {
	if (template !== "cwd-slug") return path;
	const slug = asciiSlug(cwd);
	return slug ? path.replace("{cwd-slug}", slug) : null;
}

/** @param {string} value @returns {string | null} */
function asciiSlug(value) {
	if (Buffer.byteLength(value) !== value.length) return null;
	return value
		.replaceAll("&", " and ")
		.replace(/([A-Z]{2,})(\d+)/g, "$1 $2")
		.replace(/([a-z\d]+)([A-Z]{2,})/g, "$1 $2")
		.replace(/([a-z\d])([A-Z])/g, "$1 $2")
		.replace(/([A-Z]+)([A-Z][a-rt-z\d]+)/g, "$1 $2")
		.toLowerCase()
		.replace(/([a-z\d]+)'([ts])(\s|$)/g, "$1$2$3")
		.replace(/[^a-z\d]+/g, "-")
		.replace(/^-|-$/g, "");
}

/**
 * @param {{ directory?: boolean, extensions?: string[], childrenPath?: string }} location
 * @param {string} path
 */
function configPathsAt(location, path) {
	const { childrenPath } = location;
	if (childrenPath) {
		if (!existsSync(path)) return [];
		try {
			return readdirSync(path, { withFileTypes: true })
				.filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
				.map((entry) => join(path, entry.name, childrenPath))
				.filter(existsSync)
				.sort();
		} catch {
			return [];
		}
	}
	if (!location.directory || !existsSync(path)) return [path];
	const extensions = new Set(location.extensions ?? [".json"]);
	try {
		return readdirSync(path, { withFileTypes: true })
			.filter(
				(entry) =>
					(entry.isFile() || entry.isSymbolicLink()) &&
					extensions.has(extname(entry.name).toLowerCase()),
			)
			.map(({ name }) => join(path, name))
			.sort();
	} catch {
		return [path];
	}
}

/** @param {string} path */
export function fileIdentity(path) {
	const stat = lstatSync(path, { throwIfNoEntry: false });
	return stat && stat.ino !== 0
		? `${path.toLowerCase()}:${stat.dev}:${stat.ino}`
		: path;
}

/**
 * Directories from cwd upward, nearest first. "git-root" stops at the repo
 * root, "git-parent" includes its parent, and "fs-root" walks the whole
 * ancestry. Git limits fall back to the filesystem root outside a repo.
 *
 * @param {string} cwd
 * @param {"git-root" | "git-parent" | "fs-root"} limit
 * @returns {string[]}
 */
export function dirsUp(cwd, limit) {
	const gitRoot = limit === "fs-root" ? null : findGitRoot(cwd);
	const stop =
		limit === "git-root"
			? gitRoot
			: limit === "git-parent" && gitRoot
				? dirname(gitRoot)
				: null;
	const dirs = [];
	let dir = cwd;
	for (;;) {
		dirs.push(dir);
		if (dir === stop) break;
		const parent = dirname(dir);
		if (parent === dir) break;
		dir = parent;
	}
	return dirs;
}

/**
 * @param {string} cmd
 * @param {string} pathEnv
 * @returns {string | null}
 */
export function findOnPath(cmd, pathEnv) {
	const exts =
		process.platform === "win32" ? ["", ".exe", ".cmd", ".bat"] : [""];
	for (const dir of pathEnv.split(delimiter)) {
		if (!dir) continue;
		for (const ext of exts) {
			const path = join(dir, cmd + ext);
			if (existsSync(path)) return path;
		}
	}
	return null;
}

/**
 * @param {string} cmd
 * @param {string} pathEnv
 * @returns {boolean}
 */
export function onPath(cmd, pathEnv) {
	return findOnPath(cmd, pathEnv) !== null;
}

/**
 * @param {string} cmd
 * @returns {boolean}
 */
export function isPathLike(cmd) {
	return cmd.includes("/") || cmd.includes("\\") || cmd.startsWith("~");
}
