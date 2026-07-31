import assert from "node:assert/strict";
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { inspectSkills } from "../../lib/checks/skills.js";
import { loadClis } from "../../lib/data/clis.js";
import { makeTree } from "../helpers.js";

/** @param {string} name @param {string} body */
function skill(name, body) {
	return `---\nname: ${name}\ndescription: test skill\n---\n\n${body}\n`;
}

test("discovers Codex repo and user skills and flags same-name drift", () => {
	const cwd = makeTree({
		".git/HEAD": "",
		".agents/skills/deploy/SKILL.md": skill("deploy", "repo workflow"),
	});
	const homeDir = makeTree({
		".agents/skills/deploy/SKILL.md": skill("deploy", "user workflow"),
	});
	const codex = loadClis().filter((cli) => cli.id === "codex");
	const result = inspectSkills({ cwd, homeDir, clis: codex });

	assert.equal(result.skills.length, 2);
	assert.deepEqual(result.skills.map(({ scope }) => scope).sort(), [
		"project",
		"user",
	]);
	assert.equal(result.findings.length, 1);
	assert.equal(result.findings[0].kind, "collision");
	assert.equal(result.findings[0].name, "deploy");
	assert.deepEqual(result.findings[0].clis, ["codex"]);
	assert.deepEqual(result.findings[0].ambiguousClis, ["codex"]);
	assert.deepEqual(
		result.findings[0].copies?.map(({ clis }) => clis),
		[["codex"], ["codex"]],
	);
	assert.equal(result.findings[0].evidence.length, 2);
});

test("skill symlink aliases collapse but separate copies remain visible", () => {
	const linked = skill("linked", "shared workflow");
	const copied = skill("copied", "copied workflow");
	const cwd = makeTree({
		".agents/skills/linked/SKILL.md": linked,
		".agents/skills/copied/SKILL.md": copied,
		".claude/skills/copied/SKILL.md": copied,
	});
	mkdirSync(join(cwd, ".claude", "skills"), { recursive: true });
	symlinkSync(
		join(cwd, ".agents", "skills", "linked"),
		join(cwd, ".claude", "skills", "linked"),
		"dir",
	);
	const result = inspectSkills({
		cwd,
		homeDir: makeTree({}),
		clis: loadClis().filter((cli) => ["codex", "vscode"].includes(cli.id)),
	});

	assert.equal(result.skills.filter(({ name }) => name === "linked").length, 2);
	assert.equal(result.skills.filter(({ name }) => name === "copied").length, 3);
	assert.ok(result.skills.every((entry) => !("realPath" in entry)));
	assert.deepEqual(
		result.findings.map(({ name, clis, ambiguousClis }) => ({
			name,
			clis,
			ambiguousClis,
		})),
		[
			{
				name: "copied",
				clis: ["codex", "vscode"],
				ambiguousClis: ["vscode"],
			},
		],
	);
	assert.deepEqual(
		result.findings[0].copies?.map(({ clis }) => clis),
		[["codex", "vscode"], ["vscode"]],
	);
});

test("different deterministic winners remain visible across CLIs", () => {
	const cwd = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		".qwen/skills/review/SKILL.md": skill("review", "Qwen workflow"),
		".kimi-code/skills/review/SKILL.md": skill("review", "Kimi workflow"),
	});
	const result = inspectSkills({
		cwd,
		homeDir: makeTree({}),
		clis: loadClis().filter((cli) =>
			["qwen-code", "kimi-code"].includes(cli.id),
		),
	});

	assert.equal(result.skills.length, 2);
	assert.equal(result.findings.length, 1);
	assert.deepEqual(result.findings[0].clis, ["kimi-code", "qwen-code"]);
	assert.deepEqual(result.findings[0].ambiguousClis, []);
	assert.match(result.findings[0].message, /different manifests/);
	assert.match(result.findings[0].suggestedFix, /Keep .* synchronized/);
});

