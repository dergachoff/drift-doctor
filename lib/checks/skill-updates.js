import { Buffer } from "node:buffer";
import { posix } from "node:path";
import { hashSkillFiles, inspectSkillLocks } from "./skill-locks.js";

const FETCH_TIMEOUT_MS = 10_000;
const FETCH_CONCURRENCY = 8;
const MAX_SKILL_FILES = 200;
const MAX_SKILL_BYTES = 5 * 1024 * 1024;

/**
 * @typedef {object} SkillUpdate
 * @property {"project" | "user"} scope
 * @property {string} name
 * @property {string | null} source
 * @property {"current" | "update-available" | "removed-upstream" | "unknown"} state
 * @property {"matches-lock" | "present" | "missing" | "modified" | "unreadable" | "invalid"} localState
 * @property {string} reason
 * @property {import("../evidence.js").Evidence[]} evidence
 */

/** @typedef {Omit<SkillUpdate, "localState">} UpstreamSkillUpdate */

/**
 * @typedef {object} SkillUpdateReport
 * @property {"checked" | "partial" | "unavailable" | "not-configured"} status
 * @property {number} checked
 * @property {number} current
 * @property {number} updates
 * @property {number} removed
 * @property {number} unknown
 * @property {SkillUpdate[]} skills
 * @property {SkillMaintenanceAction[]} actions
 */

/**
 * @typedef {object} SkillMaintenanceAction
 * @property {"project" | "user"} scope
 * @property {"current" | "update-available" | "removed-upstream" | "unknown"} state
 * @property {SkillUpdate["localState"]} localState
 * @property {string[]} skills
 * @property {string[]} sources
 * @property {string[]} reasons
 * @property {import("../evidence.js").Evidence[]} evidence
 */

/**
 * @typedef {object} SkillUpdateFinding
 * @property {"skill-updates"} check
 * @property {"update-available" | "removed-upstream" | "check-unavailable"} kind
 * @property {string} name
 * @property {"project" | "user" | null} scope
 * @property {import("../evidence.js").Evidence[]} evidence
 * @property {string} message
 * @property {string} suggestedFix
 */

/**
 * @typedef {object} TreeEntry
 * @property {string} path
 * @property {"blob" | "tree" | "commit"} type
 * @property {string} sha
 * @property {string} mode
 * @property {number} [size]
 */

/**
 * @typedef {object} RepoTree
 * @property {string} sha
 * @property {TreeEntry[]} tree
 */

/**
 * @typedef {object} UpdateCandidate
 * @property {"project" | "user"} scope
 * @property {string} name
 * @property {string} source
 * @property {string} path
 * @property {string} expectedHash
 * @property {string} skillPath
 * @property {string | undefined} ref
 */

/**
 * @param {object} opts
 * @param {string} opts.cwd
 * @param {string} opts.homeDir
 * @param {Record<string, string | undefined>} [opts.env]
 * @param {typeof fetch} [opts.fetchFn]
 * @returns {Promise<{ report: SkillUpdateReport, findings: SkillUpdateFinding[] }>}
 */
