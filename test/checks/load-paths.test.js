import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { resolveLoadPaths } from "../../lib/checks/load-paths.js";
import { loadClis } from "../../lib/data/clis.js";

const EMPTY_HOME = join(tmpdir(), "drift-doctor-no-such-home");

/**
 * @param {Record<string, string>} entries - relative path to file content
 * @returns {string} the created root directory
 */
function makeTree(entries) {
	const root = mkdtempSync(join(tmpdir(), "drift-doctor-"));
	for (const [rel, content] of Object.entries(entries)) {
		const path = join(root, rel);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, content);
	}
	test.after(() => rmSync(root, { recursive: true, force: true }));
	return root;
}

/**
 * @param {import("../../lib/checks/load-paths.js").CliResolution[]} resolutions
 * @param {string} cli
 * @param {"project" | "user"} scope
 */
function pick(resolutions, cli, scope) {
	const found = resolutions.find((r) => r.cli === cli && r.scope === scope);
	assert.ok(found, `missing resolution for ${cli} ${scope}`);
	return found;
}

test("nearest project file loads, further matches are masked", () => {
	const root = makeTree({
		".git/HEAD": "",
		"AGENTS.md": "root rules",
		"sub/placeholder": "",
	});
	const resolutions = resolveLoadPaths({
		cwd: join(root, "sub"),
		homeDir: EMPTY_HOME,
		clis: loadClis(),
	});
	const project = pick(resolutions, "opencode", "project");
	assert.equal(project.files.length, 1);
	assert.equal(project.files[0].path, join(root, "AGENTS.md"));
	assert.equal(project.files[0].loads, true);
});

test("a same-directory lower-precedence file is reported as not loading", () => {
	const root = makeTree({
		".git/HEAD": "",
		"AGENTS.md": "real rules",
		"CLAUDE.md": "masked rules",
	});
	const resolutions = resolveLoadPaths({
		cwd: root,
		homeDir: EMPTY_HOME,
		clis: loadClis(),
	});
	const project = pick(resolutions, "opencode", "project");
	assert.equal(project.files.length, 2);
	const [agents, claude] = project.files;
	assert.equal(agents.path, join(root, "AGENTS.md"));
	assert.equal(agents.loads, true);
	assert.equal(claude.path, join(root, "CLAUDE.md"));
	assert.equal(claude.loads, false);
	assert.ok(claude.reason.includes("same directory"));
});

test("concatenate mode loads every level, root first", () => {
	const root = makeTree({
		".git/HEAD": "",
		"FAKE.md": "root",
		"b/FAKE.md": "mid",
		"b/FAKE.local.md": "local",
		"b/c/placeholder": "",
	});
	/** @type {import("../../lib/data/clis.js").CliEntry[]} */
	const clis = [
		{
			id: "fake-cli",
			name: "Fake CLI",
			verified: "2026-07-30",
			sources: ["https://example.com/docs"],
			rules: [
				{
					scope: "project",
					filenames: ["FAKE.md", "FAKE.local.md"],
					coLoad: true,
					walkUp: { limit: "fs-root", mode: "concatenate" },
				},
			],
		},
	];
	const resolutions = resolveLoadPaths({
		cwd: join(root, "b", "c"),
		homeDir: EMPTY_HOME,
		clis,
	});
	const project = pick(resolutions, "fake-cli", "project");
	assert.deepEqual(
		project.files.map((f) => f.path),
		[
			join(root, "FAKE.md"),
			join(root, "b", "FAKE.md"),
			join(root, "b", "FAKE.local.md"),
		],
	);
	assert.ok(project.files.every((f) => f.loads));
});

test("user fallback is masked when the primary global file exists", () => {
	const homeDir = makeTree({
		".config/opencode/AGENTS.md": "global rules",
		".claude/CLAUDE.md": "claude rules",
	});
	const resolutions = resolveLoadPaths({
		cwd: join(homeDir, "anywhere"),
		homeDir,
		clis: loadClis(),
	});
	const opencodeUsers = resolutions.filter(
		(r) => r.cli === "opencode" && r.scope === "user",
	);
	const primary = opencodeUsers
		.flatMap((r) => r.files)
		.find((f) => f.path.endsWith("AGENTS.md"));
	const fallback = opencodeUsers
		.flatMap((r) => r.files)
		.find((f) => f.path.endsWith("CLAUDE.md"));
	assert.equal(primary?.loads, true);
	assert.equal(fallback?.loads, false);
	assert.ok(fallback?.reason.includes("absent"));
	// the same ~/.claude/CLAUDE.md still loads for Claude Code itself
	const claudeUser = pick(resolutions, "claude-code", "user");
	assert.equal(claudeUser.files[0].loads, true);
});

test("user fallback loads when the primary global file is absent", () => {
	const homeDir = makeTree({ ".claude/CLAUDE.md": "claude rules" });
	const resolutions = resolveLoadPaths({
		cwd: join(homeDir, "anywhere"),
		homeDir,
		clis: loadClis(),
	});
	const opencodeUsers = resolutions.filter(
		(r) => r.cli === "opencode" && r.scope === "user",
	);
	const fallback = opencodeUsers
		.flatMap((r) => r.files)
		.find((f) => f.path.endsWith("CLAUDE.md"));
	assert.equal(fallback?.loads, true);
});

test("search stops at the git root when the walk-up limit is unpinned", () => {
	const root = makeTree({
		"CLAUDE.md": "above the repo",
		"a/.git/HEAD": "",
		"a/b/placeholder": "",
	});
	const resolutions = resolveLoadPaths({
		cwd: join(root, "a", "b"),
		homeDir: EMPTY_HOME,
		clis: loadClis(),
	});
	const project = pick(resolutions, "opencode", "project");
	assert.deepEqual(project.files, []);
});
