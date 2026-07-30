import assert from "node:assert/strict";
import { linkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { resolveLoadPaths } from "../../lib/checks/load-paths.js";
import { loadClis, resolveCliVersion } from "../../lib/data/clis.js";
import { makeTree } from "../helpers.js";

const EMPTY_HOME = join(tmpdir(), "drift-doctor-no-such-home");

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

function oldCursor() {
	const cursor = loadClis().find((cli) => cli.id === "cursor");
	const resolved = cursor
		? resolveCliVersion(cursor, "2025.09.18-7ae6800")
		: null;
	return resolved ? [resolved] : [];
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

test("overlapping rule declarations report the same file once", () => {
	const root = makeTree({
		".git/HEAD": "",
		".aider.conf.yml": "read: AGENTS.md\n",
	});
	const resolutions = resolveLoadPaths({
		cwd: root,
		homeDir: EMPTY_HOME,
		clis: loadClis().filter(({ id }) => id === "aider"),
	});

	assert.deepEqual(
		pick(resolutions, "aider", "project").files.map(({ path }) => path),
		[join(root, ".aider.conf.yml")],
	);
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
			detect: {
				commands: ["fake-cli"],
				versionArgs: ["--version"],
				verifiedVersion: "1.0.0",
			},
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

test("Codex loads one non-empty instruction file per directory", () => {
	const root = makeTree({
		".git/HEAD": "",
		"AGENTS.override.md": "",
		"AGENTS.md": "root rules",
		"sub/AGENTS.override.md": "nested rules",
		"sub/AGENTS.md": "masked nested rules",
	});
	const resolutions = resolveLoadPaths({
		cwd: join(root, "sub"),
		homeDir: EMPTY_HOME,
		clis: loadClis(),
	});
	const project = pick(resolutions, "codex", "project");

	assert.deepEqual(
		project.files.map(({ path, loads }) => [path, loads]),
		[
			[join(root, "AGENTS.md"), true],
			[join(root, "sub", "AGENTS.override.md"), true],
			[join(root, "sub", "AGENTS.md"), false],
		],
	);
});

test("Codex global override wins only when it is non-empty", () => {
	const homeDir = makeTree({
		".codex/AGENTS.override.md": "",
		".codex/AGENTS.md": "global rules",
	});
	const resolutions = resolveLoadPaths({
		cwd: homeDir,
		homeDir,
		clis: loadClis(),
	});
	const user = pick(resolutions, "codex", "user");

	assert.deepEqual(
		user.files.map(({ path, loads }) => [path, loads]),
		[[join(homeDir, ".codex", "AGENTS.md"), true]],
	);
});

test("Gemini and Antigravity load their hierarchical default rule files", () => {
	const root = makeTree({
		".git/HEAD": "",
		"GEMINI.md": "root gemini",
		"AGENTS.md": "root agents",
		"sub/GEMINI.md": "nested gemini",
		"sub/AGENTS.md": "nested agents",
	});
	const resolutions = resolveLoadPaths({
		cwd: join(root, "sub"),
		homeDir: EMPTY_HOME,
		clis: loadClis().filter((cli) =>
			["gemini-cli", "antigravity-cli"].includes(cli.id),
		),
	});
	const gemini = pick(resolutions, "gemini-cli", "project");
	const antigravity = pick(resolutions, "antigravity-cli", "project");

	assert.deepEqual(
		gemini.files.map((file) => file.path),
		[join(root, "GEMINI.md"), join(root, "sub", "GEMINI.md")],
	);
	assert.deepEqual(
		antigravity.files.map((file) => file.path),
		[
			join(root, "GEMINI.md"),
			join(root, "AGENTS.md"),
			join(root, "sub", "GEMINI.md"),
			join(root, "sub", "AGENTS.md"),
		],
	);
	assert.ok(
		[...gemini.files, ...antigravity.files].every((file) => file.loads),
	);
});

test("Devin loads standard and explicitly always-on imported rules", () => {
	const root = makeTree({
		".git/HEAD": "",
		"AGENTS.md": "standard",
		".cursor/rules/always.mdc": "---\nalwaysApply: true\n---\ncursor",
		".cursor/rules/conditional.mdc": "---\ndescription: choose me\n---\ncursor",
		".windsurf/rules/always.md": "---\ntrigger: always_on\n---\nwindsurf",
		".windsurf/rules/manual.md": "---\ntrigger: manual\n---\nwindsurf",
		".windsurf/rules/body-spoof.md": "trigger: always_on",
	});
	const resolutions = resolveLoadPaths({
		cwd: root,
		homeDir: EMPTY_HOME,
		clis: loadClis().filter((cli) => cli.id === "devin-cli"),
	});
	const project = pick(resolutions, "devin-cli", "project");

	assert.deepEqual(
		project.files.map((file) => file.path),
		[
			join(root, "AGENTS.md"),
			join(root, ".cursor/rules/always.mdc"),
			join(root, ".windsurf/rules/always.md"),
		],
	);
	assert.ok(project.files.every((file) => file.loads));
});

test("OMP skips empty user context and sticky-rule files", () => {
	const homeDir = makeTree({
		".omp/agent/AGENTS.md": "",
		".omp/agent/RULES.md": "",
	});
	const omp = loadClis().filter((cli) => cli.id === "omp");
	const resolutions = resolveLoadPaths({ cwd: homeDir, homeDir, clis: omp });

	assert.deepEqual(pick(resolutions, "omp", "user").files, []);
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
	// rules at the same cli+scope merge into one resolution entry
	assert.equal(opencodeUsers.length, 1);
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

test("Cursor co-loads root instruction files but not nested copies", () => {
	const root = makeTree({
		".git/HEAD": "",
		"AGENTS.md": "root agents",
		"CLAUDE.md": "root claude",
		".cursorrules": "legacy root rules",
		"sub/AGENTS.md": "nested agents",
	});
	const cursor = oldCursor();
	const resolutions = resolveLoadPaths({
		cwd: join(root, "sub"),
		homeDir: EMPTY_HOME,
		clis: cursor,
	});

	assert.deepEqual(
		pick(resolutions, "cursor", "project").files.map(({ path, loads }) => [
			path,
			loads,
		]),
		[
			[join(root, "AGENTS.md"), true],
			[join(root, "CLAUDE.md"), true],
			[join(root, ".cursorrules"), true],
		],
	);
});

test("Cursor treats cwd as the project root outside git", () => {
	const cwd = makeTree({ "AGENTS.md": "rules" });
	const cursor = loadClis().filter((cli) => cli.id === "cursor");

	assert.deepEqual(
		pick(
			resolveLoadPaths({ cwd, homeDir: EMPTY_HOME, clis: cursor }),
			"cursor",
			"project",
		).files.map(({ path }) => path),
		[join(cwd, "AGENTS.md")],
	);
});

test("Copilot combines hierarchical rules with only root GitHub instructions", () => {
	const root = makeTree({
		".git/HEAD": "",
		"AGENTS.md": "root agents",
		".github/copilot-instructions.md": "root GitHub instructions",
		"packages/AGENTS.md": "package agents",
		"packages/.github/copilot-instructions.md": "nested GitHub instructions",
		"packages/app/.keep": "",
	});
	const copilot = loadClis().filter((cli) => cli.id === "copilot-cli");
	const files = pick(
		resolveLoadPaths({
			cwd: join(root, "packages", "app"),
			homeDir: EMPTY_HOME,
			clis: copilot,
		}),
		"copilot-cli",
		"project",
	).files;

	assert.deepEqual(
		files.map(({ path }) => path),
		[
			join(root, "AGENTS.md"),
			join(root, "packages", "AGENTS.md"),
			join(root, ".github", "copilot-instructions.md"),
		],
	);
});

test("Cline loads immediate rule-directory files from the working directory", () => {
	const root = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		"packages/app/AGENTS.md": "workspace",
		"packages/app/.clinerules/b.txt": "second",
		"packages/app/.clinerules/a.md": "first",
		"packages/app/.clinerules/hooks/ignored.md": "hook",
		"packages/app/.cline/rules/c.markdown": "third",
	});
	const cwd = join(root, "packages", "app");
	const cline = loadClis().filter((cli) => cli.id === "cline-cli");
	const files = pick(
		resolveLoadPaths({ cwd, homeDir: EMPTY_HOME, clis: cline }),
		"cline-cli",
		"project",
	).files;

	assert.deepEqual(
		files.map(({ path }) => path),
		[
			join(cwd, "AGENTS.md"),
			join(cwd, ".clinerules", "a.md"),
			join(cwd, ".clinerules", "b.txt"),
			join(cwd, ".cline", "rules", "c.markdown"),
		],
	);
	assert.ok(
		files.every(({ loads, reason }) => loads && reason === "working directory"),
	);
});

test("Goose co-loads global and Git-root-to-cwd context files", () => {
	const root = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		".goosehints": "root hints",
		"AGENTS.md": "root agents",
		"packages/AGENTS.md": "package agents",
		"packages/app/.goosehints": "app hints",
	});
	const homeDir = makeTree({
		".config/goose/.goosehints": "global hints",
		".config/goose/AGENTS.md": "global agents",
		".agents/AGENTS.md": "shared agents",
	});
	const resolutions = resolveLoadPaths({
		cwd: join(root, "packages", "app"),
		homeDir,
		clis: loadClis().filter((cli) => cli.id === "goose"),
	});

	assert.deepEqual(
		pick(resolutions, "goose", "project").files.map(({ path }) => path),
		[
			join(root, ".goosehints"),
			join(root, "AGENTS.md"),
			join(root, "packages", "AGENTS.md"),
			join(root, "packages", "app", ".goosehints"),
		],
	);
	assert.deepEqual(
		pick(resolutions, "goose", "user").files.map(({ path }) => path),
		[
			join(homeDir, ".config", "goose", ".goosehints"),
			join(homeDir, ".config", "goose", "AGENTS.md"),
			join(homeDir, ".agents", "AGENTS.md"),
		],
	);
});

test("Continue loads cwd agent precedence and only always-applied Markdown rules", () => {
	const cwd = makeTree({
		"AGENTS.md": "primary",
		"AGENT.md": "masked",
		".continue/rules/always.md":
			"---\nname: always\nalwaysApply: true\n---\nalways body\n",
		".continue/rules/default.md": "default body\nalwaysApply: false\n",
		".continue/rules/conditional.md":
			"---\nname: conditional\nglobs:\n  - src/**\n---\nconditional body\n",
		".continue/rules/disabled.md":
			"---\nname: disabled\nalwaysApply: false\n---\ndisabled body\n",
		".continue/rules/invokable.md":
			"---\nname: invoke\ninvokable: true\n---\ninvoke body\n",
		".continue/rules/empty.md": "---\nname: empty\n---\n",
	});
	const homeDir = makeTree({
		".continue/rules/user.md": "user body\n",
		".continue/config.yaml": "name: local\nrules:\n  - inline rule\n",
	});
	const resolutions = resolveLoadPaths({
		cwd,
		homeDir,
		clis: loadClis().filter((cli) => cli.id === "continue-cli"),
	});

	assert.deepEqual(
		pick(resolutions, "continue-cli", "project").files.map(
			({ path, loads }) => [path, loads],
		),
		[
			[join(cwd, "AGENTS.md"), true],
			[join(cwd, "AGENT.md"), false],
			[join(cwd, ".continue/rules/always.md"), true],
			[join(cwd, ".continue/rules/default.md"), true],
		],
	);
	assert.deepEqual(
		pick(resolutions, "continue-cli", "user").files.map(({ path }) => path),
		[
			join(homeDir, ".continue/rules/user.md"),
			join(homeDir, ".continue/config.yaml"),
		],
	);
});

test("Cline still loads a legacy .clinerules file", () => {
	const cwd = makeTree({ ".clinerules": "legacy rules" });
	const files = pick(
		resolveLoadPaths({
			cwd,
			homeDir: EMPTY_HOME,
			clis: loadClis().filter((cli) => cli.id === "cline-cli"),
		}),
		"cline-cli",
		"project",
	).files;

	assert.deepEqual(
		files.map(({ path }) => path),
		[join(cwd, ".clinerules")],
	);
});

test("Pi concatenates one context file per directory with AGENTS precedence", () => {
	const root = makeTree({
		"AGENTS.md": "root",
		"packages/CLAUDE.md": "package",
		"packages/app/AGENTS.md": "cwd",
	});
	const cwd = join(root, "packages", "app");
	linkSync(join(cwd, "AGENTS.md"), join(cwd, "CLAUDE.md"));
	const homeDir = makeTree({
		".pi/agent/AGENTS.md": "user",
		".pi/agent/CLAUDE.md": "masked user",
	});
	const resolutions = resolveLoadPaths({
		cwd,
		homeDir,
		clis: loadClis().filter((cli) => cli.id === "pi"),
	});

	assert.deepEqual(
		pick(resolutions, "pi", "project").files.map(({ path, loads }) => [
			path,
			loads,
		]),
		[
			[join(root, "AGENTS.md"), true],
			[join(root, "packages", "CLAUDE.md"), true],
			[join(cwd, "AGENTS.md"), true],
			[join(cwd, "CLAUDE.md"), false],
		],
	);
	assert.deepEqual(
		pick(resolutions, "pi", "user").files.map(({ path, loads }) => [
			path,
			loads,
		]),
		[
			[join(homeDir, ".pi", "agent", "AGENTS.md"), true],
			[join(homeDir, ".pi", "agent", "CLAUDE.md"), false],
		],
	);
});

test("Kiro loads workspace-root and global steering AGENTS files", () => {
	const root = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		"AGENTS.md": "workspace",
		"packages/app/AGENTS.md": "nested",
	});
	const homeDir = makeTree({ ".kiro/steering/AGENTS.md": "global" });
	const resolutions = resolveLoadPaths({
		cwd: join(root, "packages", "app"),
		homeDir,
		clis: loadClis().filter((cli) => cli.id === "kiro-cli"),
	});

	assert.deepEqual(
		pick(resolutions, "kiro-cli", "project").files.map(({ path }) => path),
		[join(root, "AGENTS.md")],
	);
	assert.deepEqual(
		pick(resolutions, "kiro-cli", "user").files.map(({ path }) => path),
		[join(homeDir, ".kiro", "steering", "AGENTS.md")],
	);
});

