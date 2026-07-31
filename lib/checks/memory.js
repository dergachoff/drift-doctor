import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { expandHome, findOnPath } from "../paths.js";

/** @typedef {"configured" | "not-configured" | "not-applicable" | "unknown"} ConfigState */

/**
 * @typedef {object} MemoryRepository
 * @property {string} cli
 * @property {"project" | "user"} scope
 * @property {string} path
 * @property {"hosted" | "local" | "unknown"} backend
 * @property {boolean} active
 * @property {boolean} gitBacked
 * @property {ConfigState} origin
 * @property {ConfigState} mirror
 * @property {"present" | "missing"} preCommit
 * @property {"present" | "missing"} postCommit
 */

/**
 * @typedef {object} MemoryFinding
 * @property {"memory"} check
 * @property {"not-git-backed" | "metadata-unavailable" | "missing-origin" | "missing-pre-commit" | "missing-mirror-hook"} kind
 * @property {string} cli
 * @property {string} path
 * @property {{ path: string }[]} evidence
 * @property {string} message
 * @property {string} suggestedFix
 */

/**
 * Inventories Git provenance without reading memory content, remote values,
 * filenames, working-tree state, or commit history.
 *
 * @param {object} opts
 * @param {string} opts.cwd
 * @param {string} opts.homeDir
 * @param {string} opts.pathEnv
 * @param {Record<string, string | undefined>} opts.env
 * @param {import("../data/clis.js").CliEntry[]} opts.clis
 * @param {NodeJS.Platform} [opts.platform]
 * @param {(gitPath: string, repoPath: string) => string[] | null} [opts.readConfigNames]
 * @returns {{ repositories: MemoryRepository[], findings: MemoryFinding[] }}
 */
export function inspectMemory({
	cwd,
	homeDir,
	pathEnv,
	env,
	clis,
	platform = process.platform,
	readConfigNames = readGitConfigNames,
}) {
	const gitPath = findOnPath("git", pathEnv);
	/** @type {MemoryRepository[]} */
	const repositories = [];
	/** @type {MemoryFinding[]} */
	const findings = [];

	for (const cli of clis) {
		const memory = cli.memory;
		if (!memory) continue;
		const activeValue = memory.activeEnv
			.map((name) => env[name]?.trim())
			.find(Boolean);
		const activePath = activeValue ? resolve(cwd, activeValue) : null;
		/** @type {{ path: string, scope: "project" | "user", backend: "hosted" | "local" | "unknown" }[]} */
		const candidates = memory.roots
			.filter((root) => !root.platforms || root.platforms.includes(platform))
			.flatMap((root) => {
				const configuredRoot =
					root.env && env[root.env] !== undefined
						? resolve(cwd, env[root.env] ?? "", root.envSuffix ?? "")
						: expandHome(root.path, homeDir);
				return memoryDirectories(configuredRoot, memory.childPath).map(
					(path) => ({ path, scope: root.scope, backend: root.backend }),
				);
			});
		if (
			activePath &&
			!candidates.some(({ path }) => samePath(path, activePath))
		) {
			candidates.push({ path: activePath, scope: "user", backend: "unknown" });
		}

		const seen = new Set();
		for (const candidate of candidates) {
			const identity = pathIdentity(candidate.path);
			if (seen.has(identity)) continue;
			seen.add(identity);
			const gitDir = join(candidate.path, ".git");
			const gitBacked = existsSync(gitDir);
			const preCommitPath = join(gitDir, "hooks", "pre-commit");
			const postCommitPath = join(gitDir, "hooks", "post-commit");
			const configNames =
				gitBacked && gitPath ? readConfigNames(gitPath, candidate.path) : null;
			const names = configNames
				? new Set(configNames.map((name) => name.toLowerCase()))
				: null;
			const origin =
				candidate.backend === "local"
					? /** @type {const} */ ("not-applicable")
					: names === null
						? /** @type {const} */ ("unknown")
						: names.has("remote.origin.url")
							? /** @type {const} */ ("configured")
							: /** @type {const} */ ("not-configured");
			const mirror =
				names === null
					? /** @type {const} */ ("unknown")
					: names.has("letta.memoryrepository.url")
						? /** @type {const} */ ("configured")
						: /** @type {const} */ ("not-configured");
			const repository = {
				cli: cli.id,
				scope: candidate.scope,
				path: candidate.path,
				backend: candidate.backend,
				active: activePath !== null && samePath(candidate.path, activePath),
				gitBacked,
				origin,
				mirror,
				preCommit: existsSync(preCommitPath)
					? /** @type {const} */ ("present")
					: /** @type {const} */ ("missing"),
				postCommit: existsSync(postCommitPath)
					? /** @type {const} */ ("present")
					: /** @type {const} */ ("missing"),
			};
			repositories.push(repository);

			if (!gitBacked) {
				findings.push(
					finding(cli.id, "not-git-backed", candidate.path, candidate.path),
				);
				continue;
			}
			if (names === null) {
				findings.push(
					finding(cli.id, "metadata-unavailable", candidate.path, gitDir),
				);
				continue;
			}
			if (candidate.backend === "hosted" && origin === "not-configured") {
				findings.push(
					finding(
						cli.id,
						"missing-origin",
						candidate.path,
						join(gitDir, "config"),
					),
				);
			}
			if (repository.preCommit === "missing") {
				findings.push(
					finding(cli.id, "missing-pre-commit", candidate.path, preCommitPath),
				);
			}
			if (mirror === "configured" && repository.postCommit === "missing") {
				findings.push(
					finding(
						cli.id,
						"missing-mirror-hook",
						candidate.path,
						postCommitPath,
					),
				);
			}
		}
	}

	return { repositories, findings };
}