export async function inspectSkillUpdates({
	cwd,
	homeDir,
	env = process.env,
	fetchFn = fetch,
}) {
	const lockReport = inspectSkillLocks({ cwd, homeDir, env });
	/** @type {Map<string, import("./skill-locks.js").SkillLockFinding["kind"]>} */
	const localFindingKinds = new Map();
	for (const finding of lockReport.findings) {
		const path = finding.evidence[0]?.path;
		if (path) localFindingKinds.set(`${path}\0${finding.name}`, finding.kind);
	}
	/** @type {Map<string, SkillUpdate["localState"]>} */
	const localStates = new Map();
	/** @type {UpstreamSkillUpdate[]} */
	const skills = [];
	/** @type {Map<string, UpdateCandidate[]>} */
	const groups = new Map();
	for (const record of lockReport.records) {
		for (const [name, rawEntry] of Object.entries(record.skills)) {
			localStates.set(
				`${record.scope}\0${name}`,
				localSkillState(
					record.version,
					localFindingKinds.get(`${record.path}\0${name}`),
				),
			);
			const entry = isObject(rawEntry) ? rawEntry : null;
			const source = entry ? githubSource(entry) : null;
			const skillPath = entry ? normalizedSkillPath(entry.skillPath) : null;
			const expectedHash =
				entry?.[record.scope === "user" ? "skillFolderHash" : "computedHash"];
			const ref = typeof entry?.ref === "string" ? entry.ref : undefined;
			const evidence = [{ path: record.path }];
			const validHash =
				typeof expectedHash === "string" &&
				expectedHash.length === (record.scope === "user" ? 40 : 64) &&
				/^[a-f0-9]+$/i.test(expectedHash);
			if (!source || !skillPath || !validHash || !safeRef(ref)) {
				skills.push({
					scope: record.scope,
					name,
					source,
					state: "unknown",
					reason: !source
						? "only public GitHub lock sources are checked"
						: !skillPath
							? "no safe skill path is recorded"
							: "the lock entry cannot be checked safely",
					evidence,
				});
				continue;
			}
			const candidate = {
				scope: record.scope,
				name,
				source,
				path: record.path,
				expectedHash: expectedHash.toLowerCase(),
				skillPath,
				ref,
			};
			const key = `${source}\0${ref ?? ""}`;
			const existing = groups.get(key) ?? [];
			existing.push(candidate);
			groups.set(key, existing);
		}
	}

	/** @type {SkillUpdateFinding[]} */
	const findings = [];
	// ponytail: sources stay serial and blobs use fixed batches; add adaptive concurrency if live checks become slow.
	for (const candidates of groups.values()) {
		const { source, ref } = candidates[0];
		const fetched = await fetchRepoTree(source, ref, fetchFn);
		if (!fetched.tree) {
			const evidence = uniqueEvidence(candidates.map(({ path }) => path));
			for (const candidate of candidates) {
				skills.push({
					scope: candidate.scope,
					name: candidate.name,
					source,
					state: "unknown",
					reason: fetched.reason,
					evidence: [{ path: candidate.path }],
				});
			}
			findings.push({
				check: "skill-updates",
				kind: "check-unavailable",
				name: source,
				scope: null,
				evidence,
				message: `Live skill freshness for ${source} is unavailable: ${fetched.reason}.`,
				suggestedFix:
					"Check network access and the public repository, then rerun drift-doctor --live.",
			});
			continue;
		}
		/** @type {Map<string, Promise<Buffer | null>>} */
		const cache = new Map();
		for (const candidate of candidates) {
			const update = await compareCandidate(
				candidate,
				fetched.tree,
				fetchFn,
				cache,
			);
			skills.push(update);
			if (update.state === "update-available") {
				findings.push({
					check: "skill-updates",
					kind: "update-available",
					name: candidate.name,
					scope: candidate.scope,
					evidence: update.evidence,
					message: `${candidate.scope === "project" ? "Project" : "User"} skill ${JSON.stringify(candidate.name)} has changed upstream in ${source}.`,
					suggestedFix: `Review the upstream changes, then update ${JSON.stringify(candidate.name)} with the skills CLI if desired.`,
				});
			} else if (update.state === "removed-upstream") {
				findings.push({
					check: "skill-updates",
					kind: "removed-upstream",
					name: candidate.name,
					scope: candidate.scope,
					evidence: update.evidence,
					message: `${candidate.scope === "project" ? "Project" : "User"} skill ${JSON.stringify(candidate.name)} no longer exists at ${candidate.skillPath} in ${source}.`,
					suggestedFix:
						"Review the upstream move or removal before changing the local copy or lock entry.",
				});
			}
		}
	}

	const annotatedSkills = skills.map((skill) => ({
		...skill,
		localState: localStates.get(`${skill.scope}\0${skill.name}`) ?? "invalid",
	}));
	annotatedSkills.sort((left, right) =>
		`${left.scope}:${left.name}`.localeCompare(`${right.scope}:${right.name}`),
	);
	const current = annotatedSkills.filter(
		({ state }) => state === "current",
	).length;
	const updates = annotatedSkills.filter(
		({ state }) => state === "update-available",
	).length;
	const removed = annotatedSkills.filter(
		({ state }) => state === "removed-upstream",
	).length;
	const unknown = annotatedSkills.filter(
		({ state }) => state === "unknown",
	).length;
	const checked = current + updates + removed;
	return {
		report: {
			status:
				annotatedSkills.length === 0
					? "not-configured"
					: checked === 0
						? "unavailable"
						: unknown > 0
							? "partial"
							: "checked",
			checked,
			current,
			updates,
			removed,
			unknown,
			skills: annotatedSkills,
			actions: maintenanceActions(annotatedSkills),
		},
		findings,
	};
}