test("Qwen co-loads hierarchical, local, and global instruction files", () => {
	const parent = makeTree({
		"QWEN.md": "parent qwen",
		"AGENTS.md": "parent agents",
		"repo/.git/HEAD": "ref: refs/heads/main",
		"repo/QWEN.md": "root qwen",
		"repo/AGENTS.md": "root agents",
		"repo/.qwen/QWEN.local.md": "local",
		"repo/packages/app/QWEN.md": "nested qwen",
		"repo/packages/app/AGENTS.md": "nested agents",
	});
	const root = join(parent, "repo");
	const homeDir = makeTree({
		".qwen/QWEN.md": "global qwen",
		".qwen/AGENTS.md": "global agents",
	});
	const resolutions = resolveLoadPaths({
		cwd: join(root, "packages", "app"),
		homeDir,
		clis: loadClis().filter((cli) => cli.id === "qwen-code"),
	});

	assert.deepEqual(
		pick(resolutions, "qwen-code", "project").files.map(({ path, loads }) => [
			path,
			loads,
		]),
		[
			[join(parent, "QWEN.md"), true],
			[join(root, "QWEN.md"), true],
			[join(root, "packages", "app", "QWEN.md"), true],
			[join(parent, "AGENTS.md"), true],
			[join(root, "AGENTS.md"), true],
			[join(root, "packages", "app", "AGENTS.md"), true],
			[join(root, ".qwen", "QWEN.local.md"), true],
		],
	);
	assert.deepEqual(
		pick(resolutions, "qwen-code", "user").files.map(({ path, loads }) => [
			path,
			loads,
		]),
		[
			[join(homeDir, ".qwen", "QWEN.md"), true],
			[join(homeDir, ".qwen", "AGENTS.md"), true],
		],
	);
});

