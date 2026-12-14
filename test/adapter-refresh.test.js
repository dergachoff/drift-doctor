import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { checkHooks, inspectHooks } from "../lib/checks/hooks.js";
import { resolveLoadPaths } from "../lib/checks/load-paths.js";
import { inspectMcp } from "../lib/checks/mcp.js";
import { checkShadowing } from "../lib/checks/shadowing.js";
import { inspectSkills } from "../lib/checks/skills.js";
import { loadClis, resolveCliVersion } from "../lib/data/clis.js";
import { makeTree } from "./helpers.js";

/** @param {string} id @param {string} version */
function adapter(id, version) {
	const entry = loadClis().find((cli) => cli.id === id);
	assert.ok(entry);
	const resolved = resolveCliVersion(entry, version);
	assert.ok(resolved);
	return resolved;
}

test("new hook events are validated while older contracts remain versioned", () => {
	for (const { id, current, old, path, events } of [
		{
			id: "claude-code",
			current: "2.1.346",
			old: "2.1.263",
			path: ".claude/settings.json",
			events: ["PreSkillShellCommand", "Interrupt"],
		},
		{
			id: "codex",
			current: "0.177.4",
			old: "0.153.4",
			path: ".codex/hooks.json",
			events: ["PreModelRequest", "PostModelRequest"],
		},
		{
			id: "claude-code",
			current: "2.1.263",
			old: "2.1.220",
			path: ".claude/settings.json",
			events: ["PreModelSwitch", "PostModelSwitch"],
		},
		{
			id: "codex",
			current: "0.153.4",
			old: "0.146.0",
			path: ".codex/hooks.json",
			events: ["Interrupt"],
		},
	]) {
		for (const event of events) {
			const cwd = makeTree({
				[path]: JSON.stringify({
					hooks: {
						[event]: [
							{ hooks: [{ type: "command", command: "node ./missing.js" }] },
						],
					},
				}),
			});
			const inspect = (/** @type {string} */ version) =>
				checkHooks({
					cwd,
					homeDir: cwd,
					clis: [adapter(id, version)],
					pathEnv: "",
				});
			assert.ok(
				inspect(current).some((finding) => finding.kind === "missing-script"),
				`${id} ${event} should reach command validation`,
			);
			assert.ok(
				inspect(old).some((finding) => finding.kind === "unknown-event"),
				`${id} ${event} should remain unknown in old contract`,
			);
		}
	}
});

test("DirectoryAdded is recognized in Claude 2.1.220 as well as the refreshed version", () => {
	const cwd = makeTree({
		".claude/settings.json": '{"hooks":{"DirectoryAdded":null}}',
	});
	for (const version of ["2.1.220", "2.1.263"]) {
		const findings = checkHooks({
			cwd,
			homeDir: cwd,
			clis: [adapter("claude-code", version)],
			pathEnv: "",
		});
		assert.ok(findings.some((finding) => finding.kind === "invalid-entry"));
		assert.ok(!findings.some((finding) => finding.kind === "unknown-event"));
	}
});

test("Cline discovers its additional home rules directory only in the new contract", () => {
	const homeDir = makeTree({
		"Cline/Rules/team.md": "Use focused tests.",
		"Documents/Cline/Rules/style.txt": "Use plain names.",
	});
	const cwd = makeTree({});
	const paths = (/** @type {string} */ version) =>
		resolveLoadPaths({
			cwd,
			homeDir,
			clis: [adapter("cline-cli", version)],
		}).flatMap((resolution) =>
			resolution.files.filter((file) => file.loads).map((file) => file.path),
		);
	assert.ok(paths("3.0.61").includes(join(homeDir, "Cline/Rules/team.md")));
	assert.ok(
		paths("3.0.61").includes(join(homeDir, "Documents/Cline/Rules/style.txt")),
	);
	assert.ok(!paths("3.0.47").includes(join(homeDir, "Cline/Rules/team.md")));
	assert.ok(
		paths("3.0.47").includes(join(homeDir, "Documents/Cline/Rules/style.txt")),
	);
});

test("Claude defaults to AGENTS files only when the whole project walk lacks Claude rules", () => {
	const homeDir = makeTree({
		".claude/CLAUDE.md": "personal",
		"repo/AGENTS.md": "shared",
		"repo/app/.claude/AGENTS.md": "nested",
		"other/.claude/CLAUDE.md": "parent",
		"other/app/AGENTS.md": "ignored",
	});
	const project = (/** @type {string} */ dir, version = "2.1.346") =>
		resolveLoadPaths({
			cwd: join(homeDir, dir, "app"),
			homeDir,
			clis: [adapter("claude-code", version)],
		})
			.find((r) => r.scope === "project")
			?.files.map((f) => [f.path, f.loads]);
	assert.deepEqual(project("repo"), [
		[join(homeDir, "repo/AGENTS.md"), true],
		[join(homeDir, "repo/app/.claude/AGENTS.md"), true],
	]);
	assert.deepEqual(project("repo", "2.1.263"), []);
	assert.deepEqual(project("other"), [
		[join(homeDir, "other/.claude/CLAUDE.md"), true],
		[join(homeDir, "other/app/AGENTS.md"), false],
	]);
});