/** @param {SkillUpdate[]} skills @returns {SkillMaintenanceAction[]} */
function maintenanceActions(skills) {
	/** @type {Map<string, { scope: "project" | "user", state: "current" | "update-available" | "removed-upstream" | "unknown", localState: SkillUpdate["localState"], skills: Set<string>, sources: Set<string>, reasons: Set<string>, paths: Set<string> }>} */
	const groups = new Map();
	for (const skill of skills) {
		if (
			skill.state === "current" &&
			["matches-lock", "present"].includes(skill.localState)
		)
			continue;
		const key = `${skill.scope}\0${skill.localState}\0${skill.state}`;
		const group = groups.get(key) ?? {
			scope: skill.scope,
			state: skill.state,
			localState: skill.localState,
			skills: new Set(),
			sources: new Set(),
			reasons: new Set(),
			paths: new Set(),
		};
		group.skills.add(skill.name);
		if (skill.source) group.sources.add(skill.source);
		group.reasons.add(skill.reason);
		for (const evidence of skill.evidence) group.paths.add(evidence.path);
		groups.set(key, group);
	}
	const localOrder = [
		"invalid",
		"unreadable",
		"missing",
		"modified",
		"matches-lock",
		"present",
	];
	const stateOrder = [
		"removed-upstream",
		"update-available",
		"unknown",
		"current",
	];
	return [...groups.values()]
		.sort(
			(left, right) =>
				left.scope.localeCompare(right.scope) ||
				localOrder.indexOf(left.localState) -
					localOrder.indexOf(right.localState) ||
				stateOrder.indexOf(left.state) - stateOrder.indexOf(right.state),
		)
		.map((group) => ({
			scope: group.scope,
			state: group.state,
			localState: group.localState,
			skills: [...group.skills].sort(),
			sources: [...group.sources].sort(),
			reasons: [...group.reasons].sort(),
			evidence: [...group.paths].sort().map((path) => ({ path })),
		}));
}

/**
 * @param {1 | 3} version
 * @param {import("./skill-locks.js").SkillLockFinding["kind"] | undefined} finding
 * @returns {SkillUpdate["localState"]}
 */
function localSkillState(version, finding) {
	if (finding === "missing-skill") return "missing";
	if (finding === "modified-skill") return "modified";
	if (finding === "unreadable-skill") return "unreadable";
	if (finding === "invalid-entry") return "invalid";
	return version === 1 ? "matches-lock" : "present";
}

/**
 * @param {UpdateCandidate} candidate
 * @param {RepoTree} tree
 * @param {typeof fetch} fetchFn
 * @param {Map<string, Promise<Buffer | null>>} cache
 * @returns {Promise<UpstreamSkillUpdate>}
 */
