import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join } from "node:path";
import test from "node:test";
import { inspectSkillUpdates } from "../lib/checks/skill-updates.js";
import { addLiveChecks, formatPretty, runReport } from "../lib/report.js";
import { makeTree } from "./helpers.js";

/** @param {string} content */
function oneFileHash(content) {
	return createHash("sha256").update("SKILL.md").update(content).digest("hex");
}

/** @param {unknown} body @param {ResponseInit} [init] */
function jsonResponse(body, init) {
	return new Response(JSON.stringify(body), {
		...init,
		headers: { "content-type": "application/json", ...init?.headers },
	});
}

test("live skill check compares global trees and project contents", async () => {
	const current = "current content";
	const changed = "changed upstream";
	const cwd = makeTree({
		"skills-lock.json": JSON.stringify({
			version: 1,
			skills: {
				"project-current": {
					source: "owner/repo",
					sourceType: "github",
					skillPath: "skills/project-current/SKILL.md",
					computedHash: oneFileHash(current),
				},
				"project-update": {
					source: "owner/repo",
					sourceType: "github",
					skillPath: "skills/project-update/SKILL.md",
					computedHash: oneFileHash("old content"),
				},
				"project-update-2": {
					source: "owner/repo",
					sourceType: "github",
					skillPath: "skills/project-update-2/SKILL.md",
					computedHash: oneFileHash("older content"),
				},
				"project-root": {
					source: "owner/repo",
					sourceType: "github",
					skillPath: "SKILL.md",
					computedHash: oneFileHash(current),
				},
			},
		}),
		".agents/skills/project-update/SKILL.md": "old content",
		".agents/skills/project-update-2/SKILL.md": "older content",
		".agents/skills/project-root/SKILL.md": current,
	});
	const homeDir = makeTree({
		".agents/.skill-lock.json": JSON.stringify({
			version: 3,
			skills: {
				"global-current": {
					source: "owner/repo",
					sourceType: "github",
					sourceUrl: "https://github.com/owner/repo.git",
					skillPath: "skills/global-current/SKILL.md",
					skillFolderHash: "a".repeat(40),
				},
				"global-update": {
					source: "owner/repo",
					sourceType: "github",
					sourceUrl: "https://github.com/owner/repo.git",
					skillPath: "skills/global-update/SKILL.md",
					skillFolderHash: "c".repeat(40),
				},
				"global-removed": {
					source: "owner/repo",
					sourceType: "github",
					sourceUrl: "https://github.com/owner/repo.git",
					skillPath: "skills/global-removed/SKILL.md",
					skillFolderHash: "d".repeat(40),
				},
			},
		}),
		".agents/skills/global-current/SKILL.md": current,
		".agents/skills/global-update/SKILL.md": current,
		".agents/skills/global-removed/SKILL.md": current,
	});
	const tree = {
		sha: "f".repeat(40),
		tree: [
			{
				path: "skills/global-current",
				type: "tree",
				mode: "040000",
				sha: "a".repeat(40),
			},
			{
				path: "skills/global-current/SKILL.md",
				type: "blob",
				mode: "100644",
				sha: "1".repeat(40),
				size: 1,
			},
			{
				path: "skills/global-update",
				type: "tree",
				mode: "040000",
				sha: "b".repeat(40),
			},
			{
				path: "skills/global-update/SKILL.md",
				type: "blob",
				mode: "100644",
				sha: "2".repeat(40),
				size: 1,
			},
			{
				path: "skills/project-current/SKILL.md",
				type: "blob",
				mode: "100644",
				sha: "3".repeat(40),
				size: current.length,
			},
			{
				path: "skills/project-update/SKILL.md",
				type: "blob",
				mode: "100644",
				sha: "4".repeat(40),
				size: changed.length,
			},
			{
				path: "skills/project-update-2/SKILL.md",
				type: "blob",
				mode: "100644",
				sha: "7".repeat(40),
				size: changed.length,
			},
			{
				path: "SKILL.md",
				type: "blob",
				mode: "100644",
				sha: "6".repeat(40),
				size: current.length,
			},
			{
				path: "vendor/example",
				type: "commit",
				mode: "160000",
				sha: "5".repeat(40),
			},
		],
	};
	/** @type {typeof fetch} */
	const fetchFn = async (input) => {
		const url = String(input);
		if (url.startsWith("https://api.github.com/")) return jsonResponse(tree);
		assert.ok(url.includes(`/${"f".repeat(40)}/`));
		if (url.endsWith("skills/project-current/SKILL.md"))
			return new Response(current);
		if (url.endsWith("skills/project-update/SKILL.md"))
			return new Response(changed);
		if (url.endsWith("skills/project-update-2/SKILL.md"))
			return new Response(changed);
		if (url.endsWith("/SKILL.md")) return new Response(current);
		throw new Error(`unexpected URL: ${url}`);
	};
	const result = await inspectSkillUpdates({ cwd, homeDir, env: {}, fetchFn });

	assert.deepEqual(
		{
			status: result.report.status,
			checked: result.report.checked,
			current: result.report.current,
			updates: result.report.updates,
			removed: result.report.removed,
			unknown: result.report.unknown,
		},
		{
			status: "checked",
			checked: 7,
			current: 3,
			updates: 3,
			removed: 1,
			unknown: 0,
		},
	);
	assert.deepEqual(
		result.findings.map(({ kind, name, scope }) => ({ kind, name, scope })),
		[
			{
				kind: "update-available",
				name: "project-update",
				scope: "project",
			},
			{
				kind: "update-available",
				name: "project-update-2",
				scope: "project",
			},
			{ kind: "update-available", name: "global-update", scope: "user" },
			{ kind: "removed-upstream", name: "global-removed", scope: "user" },
		],
	);
	assert.deepEqual(
		result.report.skills.map(({ name, localState }) => ({ name, localState })),
		[
			{ name: "project-current", localState: "missing" },
			{ name: "project-root", localState: "matches-lock" },
			{ name: "project-update", localState: "matches-lock" },
			{ name: "project-update-2", localState: "matches-lock" },
			{ name: "global-current", localState: "present" },
			{ name: "global-removed", localState: "present" },
			{ name: "global-update", localState: "present" },
		],
	);
	assert.deepEqual(
		result.report.actions.map(
			({ scope, state, localState, skills, sources, reasons, evidence }) => ({
				scope,
				state,
				localState,
				skills,
				sources,
				reasons,
				evidence,
			}),
		),
		[
			{
				scope: "project",
				state: "current",
				localState: "missing",
				skills: ["project-current"],
				sources: ["owner/repo"],
				reasons: ["upstream content matches the lock"],
				evidence: [{ path: join(cwd, "skills-lock.json") }],
			},
			{
				scope: "project",
				state: "update-available",
				localState: "matches-lock",
				skills: ["project-update", "project-update-2"],
				sources: ["owner/repo"],
				reasons: ["upstream content differs from the lock"],
				evidence: [{ path: join(cwd, "skills-lock.json") }],
			},
			{
				scope: "user",
				state: "removed-upstream",
				localState: "present",
				skills: ["global-removed"],
				sources: ["owner/repo"],
				reasons: ["the recorded skill path is absent upstream"],
				evidence: [{ path: join(homeDir, ".agents", ".skill-lock.json") }],
			},
			{
				scope: "user",
				state: "update-available",
				localState: "present",
				skills: ["global-update"],
				sources: ["owner/repo"],
				reasons: ["upstream tree identity differs from the lock"],
				evidence: [{ path: join(homeDir, ".agents", ".skill-lock.json") }],
			},
		],
	);
});