test("collision copy maps preserve aliases and their consumers", () => {
	const cwd = makeTree({
		".agents/skills/review/SKILL.md": skill("review", "project workflow"),
	});
	const homeDir = makeTree({
		".agents/skills/review/SKILL.md": skill("review", "user workflow"),
		".claude/skills/.keep": "",
	});
	symlinkSync(
		join(homeDir, ".agents", "skills", "review"),
		join(homeDir, ".claude", "skills", "review"),
		"dir",
	);
	const result = inspectSkills({
		cwd,
		homeDir,
		clis: loadClis().filter((cli) => ["codex", "vscode"].includes(cli.id)),
	});

	assert.equal(result.findings.length, 1);
	assert.deepEqual(result.findings[0].copies, [
		{
			paths: [join(cwd, ".agents", "skills", "review", "SKILL.md")],
			clis: ["codex", "vscode"],
		},
		{
			paths: [
				join(homeDir, ".agents", "skills", "review", "SKILL.md"),
				join(homeDir, ".claude", "skills", "review", "SKILL.md"),
			],
			clis: ["codex", "vscode"],
		},
	]);
});

test("invalid skill metadata identifies the exact manifest", () => {
	const cwd = makeTree({
		".git/HEAD": "",
		".agents/skills/broken/SKILL.md": "no frontmatter",
	});
	const codex = loadClis().filter((cli) => cli.id === "codex");
	const result = inspectSkills({ cwd, homeDir: makeTree({}), clis: codex });

	assert.deepEqual(result.skills, []);
	assert.equal(result.findings.length, 1);
	assert.equal(result.findings[0].kind, "invalid-manifest");
	assert.equal(
		result.findings[0].evidence[0].path,
		join(cwd, ".agents", "skills", "broken", "SKILL.md"),
	);
});

test("an unreadable skill root becomes a finding instead of a crash", () => {
	const cwd = makeTree({
		".git/HEAD": "",
		".agents/skills": "not a directory",
	});
	const codex = loadClis().filter((cli) => cli.id === "codex");
	const result = inspectSkills({ cwd, homeDir: makeTree({}), clis: codex });

	assert.equal(result.findings.length, 1);
	assert.equal(result.findings[0].kind, "unreadable-root");
	assert.equal(
		result.findings[0].evidence[0].path,
		join(cwd, ".agents/skills"),
	);
});

test("an unreadable manifest becomes a finding instead of a crash", () => {
	const cwd = makeTree({
		".git/HEAD": "",
		".agents/skills/broken/SKILL.md/child": "not a manifest",
	});
	const codex = loadClis().filter((cli) => cli.id === "codex");
	const result = inspectSkills({ cwd, homeDir: makeTree({}), clis: codex });

	assert.equal(result.findings.length, 1);
	assert.equal(result.findings[0].kind, "unreadable-manifest");
});

test("discovers OMP native project and user skills", () => {
	const cwd = makeTree({
		".git/HEAD": "",
		".omp/skills/review/SKILL.md": skill("review", "repo workflow"),
		".omp/skills/fallback/SKILL.md":
			"---\ndescription: fallback name\n---\n\nbody\n",
		".omp/skills/disabled/SKILL.md":
			"---\nname: disabled\ndescription: disabled skill\nenabled: false\n---\n",
		".omp/skills/broken/SKILL.md": "---\nname: broken\n---\n",
		".omp/skills/.hidden/SKILL.md": skill("hidden", "hidden skill"),
	});
	const homeDir = makeTree({
		".omp/agent/skills/review/SKILL.md": skill("review", "user workflow"),
	});
	const omp = loadClis().filter((cli) => cli.id === "omp");
	const result = inspectSkills({ cwd, homeDir, clis: omp });

	assert.equal(result.skills.length, 2);
	assert.deepEqual(result.skills.map((entry) => entry.name).sort(), [
		"fallback",
		"review",
	]);
	assert.equal(result.findings.length, 1);
	assert.equal(result.findings[0].name, "broken");
});