async function compareCandidate(candidate, tree, fetchFn, cache) {
	const evidence = [{ path: candidate.path }];
	const manifest = tree.tree.find(
		(entry) => entry.type === "blob" && entry.path === candidate.skillPath,
	);
	if (!manifest) {
		return {
			scope: candidate.scope,
			name: candidate.name,
			source: candidate.source,
			state: "removed-upstream",
			reason: "the recorded skill path is absent upstream",
			evidence,
		};
	}
	const folder = skillFolder(candidate.skillPath);
	if (candidate.scope === "user") {
		const latest = folder
			? tree.tree.find(
					(entry) => entry.type === "tree" && entry.path === folder,
				)?.sha
			: tree.sha;
		return {
			scope: candidate.scope,
			name: candidate.name,
			source: candidate.source,
			state: latest === candidate.expectedHash ? "current" : "update-available",
			reason:
				latest === candidate.expectedHash
					? "upstream tree identity matches the lock"
					: "upstream tree identity differs from the lock",
			evidence,
		};
	}
	const prefix = folder ? `${folder}/` : "";
	const entries = tree.tree.filter(
		(entry) =>
			entry.type === "blob" &&
			entry.mode !== "120000" &&
			(folder
				? entry.path.startsWith(prefix)
				: entry.path.toLowerCase() === "skill.md") &&
			!entry.path.split("/").includes("node_modules"),
	);
	const totalBytes = entries.reduce((sum, entry) => sum + (entry.size ?? 0), 0);
	if (entries.length > MAX_SKILL_FILES || totalBytes > MAX_SKILL_BYTES) {
		return {
			scope: candidate.scope,
			name: candidate.name,
			source: candidate.source,
			state: "unknown",
			reason: `upstream skill exceeds the ${MAX_SKILL_FILES}-file or 5 MiB live-check limit`,
			evidence,
		};
	}
	/** @type {{ path: string, content: Buffer | null }[]} */
	const files = [];
	for (let index = 0; index < entries.length; index += FETCH_CONCURRENCY) {
		const batch = entries.slice(index, index + FETCH_CONCURRENCY);
		files.push(
			...(await Promise.all(
				batch.map(async (entry) => ({
					path: folder ? entry.path.slice(prefix.length) : entry.path,
					content: await fetchBlob(
						candidate.source,
						tree.sha,
						entry.path,
						fetchFn,
						cache,
					),
				})),
			)),
		);
	}
	if (files.some(({ content }) => content === null)) {
		return {
			scope: candidate.scope,
			name: candidate.name,
			source: candidate.source,
			state: "unknown",
			reason: "an upstream skill file could not be fetched",
			evidence,
		};
	}
	const current =
		hashSkillFiles(
			/** @type {{ path: string, content: Buffer }[]} */ (files),
		) === candidate.expectedHash;
	return {
		scope: candidate.scope,
		name: candidate.name,
		source: candidate.source,
		state: current ? "current" : "update-available",
		reason: current
			? "upstream content matches the lock"
			: "upstream content differs from the lock",
		evidence,
	};
}

/**
 * @param {string} source
 * @param {string | undefined} ref
 * @param {typeof fetch} fetchFn
 * @returns {Promise<{ tree: RepoTree | null, reason: string }>}
 */
async function fetchRepoTree(source, ref, fetchFn) {
	const branch = ref ?? "HEAD";
	try {
		const response = await fetchFn(
			`https://api.github.com/repos/${source}/git/trees/${encodeURIComponent(branch)}?recursive=1`,
			{
				headers: {
					Accept: "application/vnd.github.v3+json",
					"User-Agent": "drift-doctor",
				},
				signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
			},
		);
		if (!response.ok) {
			if (
				response.status === 403 &&
				response.headers.get("x-ratelimit-remaining") === "0"
			)
				return {
					tree: null,
					reason: "the unauthenticated GitHub rate limit was reached",
				};
			return { tree: null, reason: `GitHub returned HTTP ${response.status}` };
		}
		const data = await response.json();
		if (
			!isObject(data) ||
			typeof data.sha !== "string" ||
			!Array.isArray(data.tree)
		)
			return {
				tree: null,
				reason: "GitHub returned an invalid tree response",
			};
		if (data.truncated === true)
			return { tree: null, reason: "GitHub truncated the repository tree" };
		const tree = data.tree.filter(isTreeEntry);
		if (tree.length !== data.tree.length)
			return { tree: null, reason: "GitHub returned an invalid tree entry" };
		return { tree: { sha: data.sha, tree }, reason: "" };
	} catch {
		return {
			tree: null,
			reason: "the GitHub request failed",
		};
	}
}

