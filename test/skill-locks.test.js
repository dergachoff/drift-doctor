import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join } from "node:path";
import test from "node:test";
import { inspectSkillLocks } from "../lib/checks/skill-locks.js";
import { runReport } from "../lib/report.js";
import { makeTree } from "./helpers.js";

const EMPTY_HOME = "/no/such/drift-doctor-home";

/** @param {string} content */
function oneFileHash(content) {
	return createHash("sha256").update("SKILL.md").update(content).digest("hex");
}

test("project skill lock verifies the installed folder hash", () => {
	const content = "---\nname: review\ndescription: Review changes.\n---\n";
	const cwd = makeTree({
		".agents/skills/review/SKILL.md": content,
		"skills-lock.json": JSON.stringify({
			version: 1,
			skills: {
				review: {
					source: "example/skills",
					sourceType: "github",
					computedHash: oneFileHash(content),
				},
			},
		}),
	});
	const report = runReport({
		cwd,
		homeDir: EMPTY_HOME,
		pathEnv: "",
		env: {},
	});

	assert.deepEqual(report.skillLocks, [
		{
			scope: "project",
			path: join(cwd, "skills-lock.json"),
			state: "checked",
			version: 1,
			entries: 1,
			comparison: "content",
		},
	]);
	assert.ok(report.coverage.checks.includes("skill-locks"));
	assert.equal(report.findings.length, 0);
});

test("project skill lock reports modified and missing copies", () => {
	const cwd = makeTree({
		".agents/skills/changed/SKILL.md": "changed",
		"skills-lock.json": JSON.stringify({
			version: 1,
			skills: {
				changed: {
					source: "example/skills",
					sourceType: "github",
					computedHash: oneFileHash("original"),
				},
				missing: {
					source: "example/skills",
					sourceType: "github",
					computedHash: oneFileHash("missing"),
				},
			},
		}),
	});
	const result = inspectSkillLocks({ cwd, homeDir: EMPTY_HOME, env: {} });

	assert.deepEqual(
		result.findings.map(({ name, kind }) => ({ name, kind })),
		[
			{ name: "changed", kind: "modified-skill" },
			{ name: "missing", kind: "missing-skill" },
		],
	);
});

test("global v3 lock checks presence at the canonical user root", () => {
	const homeDir = makeTree({
		".agents/skills/present/SKILL.md": "locally edited content is allowed",
	});
	const stateDir = makeTree({
		"skills/.skill-lock.json": JSON.stringify({
			version: 3,
			skills: {
				present: {
					source: "example/skills",
					sourceType: "github",
					sourceUrl: "https://example.test/skills.git",
					skillFolderHash: "a".repeat(40),
				},
				missing: {
					source: "example/skills",
					sourceType: "github",
					sourceUrl: "https://example.test/skills.git",
					skillFolderHash: "b".repeat(40),
				},
			},
		}),
	});
	const result = inspectSkillLocks({
		cwd: makeTree({}),
		homeDir,
		env: { XDG_STATE_HOME: stateDir },
	});

	assert.equal(
		result.locks[0]?.path,
		join(stateDir, "skills/.skill-lock.json"),
	);
	assert.equal(result.locks[0]?.comparison, "presence");
	assert.deepEqual(
		result.findings.map(({ name, kind }) => ({ name, kind })),
		[{ name: "missing", kind: "missing-skill" }],
	);
});

test("invalid and unsupported lock files stay explicit", () => {
	const cwd = makeTree({ "skills-lock.json": "{ not json" });
	const homeDir = makeTree({
		".agents/.skill-lock.json": JSON.stringify({ version: 4, skills: {} }),
	});
	const result = inspectSkillLocks({ cwd, homeDir, env: {} });

	assert.deepEqual(
		result.locks.map(({ scope, state }) => ({ scope, state })),
		[
			{ scope: "project", state: "invalid" },
			{ scope: "user", state: "unsupported" },
		],
	);
	assert.deepEqual(
		result.findings.map(({ kind }) => kind),
		["parse-error", "unsupported-version"],
	);
});

test("lock entry names cannot escape the canonical skill root", () => {
	const cwd = makeTree({
		"skills-lock.json": JSON.stringify({
			version: 1,
			skills: {
				"../escape": {
					source: "example/skills",
					sourceType: "github",
					computedHash: "a".repeat(64),
				},
			},
		}),
	});
	const result = inspectSkillLocks({ cwd, homeDir: EMPTY_HOME, env: {} });

	assert.deepEqual(
		result.findings.map(({ kind }) => kind),
		["invalid-entry"],
	);
});