test("live skill check rejects malformed lock values before fetching", async () => {
	const homeDir = makeTree({
		".agents/.skill-lock.json": JSON.stringify({
			version: 3,
			skills: {
				"bad-hash": {
					source: "owner/repo",
					sourceType: "github",
					skillPath: "skills/bad-hash/SKILL.md",
					skillFolderHash: "not-a-git-sha",
				},
				"bad-path": {
					source: "owner/repo",
					sourceType: "github",
					skillPath: "../SKILL.md",
					skillFolderHash: "a".repeat(40),
				},
			},
		}),
	});
	/** @type {typeof fetch} */
	const fetchFn = async () => {
		throw new Error("fetch must not be called");
	};
	const result = await inspectSkillUpdates({
		cwd: makeTree({}),
		homeDir,
		env: {},
		fetchFn,
	});

	assert.equal(result.report.status, "unavailable");
	assert.equal(result.report.unknown, 2);
	assert.equal(result.findings.length, 0);
	assert.deepEqual(result.report.actions, [
		{
			scope: "user",
			state: "unknown",
			localState: "invalid",
			skills: ["bad-hash"],
			sources: ["owner/repo"],
			reasons: ["the lock entry cannot be checked safely"],
			evidence: [{ path: join(homeDir, ".agents", ".skill-lock.json") }],
		},
		{
			scope: "user",
			state: "unknown",
			localState: "missing",
			skills: ["bad-path"],
			sources: ["owner/repo"],
			reasons: ["no safe skill path is recorded"],
			evidence: [{ path: join(homeDir, ".agents", ".skill-lock.json") }],
		},
	]);
});