/** @param {string} root @param {string} childPath */
function memoryDirectories(root, childPath) {
	try {
		return readdirSync(root, { withFileTypes: true })
			.filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
			.map((entry) => join(root, entry.name, childPath))
			.filter(existsSync)
			.sort();
	} catch {
		return [];
	}
}

/** @param {string} left @param {string} right */
function samePath(left, right) {
	return pathIdentity(left) === pathIdentity(right);
}

/** @param {string} path */
function pathIdentity(path) {
	try {
		return realpathSync(path);
	} catch {
		return resolve(path);
	}
}

/**
 * @param {string} gitPath
 * @param {string} repoPath
 * @returns {string[] | null}
 */
export function readGitConfigNames(gitPath, repoPath) {
	const result = spawnSync(
		gitPath,
		["-C", repoPath, "config", "--local", "--name-only", "--list"],
		{
			encoding: "utf8",
			timeout: 2_000,
			windowsHide: true,
			maxBuffer: 256 * 1024,
		},
	);
	if (result.error || result.status !== 0) return null;
	return result.stdout.split(/\r?\n/).filter(Boolean);
}

/** @param {string} cli @param {MemoryFinding["kind"]} kind @param {string} path @param {string} evidencePath */
function finding(cli, kind, path, evidencePath) {
	const details = {
		"not-git-backed": {
			message: `${path}: memory directory is not Git-backed.`,
			suggestedFix: `Let ${cli} initialize or migrate this memory directory, then rerun drift-doctor.`,
		},
		"metadata-unavailable": {
			message: `${path}: local Git provenance metadata could not be checked.`,
			suggestedFix:
				"Make Git discoverable and the repository readable, then rerun drift-doctor.",
		},
		"missing-origin": {
			message: `${path}: hosted memory has no origin remote configured.`,
			suggestedFix: `Start ${cli} for this agent so it can restore the canonical memory origin, then rerun drift-doctor.`,
		},
		"missing-pre-commit": {
			message: `${path}: memory frontmatter validation hook is missing.`,
			suggestedFix: `Start ${cli} for this agent so it can reinstall the memory hooks, then rerun drift-doctor.`,
		},
		"missing-mirror-hook": {
			message: `${path}: a memory mirror is configured but its post-commit hook is missing.`,
			suggestedFix: `Reapply this agent's memory-repository setting in ${cli}, then rerun drift-doctor.`,
		},
	}[kind];
	return {
		check: /** @type {const} */ ("memory"),
		kind,
		cli,
		path,
		evidence: [{ path: evidencePath }],
		...details,
	};
}
