import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const LOCKS = /** @type {const} */ ([
	{
		scope: "project",
		filename: "skills-lock.json",
		version: 1,
		hashKey: "computedHash",
		hashLength: 64,
		mode: "content",
	},
	{
		scope: "user",
		filename: ".skill-lock.json",
		version: 3,
		hashKey: "skillFolderHash",
		hashLength: 40,
		mode: "presence",
	},
]);

/**
 * @typedef {object} SkillLockFinding
 * @property {"skill-locks"} check
 * @property {"parse-error" | "unreadable-lock" | "unsupported-version" | "invalid-entry" | "missing-skill" | "modified-skill" | "unreadable-skill"} kind
 * @property {string} name
 * @property {import("../evidence.js").Evidence[]} evidence
 * @property {string} message
 * @property {string} suggestedFix
 */

/**
 * @typedef {object} SkillLockInspection
 * @property {"project" | "user"} scope
 * @property {string} path
 * @property {"checked" | "invalid" | "unsupported"} state
 * @property {number | null} version
 * @property {number} entries
 * @property {"content" | "presence"} comparison
 */

/**
 * @typedef {object} SkillLockRecord
 * @property {"project" | "user"} scope
 * @property {string} path
 * @property {1 | 3} version
 * @property {Record<string, unknown>} skills
 */

/**
 * @param {object} opts
 * @param {string} opts.cwd
 * @param {string} opts.homeDir
 * @param {Record<string, string | undefined>} [opts.env]
 * @returns {{ locks: SkillLockInspection[], findings: SkillLockFinding[], records: SkillLockRecord[] }}
 */
