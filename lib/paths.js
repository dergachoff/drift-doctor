import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * @param {string} dir
 * @param {string} homeDir
 * @returns {string}
 */
export function expandHome(dir, homeDir) {
	return dir.startsWith("~/") ? join(homeDir, dir.slice(2)) : dir;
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
 * Directories from cwd upward, nearest first. "git-root" stops at the repo
 * root (falls back to the filesystem root outside a repo), "fs-root" walks
 * the whole ancestry.
 *
 * @param {string} cwd
 * @param {"git-root" | "fs-root"} limit
 * @returns {string[]}
 */
export function dirsUp(cwd, limit) {
	const stop = limit === "git-root" ? findGitRoot(cwd) : null;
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