test("live skill check bounds concurrent blob requests", async () => {
	const paths = [
		"skills/review/SKILL.md",
		...Array.from(
			{ length: 8 },
			(_, index) => `skills/review/reference-${index}.md`,
		),
	];
	const cwd = makeTree({
		"skills-lock.json": JSON.stringify({
			version: 1,
			skills: {
				review: {
					source: "owner/repo",
					sourceType: "github",
					skillPath: paths[0],
					computedHash: "0".repeat(64),
				},
			},
		}),
	});
	let active = 0;
	let peak = 0;
	/** @type {typeof fetch} */
	const fetchFn = async (input) => {
		if (String(input).startsWith("https://api.github.com/"))
			return jsonResponse({
				sha: "a".repeat(40),
				tree: paths.map((path) => ({
					path,
					type: "blob",
					mode: "100644",
					sha: "b".repeat(40),
					size: 1,
				})),
			});
		active += 1;
		peak = Math.max(peak, active);
		await new Promise((resolve) => setTimeout(resolve, 1));
		active -= 1;
		return new Response("x");
	};
	const result = await inspectSkillUpdates({
		cwd,
		homeDir: makeTree({}),
		env: {},
		fetchFn,
	});

	assert.equal(result.report.updates, 1);
	assert.equal(peak, 8);
});

test("live skill check keeps unsupported and unavailable sources unknown", async () => {
	const homeDir = makeTree({
		".agents/.skill-lock.json": JSON.stringify({
			version: 3,
			skills: {
				private: {
					source: "git@example.test:private/skills.git",
					sourceType: "git",
					sourceUrl: "git@example.test:private/skills.git",
					skillPath: "SKILL.md",
					skillFolderHash: "a".repeat(40),
				},
				limited: {
					source: "owner/limited",
					sourceType: "github",
					sourceUrl: "https://github.com/owner/limited.git",
					skillPath: "SKILL.md",
					skillFolderHash: "b".repeat(40),
				},
			},
		}),
	});
	/** @type {typeof fetch} */
	const fetchFn = async () =>
		new Response(null, {
			status: 403,
			headers: { "x-ratelimit-remaining": "0" },
		});
	const result = await inspectSkillUpdates({
		cwd: makeTree({}),
		homeDir,
		env: {},
		fetchFn,
	});

	assert.equal(result.report.status, "unavailable");
	assert.equal(result.report.unknown, 2);
	assert.deepEqual(
		result.findings.map(({ kind, name }) => ({ kind, name })),
		[{ kind: "check-unavailable", name: "owner/limited" }],
	);
	assert.match(
		result.report.skills[0]?.reason ?? "",
		/rate limit|public GitHub/,
	);
});

test("live skill check does not expose fetch errors", async () => {
	const homeDir = makeTree({
		".agents/.skill-lock.json": JSON.stringify({
			version: 3,
			skills: {
				review: {
					source: "owner/repo",
					sourceType: "github",
					skillPath: "skills/review/SKILL.md",
					skillFolderHash: "a".repeat(40),
				},
			},
		}),
	});
	const result = await inspectSkillUpdates({
		cwd: makeTree({}),
		homeDir,
		env: {},
		fetchFn: async () => {
			throw new Error("provider detail\x1b[31m");
		},
	});

	assert.equal(result.report.skills[0]?.reason, "the GitHub request failed");
	assert.equal(
		result.report.actions[0]?.reasons[0],
		"the GitHub request failed",
	);
});

test("live skill results join the report with classified findings", async () => {
	const homeDir = makeTree({
		".agents/.skill-lock.json": JSON.stringify({
			version: 3,
			skills: {
				review: {
					source: "owner/repo",
					sourceType: "github",
					sourceUrl: "https://github.com/owner/repo.git",
					skillPath: "skills/review/SKILL.md",
					skillFolderHash: "a".repeat(40),
				},
			},
		}),
	});
	const cwd = makeTree({});
	const base = runReport({ cwd, homeDir, pathEnv: "", env: {} });
	/** @type {typeof fetch} */
	const fetchFn = async () =>
		jsonResponse({
			sha: "c".repeat(40),
			tree: [
				{
					path: "skills/review",
					type: "tree",
					mode: "040000",
					sha: "b".repeat(40),
				},
				{
					path: "skills/review/SKILL.md",
					type: "blob",
					mode: "100644",
					sha: "d".repeat(40),
					size: 1,
				},
			],
		});
	const report = await addLiveChecks(base, { homeDir, env: {}, fetchFn });
	const update = report.findings.find(
		(finding) => finding.check === "skill-updates",
	);

	assert.ok(report.coverage.checks.includes("skill-updates-live"));
	assert.equal(report.skillUpdates?.updates, 1);
	assert.deepEqual(
		[update?.severity, update?.confidence],
		["warning", "confirmed"],
	);
	const pretty = formatPretty(report);
	assert.match(pretty, /live skill maintenance/);
	assert.match(pretty, /user · missing locally · update available · "review"/);
	assert.match(pretty, /upstream tree identity differs from the lock/);
	assert.doesNotMatch(pretty, /User skill "review" has changed/);
	assert.doesNotMatch(pretty, /recorded in .* but missing/);
});