test("Kilo loads the first instruction filename across ancestors and migrated rules", () => {
	const root = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		"AGENTS.md": "root agents",
		"CLAUDE.md": "masked root claude",
		"packages/AGENTS.md": "package agents",
		"packages/app/CLAUDE.md": "masked nested claude",
		"packages/app/.kilo/rules/a.md": "canonical rules",
		"packages/app/.kilocode/rules/b.md": "legacy rules",
		"packages/app/.kilocoderules": "legacy file",
	});
	const homeDir = makeTree({
		".config/kilo/AGENTS.md": "global agents",
		".claude/CLAUDE.md": "masked global claude",
	});
	const resolutions = resolveLoadPaths({
		cwd: join(root, "packages", "app"),
		homeDir,
		clis: loadClis().filter((cli) => cli.id === "kilo-code"),
	});

	assert.deepEqual(
		pick(resolutions, "kilo-code", "project").files.map(({ path, loads }) => [
			path,
			loads,
		]),
		[
			[join(root, "packages", "app", "CLAUDE.md"), false],
			[join(root, "packages", "AGENTS.md"), true],
			[join(root, "AGENTS.md"), true],
			[join(root, "CLAUDE.md"), false],
			[join(root, "packages", "app", ".kilo", "rules", "a.md"), true],
			[join(root, "packages", "app", ".kilocode", "rules", "b.md"), true],
			[join(root, "packages", "app", ".kilocoderules"), true],
		],
	);
	assert.deepEqual(
		pick(resolutions, "kilo-code", "user").files.map(({ path, loads }) => [
			path,
			loads,
		]),
		[
			[join(homeDir, ".config", "kilo", "AGENTS.md"), true],
			[join(homeDir, ".claude", "CLAUDE.md"), false],
		],
	);
});