test("OpenCode chooses a filename across the worktree and reads nested local skills", () => {
	const homeDir = makeTree({
		"repo/.git/HEAD": "",
		"repo/AGENTS.md": "root",
		"repo/app/CLAUDE.md": "nearer",
		"repo/app/CONTEXT.md": "legacy",
		"repo/.opencode/skills/group/SKILL.md": "---\nname: group\n---",
		"repo/.opencode/skills/group/review/SKILL.md": "---\nname: review\n---",
		"repo/app/.agents/skills/lint/SKILL.md": "---\nname: lint\n---",
		".claude/skills/docs/SKILL.md": "---\nname: docs\n---",
	});
	const cwd = join(homeDir, "repo/app");
	const paths = (/** @type {string} */ version) =>
		resolveLoadPaths({
			cwd,
			homeDir,
			clis: [adapter("opencode", version)],
		}).flatMap((r) => r.files.filter((f) => f.loads).map((f) => f.path));
	assert.deepEqual(paths("1.19.6"), [join(homeDir, "repo/AGENTS.md")]);
	assert.deepEqual(paths("1.18.9"), [join(cwd, "CLAUDE.md")]);
	assert.deepEqual(
		checkShadowing({
			projectDirs: [cwd, join(homeDir, "repo")],
			homeDir,
			clis: [adapter("opencode", "1.19.6")],
		}),
		[],
	);
	const result = inspectSkills({
		cwd,
		homeDir,
		clis: [adapter("opencode", "1.19.6")],
	});
	assert.deepEqual(result.skills.map((s) => [s.name, s.scope]).sort(), [
		["docs", "user"],
		["group", "project"],
		["lint", "project"],
		["review", "project"],
	]);
});

test("OpenCode distinguishes MCP envelopes, timeout settings, and literal server names", () => {
	const cwd = makeTree({
		".git/HEAD": "",
		"opencode.jsonc": JSON.stringify({
			mcp: {
				timeout: { catalog: 2000 },
				same: { type: "local", command: ["node"] },
				servers: {
					same: { type: "local", command: ["wrong"] },
					timeout: { type: "local", command: ["node"] },
					off: { type: "local", command: ["missing"], disabled: true },
					nested: { type: "local", command: ["node"] },
				},
			},
		}),
		".opencode/opencode.json": JSON.stringify({
			mcp: {
				servers: { type: "local", command: ["node"] },
				timeout: { type: "local", command: ["node"] },
			},
		}),
	});
	const result = inspectMcp({
		cwd,
		homeDir: makeTree({}),
		pathEnv: makeTree({ node: "" }),
		clis: [adapter("opencode", "1.19.6")],
	});
	assert.deepEqual(result.findings, []);
	assert.deepEqual(result.servers.map((s) => s.name).sort(), [
		"nested",
		"same",
		"servers",
		"timeout",
		"timeout",
	]);
	assert.equal(
		result.servers.find((s) => s.name === "nested")?.evidence.pointer,
		"/mcp/servers/nested",
	);
	assert.deepEqual(
		result.disabled.map((s) => s.name),
		["off"],
	);
});

test("OMP includes workspace rules above a repo, stopping before home and skipping hidden directories", () => {
	const homeDir = makeTree({
		"AGENTS.md": "personal",
		"work/AGENTS.md": "workspace",
		"work/.hidden/AGENTS.md": "ignored",
		"work/.hidden/repo/.git/HEAD": "",
		"work/.hidden/repo/AGENTS.md": "repo",
	});
	const cwd = join(homeDir, "work/.hidden/repo");
	const paths = (/** @type {string} */ version, home = homeDir) =>
		resolveLoadPaths({
			cwd,
			homeDir: home,
			clis: [adapter("omp", version)],
		}).flatMap((r) => r.files.map((f) => f.path));
	const repo = join(cwd, "AGENTS.md");
	assert.deepEqual(paths("17.2.15"), [join(homeDir, "work/AGENTS.md"), repo]);
	assert.deepEqual(paths("17.2.0"), [repo]);
	assert.deepEqual(paths("17.2.15", makeTree({})), [repo]);
});

test("VS Code maps native aliases and respects the Claude hook file disable flag", () => {
	const cwd = makeTree({
		".git/HEAD": "",
		".github/hooks/main.json": JSON.stringify({
			hooks: {
				userPromptTransformed: [{ command: "node ./missing.js" }],
				Stop: [{ command: "node ./superseded.js" }],
				agentStop: [
					{
						hooks: [
							{ command: "node ./stop.js", osx: "", windows: "", linux: "" },
							{ type: "prompt", command: "node ./ignored.js" },
						],
					},
				],
			},
		}),
		".claude/settings.json": JSON.stringify({
			disableAllHooks: true,
			hooks: {
				SessionStart: [
					{ hooks: [{ type: "command", command: "node ./ignored.js" }] },
				],
			},
		}),
		".claude/settings.local.json": JSON.stringify({
			hooks: {
				agentStop: [{ command: "node ./ignored.js" }],
				ErrorOccurred: [{ command: "node ./error.js" }],
			},
		}),
	});
	for (const version of ["1.148.0", "1.150.0"]) {
		const result = inspectHooks({
			cwd,
			homeDir: makeTree({}),
			pathEnv: makeTree({ node: "" }),
			clis: [adapter("vscode", version)],
		});
		assert.deepEqual(result.events.map((e) => e.event).sort(), [
			"ErrorOccurred",
			"Stop",
			"UserPromptTransformed",
		]);
		assert.deepEqual(
			result.findings.map((f) => f.kind),
			Array(3).fill("missing-script"),
		);
		assert.ok(
			result.findings.some(
				(f) => f.evidence[0].pointer === "/hooks/agentStop/0/hooks/0/command",
			),
		);
	}
});