test("Cline skips skills disabled by either supported frontmatter key", () => {
	const cwd = makeTree({
		".clinerules/skills/on/SKILL.md": "---\nname: on\n---\nbody\n",
		".cline/skills/off/SKILL.md": "---\nname: off\ndisabled: true\n---\nbody\n",
		".agents/skills/legacy-off/SKILL.md":
			"---\nname: legacy-off\nenabled: false\n---\nbody\n",
	});
	const result = inspectSkills({
		cwd,
		homeDir: makeTree({}),
		clis: loadClis().filter((cli) => cli.id === "cline-cli"),
	});

	assert.deepEqual(
		result.skills.map(({ name }) => name),
		["on"],
	);
});

test("Pi discovers recursive, root-markdown, and ancestor skills", () => {
	const root = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		".agents/skills/repo/deep/SKILL.md":
			"---\nname: repo\ndescription: repo skill\n---\n",
		"packages/app/.pi/skills/direct.md":
			"---\nname: direct\ndescription: direct skill\n---\n",
		"packages/app/.pi/skills/group/nested/SKILL.md":
			"---\nname: nested\ndescription: nested skill\n---\n",
		"packages/app/.pi/skills/.hidden/SKILL.md":
			"---\nname: hidden\ndescription: hidden skill\n---\n",
		"packages/app/.pi/skills/node_modules/pkg/SKILL.md":
			"---\nname: dependency\ndescription: dependency skill\n---\n",
	});
	const homeDir = makeTree({
		".pi/agent/skills/user.md":
			"---\nname: user\ndescription: user skill\n---\n",
		".agents/skills/shared/child/SKILL.md":
			"---\nname: shared\ndescription: shared skill\n---\n",
	});
	const result = inspectSkills({
		cwd: join(root, "packages", "app"),
		homeDir,
		clis: loadClis().filter((cli) => cli.id === "pi"),
	});

	assert.deepEqual(result.skills.map(({ name }) => name).sort(), [
		"direct",
		"nested",
		"repo",
		"shared",
		"user",
	]);
	assert.deepEqual(result.findings, []);
});

test("Kiro discovers skills only at the workspace root and global home", () => {
	const root = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		".kiro/skills/project/SKILL.md":
			"---\nname: project\ndescription: project skill\n---\n",
		"packages/app/.kiro/skills/nested/SKILL.md":
			"---\nname: nested\ndescription: nested skill\n---\n",
	});
	const homeDir = makeTree({
		".kiro/skills/global/SKILL.md":
			"---\nname: global\ndescription: global skill\n---\n",
	});
	const result = inspectSkills({
		cwd: join(root, "packages", "app"),
		homeDir,
		clis: loadClis().filter((cli) => cli.id === "kiro-cli"),
	});

	assert.deepEqual(result.skills.map(({ name }) => name).sort(), [
		"global",
		"project",
	]);
	assert.deepEqual(result.findings, []);
});

test("Qwen discovers fixed-layout Qwen and shared agent skills", () => {
	const root = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		".qwen/skills/shared/SKILL.md":
			"---\nname: shared\ndescription: qwen project copy\n---\n",
		".agents/skills/shared/SKILL.md":
			"---\nname: shared\ndescription: agent project copy\n---\n",
		"packages/app/.qwen/skills/nested/SKILL.md":
			"---\nname: nested\ndescription: nested copy\n---\n",
	});
	const homeDir = makeTree({
		".qwen/skills/user/SKILL.md":
			"---\nname: user\ndescription: qwen user copy\n---\n",
		".agents/skills/portable/SKILL.md":
			"---\nname: portable\ndescription: portable user copy\n---\n",
	});
	const result = inspectSkills({
		cwd: join(root, "packages", "app"),
		homeDir,
		clis: loadClis().filter((cli) => cli.id === "qwen-code"),
	});

	assert.deepEqual(result.skills.map(({ name }) => name).sort(), [
		"portable",
		"shared",
		"user",
	]);
	assert.deepEqual(
		result.skills
			.filter(({ name }) => name === "shared")
			.map(({ path }) => path),
		[join(root, ".qwen", "skills", "shared", "SKILL.md")],
	);
	assert.deepEqual(result.findings, []);
});