export function inspectSkillLocks({ cwd, homeDir, env = process.env }) {
	/** @type {SkillLockInspection[]} */
	const locks = [];
	/** @type {SkillLockFinding[]} */
	const findings = [];
	/** @type {SkillLockRecord[]} */
	const records = [];
	for (const spec of LOCKS) {
		const path =
			spec.scope === "project"
				? join(cwd, spec.filename)
				: env.XDG_STATE_HOME
					? join(env.XDG_STATE_HOME, "skills", spec.filename)
					: join(homeDir, ".agents", spec.filename);
		if (!existsSync(path)) continue;
		/**
		 * @param {SkillLockInspection["state"]} state
		 * @param {number | null} [version]
		 * @param {number} [entries]
		 */
		const record = (state, version = null, entries = 0) =>
			locks.push({
				scope: spec.scope,
				path,
				state,
				version,
				entries,
				comparison: spec.mode,
			});
		let content;
		try {
			content = readFileSync(path, "utf8");
		} catch (error) {
			record("invalid");
			findings.push({
				check: "skill-locks",
				kind: "unreadable-lock",
				name: spec.filename,
				evidence: [{ path }],
				message: `${path} cannot be read: ${error instanceof Error ? error.message : String(error)}`,
				suggestedFix: `Fix the path or permissions for ${path}.`,
			});
			continue;
		}
		let parsed;
		try {
			parsed = JSON.parse(content);
		} catch (error) {
			record("invalid");
			findings.push({
				check: "skill-locks",
				kind: "parse-error",
				name: spec.filename,
				evidence: [{ path }],
				message: `${path} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
				suggestedFix: `Repair ${path} or regenerate it with the skills CLI.`,
			});
			continue;
		}
		const version =
			isObject(parsed) && Number.isInteger(parsed.version)
				? /** @type {number} */ (parsed.version)
				: null;
		if (version !== spec.version) {
			record("unsupported", version);
			findings.push({
				check: "skill-locks",
				kind: "unsupported-version",
				name: spec.filename,
				evidence: [{ path }],
				message: `${path} uses ${version === null ? "an invalid" : `version ${version} of the`} skill-lock schema; drift-doctor verifies version ${spec.version}.`,
				suggestedFix:
					"Update drift-doctor before trusting this lock, or regenerate it with a supported skills CLI version.",
			});
			continue;
		}
		const skills = isObject(parsed.skills) ? parsed.skills : null;
		if (!skills) {
			record("invalid", version);
			findings.push(invalidEntry("skills", path));
			continue;
		}
		const entries = Object.entries(skills);
		record("checked", version, entries.length);
		records.push({
			scope: spec.scope,
			path,
			version: spec.version,
			skills,
		});
		const root = join(
			spec.scope === "project" ? cwd : homeDir,
			".agents",
			"skills",
		);
		for (const [name, entry] of entries) {
			const safeName = sanitizeName(name);
			if (safeName !== name) {
				findings.push(invalidEntry(name, path));
				continue;
			}
			const expectedHash = isObject(entry) ? entry[spec.hashKey] : null;
			if (
				typeof expectedHash !== "string" ||
				expectedHash.length !== spec.hashLength ||
				!/^[a-f0-9]+$/i.test(expectedHash)
			) {
				findings.push(invalidEntry(name, path));
				continue;
			}
			const skillDir = join(root, safeName);
			const manifest = join(skillDir, "SKILL.md");
			const label = JSON.stringify(name);
			if (!existsSync(manifest)) {
				findings.push({
					check: "skill-locks",
					kind: "missing-skill",
					name,
					evidence: [{ path }, { path: manifest }],
					message: `Skill ${label} is recorded in ${path} but missing at ${skillDir}.`,
					suggestedFix: `Restore ${label} with the skills CLI, or remove the stale lock entry after review.`,
				});
				continue;
			}
			if (spec.mode !== "content") continue;
			let actualHash;
			try {
				actualHash = hashSkillFolder(skillDir);
			} catch (error) {
				findings.push({
					check: "skill-locks",
					kind: "unreadable-skill",
					name,
					evidence: [{ path }, { path: skillDir }],
					message: `${skillDir} cannot be hashed: ${error instanceof Error ? error.message : String(error)}`,
					suggestedFix: `Fix the path or permissions for ${skillDir}.`,
				});
				continue;
			}
			if (actualHash !== expectedHash.toLowerCase()) {
				findings.push({
					check: "skill-locks",
					kind: "modified-skill",
					name,
					evidence: [{ path }, { path: skillDir }],
					message: `Skill ${label} at ${skillDir} differs from ${path}.`,
					suggestedFix: `Review the local changes, then restore ${label} or regenerate the lock from the intended copy.`,
				});
			}
		}
	}
	return { locks, findings, records };
}

/** @param {string} name @param {string} path @returns {SkillLockFinding} */
function invalidEntry(name, path) {
	const label = JSON.stringify(name);
	return {
		check: "skill-locks",
		kind: "invalid-entry",
		name,
		evidence: [{ path }],
		message: `${path} has an invalid entry for ${label}.`,
		suggestedFix: `Regenerate the ${label} entry with the skills CLI.`,
	};
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isObject(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** @param {string} name */
function sanitizeName(name) {
	return (
		name
			.toLowerCase()
			.replace(/[^a-z0-9._]+/g, "-")
			.replace(/^[.-]+|[.-]+$/g, "")
			.slice(0, 255) || "unnamed-skill"
	);
}

/** @param {string} skillDir */
function hashSkillFolder(skillDir) {
	/** @type {{ path: string, content: Buffer }[]} */
	const files = [];
	collectFiles(skillDir, skillDir, files);
	return hashSkillFiles(files);
}

/** @param {{ path: string, content: Buffer }[]} files */
export function hashSkillFiles(files) {
	const hash = createHash("sha256");
	for (const file of [...files].sort((left, right) =>
		left.path.localeCompare(right.path),
	))
		hash.update(file.path).update(file.content);
	return hash.digest("hex");
}

/**
 * @param {string} baseDir
 * @param {string} currentDir
 * @param {{ path: string, content: Buffer }[]} files
 */
function collectFiles(baseDir, currentDir, files) {
	for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
		const path = join(currentDir, entry.name);
		if (entry.isDirectory()) {
			if (entry.name !== ".git" && entry.name !== "node_modules")
				collectFiles(baseDir, path, files);
		} else if (entry.isFile()) {
			files.push({
				path: relative(baseDir, path).split("\\").join("/"),
				content: readFileSync(path),
			});
		}
	}
}