test("Crush loads cwd context, recursive Cursor rules, and global context", () => {
	const root = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		"AGENTS.md": "root rules do not load from a nested cwd",
		"packages/app/CLAUDE.local.md": "local claude",
		"packages/app/AGENTS.md": "local agents",
		"packages/app/.cursor/rules/base.txt": "base",
		"packages/app/.cursor/rules/deep/rule.md": "deep",
	});
	const homeDir = makeTree({
		".config/crush/CRUSH.md": "global crush",
		".config/AGENTS.md": "global agents",
	});
	const resolutions = resolveLoadPaths({
		cwd: join(root, "packages", "app"),
		homeDir,
		clis: loadClis().filter((cli) => cli.id === "crush"),
	});

	assert.deepEqual(
		pick(resolutions, "crush", "project").files.map(({ path }) => path),
		[
			join(root, "packages", "app", "CLAUDE.local.md"),
			join(root, "packages", "app", "AGENTS.md"),
			join(root, "packages", "app", ".cursor", "rules", "base.txt"),
			join(root, "packages", "app", ".cursor", "rules", "deep", "rule.md"),
		],
	);
	assert.deepEqual(
		pick(resolutions, "crush", "user").files.map(({ path }) => path),
		[
			join(homeDir, ".config", "crush", "CRUSH.md"),
			join(homeDir, ".config", "AGENTS.md"),
		],
	);
});