test("Kilo discovers portable and Kilo skills through the Git root", () => {
	const root = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		".agents/skills/portable/SKILL.md": "---\nname: portable\n---\n",
		".kilo/skill/canonical/SKILL.md": "---\nname: canonical\n---\n",
		"packages/.kilocode/skills/legacy/deep/SKILL.md":
			"---\nname: legacy\n---\n",
		"packages/app/.keep": "",
	});
	const homeDir = makeTree({
		".kilo/skills/user/SKILL.md": "---\nname: user\n---\n",
	});
	const result = inspectSkills({
		cwd: join(root, "packages", "app"),
		homeDir,
		clis: loadClis().filter((cli) => cli.id === "kilo-code"),
	});

	assert.deepEqual(result.skills.map(({ name }) => name).sort(), [
		"canonical",
		"legacy",
		"portable",
		"user",
	]);
	assert.deepEqual(result.findings, []);
});

test("Crush discovers global plus cwd and Git-root skills", () => {
	const skill = (/** @type {string} */ name) =>
		`---\nname: ${name}\ndescription: ${name} skill\n---\n`;
	const root = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		".agents/skills/root/SKILL.md": skill("root"),
		"packages/app/.crush/skills/local/SKILL.md": skill("local"),
	});
	const homeDir = makeTree({
		".config/crush/skills/user/SKILL.md": skill("user"),
		".config/agents/skills/portable/SKILL.md": skill("portable"),
	});
	const result = inspectSkills({
		cwd: join(root, "packages", "app"),
		homeDir,
		clis: loadClis().filter((cli) => cli.id === "crush"),
	});

	assert.deepEqual(result.skills.map(({ name }) => name).sort(), [
		"local",
		"portable",
		"root",
		"user",
	]);
	assert.deepEqual(result.findings, []);
});

test("Goose discovers recursive cwd and shared user skills", () => {
	const cwd = makeTree({
		".agents/skills/project/deep/SKILL.md":
			"---\nname: project\ndescription: project skill\n---\n",
		".goose/skills/invalid/SKILL.md": "---\ndescription: missing name\n---\n",
	});
	const homeDir = makeTree({
		".agents/skills/global/SKILL.md": "---\nname: global\n---\n",
	});
	const result = inspectSkills({
		cwd,
		homeDir,
		clis: loadClis().filter((cli) => cli.id === "goose"),
	});

	assert.deepEqual(result.skills.map(({ name }) => name).sort(), [
		"global",
		"project",
	]);
	assert.equal(result.findings.length, 1);
	assert.equal(result.findings[0].kind, "invalid-manifest");
});

test("Continue discovers immediate Continue and Claude skills but not portable agent skills", () => {
	const cwd = makeTree({
		".continue/skills/local/SKILL.md":
			"---\nname: local\ndescription: local skill\n---\n",
		".claude/skills/claude/SKILL.md":
			"---\nname: claude\ndescription: claude skill\n---\n",
		".continue/skills/nested/deep/SKILL.md":
			"---\nname: nested\ndescription: nested skill\n---\n",
		".agents/skills/portable/SKILL.md":
			"---\nname: portable\ndescription: portable skill\n---\n",
	});
	const homeDir = makeTree({
		".continue/skills/user/SKILL.md":
			"---\nname: user\ndescription: user skill\n---\n",
	});
	const result = inspectSkills({
		cwd,
		homeDir,
		clis: loadClis().filter((cli) => cli.id === "continue-cli"),
	});

	assert.deepEqual(result.skills.map(({ name }) => name).sort(), [
		"claude",
		"local",
		"user",
	]);
	assert.deepEqual(result.findings, []);
});