/**
 * @param {string} source
 * @param {string} ref
 * @param {string} path
 * @param {typeof fetch} fetchFn
 * @param {Map<string, Promise<Buffer | null>>} cache
 */
function fetchBlob(source, ref, path, fetchFn, cache) {
	const key = `${source}\0${ref}\0${path}`;
	const existing = cache.get(key);
	if (existing) return existing;
	const request = (async () => {
		try {
			const encodedPath = path.split("/").map(encodeURIComponent).join("/");
			const response = await fetchFn(
				`https://raw.githubusercontent.com/${source}/${encodeURIComponent(ref)}/${encodedPath}`,
				{ signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) },
			);
			if (!response.ok) return null;
			const content = Buffer.from(await response.arrayBuffer());
			return content.length <= MAX_SKILL_BYTES ? content : null;
		} catch {
			return null;
		}
	})();
	cache.set(key, request);
	return request;
}

/** @param {Record<string, unknown>} entry */
function githubSource(entry) {
	if (entry.sourceType !== "github") return null;
	for (const candidate of [entry.source, entry.sourceUrl]) {
		if (typeof candidate !== "string") continue;
		if (/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(candidate))
			return candidate.replace(/\.git$/i, "");
		try {
			const url = new URL(candidate);
			if (
				url.protocol !== "https:" ||
				url.hostname !== "github.com" ||
				url.username ||
				url.password
			)
				continue;
			const parts = url.pathname.split("/").filter(Boolean);
			if (parts.length < 2) continue;
			const source = `${parts[0]}/${parts[1].replace(/\.git$/i, "")}`;
			if (/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(source)) return source;
		} catch {}
	}
	return null;
}

/** @param {unknown} value */
function normalizedSkillPath(value) {
	if (typeof value !== "string" || hasControlCharacter(value)) return null;
	const normalized = posix.normalize(value.replaceAll("\\", "/"));
	if (
		normalized.startsWith("/") ||
		normalized === ".." ||
		normalized.startsWith("../") ||
		posix.basename(normalized).toLowerCase() !== "skill.md"
	)
		return null;
	return normalized.replace(/^\.\//, "");
}

/** @param {string | undefined} ref */
function safeRef(ref) {
	return ref === undefined || (ref.length <= 255 && !hasControlCharacter(ref));
}

/** @param {string} value */
function hasControlCharacter(value) {
	return [...value].some((character) => {
		const code = character.charCodeAt(0);
		return code < 32 || code === 127;
	});
}

/** @param {string} skillPath */
function skillFolder(skillPath) {
	const folder = posix.dirname(skillPath);
	return folder === "." ? "" : folder;
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isObject(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** @param {unknown} value @returns {value is TreeEntry} */
function isTreeEntry(value) {
	return (
		isObject(value) &&
		typeof value.path === "string" &&
		(value.type === "blob" ||
			value.type === "tree" ||
			value.type === "commit") &&
		typeof value.sha === "string" &&
		typeof value.mode === "string" &&
		(value.type !== "blob" ||
			(Number.isSafeInteger(value.size) &&
				/** @type {number} */ (value.size) >= 0))
	);
}

/** @param {string[]} paths */
function uniqueEvidence(paths) {
	return [...new Set(paths)].map((path) => ({ path }));
}