test("Kimi loads brand and portable rules from user through the Git hierarchy", () => {
	const root = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		".kimi-code/AGENTS.md": "root brand",
		"AGENTS.md": "root portable",
		"packages/.kimi-code/AGENTS.md": "package brand",
		"packages/AGENTS.md": "package portable",
		"packages/app/.kimi-code/AGENTS.md": "app brand",
		"packages/app/AGENTS.md": "app portable",
	});
	const homeDir = makeTree({
		".kimi-code/AGENTS.md": "user brand",
		".agents/AGENTS.md": "user portable",
	});
	const resolutions = resolveLoadPaths({
		cwd: join(root, "packages", "app"),
		homeDir,
		clis: loadClis().filter((cli) => cli.id === "kimi-code"),
	});
	/** @param {"project" | "user"} scope */
	const loaded = (scope) =>
		resolutions
			.filter((entry) => entry.cli === "kimi-code" && entry.scope === scope)
			.flatMap((entry) => entry.files)
			.filter(({ loads }) => loads)
			.map(({ path }) => path);

	assert.deepEqual(loaded("user"), [
		join(homeDir, ".kimi-code", "AGENTS.md"),
		join(homeDir, ".agents", "AGENTS.md"),
	]);
	assert.deepEqual(loaded("project"), [
		join(root, ".kimi-code", "AGENTS.md"),
		join(root, "packages", ".kimi-code", "AGENTS.md"),
		join(root, "packages", "app", ".kimi-code", "AGENTS.md"),
		join(root, "AGENTS.md"),
		join(root, "packages", "AGENTS.md"),
		join(root, "packages", "app", "AGENTS.md"),
	]);
});

test("Command Code loads additive user and cwd rules with project fallback precedence", () => {
	const root = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		"AGENTS.md": "root rules must not load from nested cwd",
		"packages/app/AGENTS.md": "cwd rules",
		"packages/app/.commandcode/AGENTS.md": "shadowed cwd fallback",
	});
	const homeDir = makeTree({
		".commandcode/AGENTS.md": "user rules",
	});
	const resolutions = resolveLoadPaths({
		cwd: join(root, "packages", "app"),
		homeDir,
		clis: loadClis().filter((cli) => cli.id === "command-code"),
	});

	assert.deepEqual(
		pick(resolutions, "command-code", "project").files.map(
			({ path, loads }) => [path, loads],
		),
		[
			[join(root, "packages", "app", "AGENTS.md"), true],
			[join(root, "packages", "app", ".commandcode", "AGENTS.md"), false],
		],
	);
	assert.deepEqual(
		pick(resolutions, "command-code", "user").files.map(({ path }) => path),
		[join(homeDir, ".commandcode", "AGENTS.md")],
	);
});