test("Kimi resolves flat and directory skills with source-accurate precedence", () => {
	const root = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		".kimi-code/skills/review/SKILL.md":
			"---\nname: Review\ndescription: project bundle\n---\n",
		".kimi-code/skills/review.md": "flat copy\n",
		".kimi-code/skills/flat.md": "Flat skill without frontmatter\n",
		".kimi-code/skills/skipped/SKILL.md":
			"---\nname: skipped\ndescription: unsupported\ntype: other\n---\n",
		".agents/skills/REVIEW/SKILL.md":
			"---\nname: REVIEW\ndescription: portable copy\n---\n",
	});
	const homeDir = makeTree({
		".kimi-code/skills/review/SKILL.md":
			"---\nname: review\ndescription: user copy\n---\n",
	});
	const result = inspectSkills({
		cwd: root,
		homeDir,
		clis: loadClis().filter((cli) => cli.id === "kimi-code"),
	});

	assert.deepEqual(
		result.skills.map(({ name }) => name),
		["Review", "flat"],
	);
	assert.equal(
		result.skills[0].path,
		join(root, ".kimi-code", "skills", "review", "SKILL.md"),
	);
	assert.deepEqual(result.findings, []);
});

test("Command Code honors skill manifests, validation, depth, disables, and precedence", () => {
	const root = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		".commandcode/settings.json": JSON.stringify({
			disabledSkills: ["disabled-project"],
		}),
		".commandcode/settings.local.json": JSON.stringify({
			disabledSkills: ["disabled-local"],
		}),
		".commandcode/skills/review/skill.md": skill("review", "brand copy"),
		".commandcode/skills/disabled-project/SKILL.md": skill(
			"disabled-project",
			"disabled copy",
		),
		".commandcode/skills/disabled-local/SKILL.md": skill(
			"disabled-local",
			"disabled copy",
		),
		".commandcode/skills/mismatch/SKILL.md": skill("other", "wrong name"),
		".commandcode/skills/TooUpper/SKILL.md": skill("TooUpper", "bad name"),
		".commandcode/skills/a/b/c/d/deep/SKILL.md": skill("deep", "depth five"),
		".commandcode/skills/a/b/c/d/e/too-deep/SKILL.md": skill(
			"too-deep",
			"depth six",
		),
		".agents/skills/review/SKILL.md": skill("review", "portable copy"),
	});
	const homeDir = makeTree({
		".commandcode/settings.json": JSON.stringify({
			disabledSkills: ["disabled-user"],
		}),
		".commandcode/skills/disabled-user/SKILL.md": skill(
			"disabled-user",
			"disabled copy",
		),
	});
	const result = inspectSkills({
		cwd: root,
		homeDir,
		clis: loadClis().filter((cli) => cli.id === "command-code"),
	});

	assert.deepEqual(
		result.skills.map(({ name }) => name),
		["deep", "review"],
	);
	assert.equal(
		result.skills.find(({ name }) => name === "review")?.path.toLowerCase(),
		join(root, ".commandcode", "skills", "review", "skill.md").toLowerCase(),
	);
	assert.deepEqual(result.findings.map(({ name }) => name).sort(), [
		"TooUpper",
		"other",
	]);
});

test("Command Code ignores a non-list disabledSkills setting", () => {
	const cwd = makeTree({
		".git/HEAD": "",
		".commandcode/skills/r/SKILL.md": skill("r", "active"),
	});
	const homeDir = makeTree({
		".commandcode/settings.json": JSON.stringify({ disabledSkills: "review" }),
	});
	const result = inspectSkills({
		cwd,
		homeDir,
		clis: loadClis().filter((cli) => cli.id === "command-code"),
	});

	assert.deepEqual(
		result.skills.map(({ name }) => name),
		["r"],
	);
});
