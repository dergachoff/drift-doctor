import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
	checkHooks,
	flatHookCommand,
	hookCommand,
	hookFileCommand,
	inspectHooks,
} from "../../lib/checks/hooks.js";
import { loadClis, resolveCliVersion } from "../../lib/data/clis.js";
import { makeTree } from "../helpers.js";

const EMPTY_HOME = join(tmpdir(), "drift-doctor-no-such-home");
const EMPTY_PATH = join(tmpdir(), "drift-doctor-empty-path");

/**
 * @param {string} cwd
 * @param {string} [homeDir]
 * @param {string} [pathEnv]
 */
function run(cwd, homeDir = EMPTY_HOME, pathEnv = EMPTY_PATH) {
	return checkHooks({
		cwd,
		homeDir,
		clis: loadClis().filter((cli) => cli.id === "claude-code"),
		pathEnv,
	});
}

/**
 * @param {string} command
 * @param {string} [event]
 */
function settings(command, event = "PreToolUse") {
	return JSON.stringify({
		hooks: {
			[event]: [{ matcher: "Bash", hooks: [{ type: "command", command }] }],
		},
	});
}

/**
 * @param {string} cwd
 * @param {string} content
 */
function writeSettings(cwd, content) {
	mkdirSync(join(cwd, ".claude"), { recursive: true });
	writeFileSync(join(cwd, ".claude/settings.json"), content);
}

test("invalid JSON settings file is a parse-error finding", () => {
	const cwd = makeTree({ ".claude/settings.json": "{ not json" });
	const findings = run(cwd);
	assert.equal(findings.length, 1);
	assert.equal(findings[0].kind, "parse-error");
});

test("hooks key that is not an object is an invalid-entry finding", () => {
	const cwd = makeTree({
		".claude/settings.json": JSON.stringify({ hooks: "nope" }),
	});
	const findings = run(cwd);
	assert.equal(findings.length, 1);
	assert.equal(findings[0].kind, "invalid-entry");
});

test("hook event handlers must be a list", () => {
	const cwd = makeTree({
		".claude/settings.json": JSON.stringify({ hooks: { PreToolUse: {} } }),
	});
	const findings = run(cwd);

	assert.equal(findings.length, 1);
	assert.equal(findings[0].kind, "invalid-entry");
});

test("nested hook maps honor activation and process handlers", () => {
	/** @type {import("../../lib/data/clis.js").CliEntry} */
	const cli = {
		id: "nested-test",
		name: "Nested test",
		verified: "2026-07-31",
		sources: ["https://example.com"],
		detect: {
			commands: ["nested-test"],
			versionArgs: ["--version"],
			verifiedVersion: "1",
		},
		rules: [],
		hooks: {
			shape: "event-matchers",
			events: ["PreToolUse"],
			commandTypes: ["process"],
			locations: [
				{
					scope: "project",
					path: ".zcode/config.json",
					hooksPath: ["hooks", "events"],
					enabledPath: ["hooks", "enabled"],
				},
			],
		},
	};
	const cwd = makeTree({
		".zcode/config.json": JSON.stringify({
			hooks: {
				enabled: false,
				events: {
					PreToolUse: [{ hooks: [{ type: "process", command: "missing" }] }],
				},
			},
		}),
	});

	assert.deepEqual(
		inspectHooks({ cwd, homeDir: EMPTY_HOME, clis: [cli], pathEnv: "" }),
		{ events: [], incompleteClis: [], findings: [] },
	);
	writeFileSync(
		join(cwd, ".zcode", "config.json"),
		JSON.stringify({
			hooks: {
				enabled: true,
				events: {
					PreToolUse: [
						{
							hooks: [
								{ type: "process", command: "node", args: ["missing.js"] },
							],
						},
					],
				},
			},
		}),
	);
	const report = inspectHooks({
		cwd,
		homeDir: EMPTY_HOME,
		clis: [cli],
		pathEnv: makeTree({ node: "" }),
	});

	assert.deepEqual(
		report.events.map(({ cli, event }) => ({ cli, event })),
		[{ cli: "nested-test", event: "PreToolUse" }],
	);
	assert.equal(report.findings.length, 1);
	assert.equal(report.findings[0].kind, "missing-script");
	assert.deepEqual(report.findings[0].evidence, [
		{
			path: join(cwd, ".zcode", "config.json"),
			pointer: "/hooks/events/PreToolUse/0/hooks/0/command",
		},
	]);
});

test("hook inspection inventories valid events and marks unreadable coverage", () => {
	const handler = [{ hooks: [{ type: "command", command: "node" }] }];
	const cwd = makeTree({
		".codex/hooks.json": JSON.stringify({
			hooks: { PreToolUse: handler, FakeEvent: handler },
		}),
		".claude/settings.json": "{ not json",
	});
	const report = inspectHooks({
		cwd,
		homeDir: EMPTY_HOME,
		clis: loadClis().filter((cli) => ["codex", "claude-code"].includes(cli.id)),
		pathEnv: EMPTY_PATH,
	});

	assert.deepEqual(
		report.events.map(({ cli, event }) => ({ cli, event })),
		[{ cli: "codex", event: "PreToolUse" }],
	);
	assert.deepEqual(report.incompleteClis, ["claude-code"]);
});

test("removed event key is flagged with its issue URL", () => {
	const cwd = makeTree({
		".claude/settings.json": JSON.stringify({ hooks: { PreMessageSend: [] } }),
	});
	const findings = run(cwd);
	assert.equal(findings.length, 1);
	assert.equal(findings[0].kind, "removed-key");
	assert.equal(findings[0].event, "PreMessageSend");
	assert.match(findings[0].message, /claude-code\/issues\/45688/);
	assert.equal(findings[0].evidence[0].pointer, "/hooks/PreMessageSend");
});

test("unknown event is flagged with the docs URL", () => {
	const cwd = makeTree({
		".claude/settings.json": JSON.stringify({ hooks: { FakeEvent: [] } }),
	});
	const findings = run(cwd);
	assert.equal(findings.length, 1);
	assert.equal(findings[0].kind, "unknown-event");
	assert.match(findings[0].message, /code\.claude\.com/);
});

test("Cursor command hooks resolve user scripts from the config directory", () => {
	const cwd = makeTree({});
	const homeDir = makeTree({
		".cursor/hooks.json": JSON.stringify({
			version: 1,
			hooks: {
				sessionStart: [{ command: "node ./hooks/run.js" }],
			},
		}),
		".cursor/hooks/run.js": "",
	});
	const cursor = loadClis().find((cli) => cli.id === "cursor");
	const resolved = cursor
		? resolveCliVersion(cursor, "2026.07.23-e383d2b")
		: null;
	const pathEnv = makeTree({ node: "" });

	assert.deepEqual(
		checkHooks({
			cwd,
			homeDir,
			clis: resolved ? [resolved] : [],
			pathEnv,
		}),
		[],
	);
});

test("quoted paths with spaces stay one token", () => {
	const binDir = makeTree({ bash: "" });
	const cwd = makeTree({
		"hooks dir/ok.sh": "#!/usr/bin/env bash\n",
	});
	writeSettings(cwd, settings(`bash "${cwd}/hooks dir/ok.sh"`));
	assert.deepEqual(run(cwd, EMPTY_HOME, binDir), []);
	writeSettings(cwd, settings(`bash "${cwd}/hooks dir/missing.sh"`));
	const findings = run(cwd, EMPTY_HOME, binDir);
	assert.equal(findings.length, 1);
	assert.equal(findings[0].kind, "missing-script");
	assert.match(findings[0].message, /hooks dir\/missing\.sh/);
});

test("exec form: command is the program, args are checked verbatim", () => {
	const cwd = makeTree({ "hooks/ok.sh": "#!/usr/bin/env bash\n" });
	const hooks = {
		PreToolUse: [
			{
				matcher: "Bash",
				hooks: [
					{
						type: "command",
						command: "node",
						args: [join(cwd, "hooks/missing.js"), "-e"],
					},
				],
			},
		],
	};
	writeSettings(cwd, JSON.stringify({ hooks }));
	const binDir = makeTree({ node: "" });
	const findings = run(cwd, EMPTY_HOME, binDir);
	assert.equal(findings.length, 1);
	assert.equal(findings[0].kind, "missing-script");
});

test("hook program not on PATH is flagged; on PATH is not", () => {
	const binDir = makeTree({ "real-bin": "" });
	const cwd = makeTree({
		".claude/settings.json": settings("no-such-binary-xyz --flag"),
		".claude/settings.local.json": settings("real-bin --flag"),
	});
	const findings = run(cwd, EMPTY_HOME, binDir);
	assert.equal(findings.length, 1);
	assert.equal(findings[0].kind, "missing-binary");
	assert.match(findings[0].message, /no-such-binary-xyz/);
});

test("env assignments before the program are skipped", () => {
	const binDir = makeTree({ "real-bin": "" });
	const cwd = makeTree({
		".claude/settings.json": settings("FOO=bar BAR=1 real-bin"),
	});
	assert.deepEqual(run(cwd, EMPTY_HOME, binDir), []);
});

test("missing program path and missing path argument are flagged", () => {
	const cwd = makeTree({
		".claude/settings.json": settings("./hooks/run.sh"),
		".claude/settings.local.json": settings(
			"bash scripts/hook.sh --token SENTINEL_SECRET",
		),
	});
	const findings = run(cwd);
	const missing = findings.filter((f) => f.kind === "missing-script");
	assert.equal(missing.length, 2);
	assert.ok(
		missing.every(
			(finding) =>
				finding.evidence[0].pointer === "/hooks/PreToolUse/0/hooks/0/command",
		),
	);
	assert.doesNotMatch(JSON.stringify(findings), /SENTINEL_SECRET/);
});

test("redirect targets and variable tokens are not flagged", () => {
	const binDir = makeTree({ bash: "" });
	const cwd = makeTree({
		".claude/settings.json": settings(
			"bash scripts/ok.sh > /nonexistent-dir-xyz/out.log 2>> err.log",
		),
		"scripts/ok.sh": "#!/usr/bin/env bash\n",
	});
	assert.deepEqual(run(cwd, EMPTY_HOME, binDir), []);
});

test("shell expressions and globs are not treated as missing scripts", () => {
	const binDir = makeTree({ bash: "", jq: "" });
	const commands = [
		"jq -r '.tool_response.filePath // .tool_input.file_path' | { read -r f; case \"$f\" in */app/*.ts|*/server/*.tsx) true ;; */api/*.py) true ;; esac; }; echo changed | grep -q '^api/'",
		"bash -c './hooks/missing.sh'",
	];
	for (const command of commands) {
		const cwd = makeTree({ ".claude/settings.json": settings(command) });
		assert.deepEqual(run(cwd, EMPTY_HOME, binDir), [], command);
	}
});

test("Windows interpreter script arguments are checked", () => {
	const binDir = makeTree({ "cmd.exe": "", "powershell.exe": "" });
	/** @type {Array<[string, number]>} */
	const cases = [
		[String.raw`powershell.exe -File C:\hooks\missing.ps1`, 1],
		[String.raw`cmd.exe /c C:\hooks\missing.cmd`, 1],
		[String.raw`powershell.exe -c C:\hooks\inline.ps1`, 0],
	];
	for (const [command, expected] of cases) {
		const cwd = makeTree({ ".claude/settings.json": settings(command) });
		const findings = run(cwd, EMPTY_HOME, binDir);
		assert.equal(findings.length, expected, command);
		assert.ok(findings.every((finding) => finding.kind === "missing-script"));
	}
});

test("non-executable program is flagged", {
	skip: process.platform === "win32",
}, () => {
	const cwd = makeTree({ "hooks/run.sh": "#!/usr/bin/env bash\n" });
	writeSettings(cwd, settings(join(cwd, "hooks/run.sh")));
	const findings = run(cwd, EMPTY_HOME, EMPTY_PATH);
	assert.equal(findings.length, 1);
	assert.equal(findings[0].kind, "not-executable");
});

test("missing shebang interpreter is flagged", () => {
	const binDir = makeTree({ node: "" });
	const cwd = makeTree({
		"hooks/bad.sh": "#!/usr/bin/env no-such-interp-xyz\n",
		"hooks/also-bad": "#!/nonexistent/ruby\n",
		"hooks/good.js": "#!/usr/bin/env node\n",
	});
	chmodSync(join(cwd, "hooks/bad.sh"), 0o755);
	chmodSync(join(cwd, "hooks/also-bad"), 0o755);
	chmodSync(join(cwd, "hooks/good.js"), 0o755);
	const events = ["PreToolUse", "PostToolUse", "Stop"];
	const hooks = Object.fromEntries(
		[
			join(cwd, "hooks/bad.sh"),
			join(cwd, "hooks/also-bad"),
			join(cwd, "hooks/good.js"),
		].map((cmd, i) => [
			events[i],
			[{ matcher: "*", hooks: [{ type: "command", command: cmd }] }],
		]),
	);
	writeSettings(cwd, JSON.stringify({ hooks }));
	const findings = run(cwd, EMPTY_HOME, binDir);
	assert.equal(findings.length, 2);
	assert.ok(findings.every((f) => f.kind === "missing-interpreter"));
});

test("prompt hooks and clean command hooks produce no findings", () => {
	const binDir = makeTree({ npx: "" });
	const cwd = makeTree({
		".claude/settings.json": JSON.stringify({
			hooks: {
				PreToolUse: [
					{ matcher: "Write", hooks: [{ type: "prompt", prompt: "check" }] },
					{
						matcher: "Bash",
						hooks: [{ type: "command", command: "npx -y some-check" }],
					},
				],
			},
		}),
	});
	assert.deepEqual(run(cwd, EMPTY_HOME, binDir), []);
});

test("user-scope settings are read from the home dir", () => {
	const cwd = makeTree({});
	const homeDir = makeTree({
		".claude/settings.json": settings("no-such-binary-xyz"),
	});
	const findings = run(cwd, homeDir);
	assert.equal(findings.length, 1);
	assert.equal(findings[0].kind, "missing-binary");
});

test("Codex JSON hooks load at user and project scope", () => {
	const binDir = makeTree({ bash: "" });
	const homeDir = makeTree({
		".codex/hooks.json": settings("bash -lc true", "SessionStart"),
	});
	const cwd = makeTree({
		".codex/hooks.json": settings("bash -lc true", "PostToolUse"),
	});

	assert.deepEqual(
		checkHooks({
			cwd,
			homeDir,
			clis: loadClis().filter((cli) => cli.id === "codex"),
			pathEnv: binDir,
		}),
		[],
	);
});

test("Windows hook commands override the portable command", () => {
	const hook = {
		command: "bash script.sh",
		commandWindows: "pwsh -File script.ps1",
	};

	assert.deepEqual(hookCommand(hook, "linux"), {
		command: "bash script.sh",
		key: "command",
	});
	assert.deepEqual(hookCommand(hook, "win32"), {
		command: "pwsh -File script.ps1",
		key: "commandWindows",
	});
});

test("flat hooks select documented OS command keys", () => {
	const hook = {
		command: "portable",
		bash: "bash-specific",
		powershell: "powershell-specific",
		windows: "windows-specific",
	};
	const copilotKeys = {
		darwin: ["bash", "command"],
		win32: ["powershell", "command"],
	};
	const vscodeKeys = { win32: ["windows", "command"] };

	assert.deepEqual(flatHookCommand(hook, copilotKeys, "darwin"), {
		command: "bash-specific",
		key: "bash",
	});
	assert.deepEqual(flatHookCommand(hook, copilotKeys, "win32"), {
		command: "powershell-specific",
		key: "powershell",
	});
	assert.deepEqual(flatHookCommand(hook, vscodeKeys, "win32"), {
		command: "windows-specific",
		key: "windows",
	});
});

test("hook directories and per-command cwd are checked", () => {
	const root = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		".github/hooks/check.json": JSON.stringify({
			hooks: {
				SessionStart: [{ command: "node ./run.js", cwd: "scripts" }],
			},
		}),
		".github/hooks/ignored.txt": "not json",
		"packages/app/.keep": "",
		"scripts/run.js": "",
	});
	const vscode = loadClis().find((cli) => cli.id === "vscode");
	const resolved = vscode ? resolveCliVersion(vscode, "1.131.0") : null;
	const pathEnv = makeTree({ node: "" });

	assert.deepEqual(
		checkHooks({
			cwd: join(root, "packages", "app"),
			homeDir: EMPTY_HOME,
			clis: resolved ? [resolved] : [],
			pathEnv,
		}),
		[],
	);
});

test("VS Code imports supported Claude hooks and ignores the rest", () => {
	const root = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		".claude/settings.json": JSON.stringify({
			hooks: {
				PostToolUseFailure: [{ hooks: [{ type: "command", command: "node" }] }],
				StopFailure: {},
			},
		}),
		".github/hooks/check.json": JSON.stringify({
			hooks: { StopFailure: [] },
		}),
	});
	const vscode = loadClis().find((cli) => cli.id === "vscode");
	const resolved = vscode ? resolveCliVersion(vscode, "1.130.0") : null;
	const report = inspectHooks({
		cwd: root,
		homeDir: EMPTY_HOME,
		clis: resolved ? [resolved] : [],
		pathEnv: makeTree({ node: "" }),
	});

	assert.deepEqual(
		report.events.map(({ cli, event }) => ({ cli, event })),
		[{ cli: "vscode", event: "PostToolUseFailure" }],
	);
	assert.deepEqual(report.incompleteClis, []);
	assert.equal(report.findings.length, 1);
	assert.equal(report.findings[0].kind, "unknown-event");
	assert.equal(report.findings[0].path, join(root, ".github/hooks/check.json"));
});

test("Antigravity named hooks check grouped and direct commands", () => {
	const root = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		".agents/hooks.json": JSON.stringify({
			active: {
				PreToolUse: [
					{ matcher: "write_file", hooks: [{ command: "node ./run.js" }] },
				],
				Stop: [{ command: "node ./run.js" }],
			},
			disabled: {
				enabled: false,
				Stop: [{ command: "missing-disabled-binary" }],
			},
		}),
		".agents/run.js": "",
		"packages/app/.keep": "",
	});
	const pathEnv = makeTree({ node: "" });
	const antigravity = loadClis().filter((cli) => cli.id === "antigravity-cli");

	assert.deepEqual(
		checkHooks({
			cwd: join(root, "packages", "app"),
			homeDir: EMPTY_HOME,
			clis: antigravity,
			pathEnv,
		}),
		[],
	);
});

test("Antigravity rejects malformed named hooks", () => {
	const root = makeTree({
		".agents/hooks.json": JSON.stringify({ broken: [] }),
	});
	const findings = checkHooks({
		cwd: root,
		homeDir: EMPTY_HOME,
		clis: loadClis().filter((cli) => cli.id === "antigravity-cli"),
		pathEnv: EMPTY_PATH,
	});

	assert.equal(findings.length, 1);
	assert.equal(findings[0].kind, "invalid-entry");
	assert.equal(findings[0].evidence[0].pointer, "/broken");
});

test("Cline script-hook directories check events and inferred interpreters", () => {
	const cwd = makeTree({
		".clinerules/hooks/pretooluse.JS": "process.exit(0)",
		".cline/hooks/FakeEvent.py": "print('ignored')",
		".cline/hooks/README.md": "ignored extension",
	});
	const pathEnv = makeTree({ node: "" });
	const findings = checkHooks({
		cwd,
		homeDir: EMPTY_HOME,
		clis: loadClis().filter((cli) => cli.id === "cline-cli"),
		pathEnv,
	});

	assert.equal(findings.length, 1);
	assert.equal(findings[0].kind, "unknown-event");
	assert.equal(findings[0].event, "FakeEvent");
	assert.equal(
		findings[0].evidence[0].path,
		join(cwd, ".cline/hooks/FakeEvent.py"),
	);
});

test("Cline hook command inference is platform-aware", () => {
	assert.deepEqual(hookFileCommand("C:\\hooks\\PreToolUse.py", "win32"), [
		"py",
		"-3",
		"C:\\hooks\\PreToolUse.py",
	]);
	assert.deepEqual(hookFileCommand("C:\\hooks\\PreToolUse.ps1", "win32"), [
		"powershell",
		"-File",
		"C:\\hooks\\PreToolUse.ps1",
	]);
});

test("Kiro checks embedded hooks in workspace-root agent configs", () => {
	const root = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		".kiro/agents/dev.json": JSON.stringify({
			hooks: { preToolUse: [{ command: "node ./scripts/check.js" }] },
		}),
		"scripts/check.js": "",
		"packages/app/.kiro/agents/nested.json": JSON.stringify({
			hooks: { preToolUse: [{ command: "missing-nested" }] },
		}),
	});
	const findings = checkHooks({
		cwd: join(root, "packages", "app"),
		homeDir: EMPTY_HOME,
		clis: loadClis().filter((cli) => cli.id === "kiro-cli"),
		pathEnv: makeTree({ node: "" }),
	});

	assert.deepEqual(findings, []);
});

test("Qwen checks workspace-root event matcher hooks", () => {
	const root = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		".qwen/settings.json": JSON.stringify({
			hooks: {
				PreToolUse: [
					{
						matcher: "run_shell_command",
						hooks: [{ type: "command", command: "node ./scripts/check.js" }],
					},
				],
			},
		}),
		"scripts/check.js": "",
		"packages/app/.qwen/settings.json": JSON.stringify({
			hooks: { FakeEvent: [{ hooks: [{ command: "missing-nested" }] }] },
		}),
	});
	const findings = checkHooks({
		cwd: join(root, "packages", "app"),
		homeDir: EMPTY_HOME,
		clis: loadClis().filter((cli) => cli.id === "qwen-code"),
		pathEnv: makeTree({ node: "" }),
	});

	assert.deepEqual(findings, []);
});

test("Crush normalizes hook events and loads only nearest workspace hooks", () => {
	const root = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		"crush.json": JSON.stringify({
			hooks: {
				pre_tool_use: [{ command: "node ./missing.js" }],
			},
		}),
		".crush/crush.json": JSON.stringify({
			hooks: { PreToolUse: [{ command: "missing-shadowed" }] },
		}),
		"packages/app/.crush/crush.json": JSON.stringify({
			hooks: { PRETOOLUSE: [{ command: "node ./present.js" }] },
		}),
		"packages/app/present.js": "",
	});
	const findings = checkHooks({
		cwd: join(root, "packages", "app"),
		homeDir: EMPTY_HOME,
		clis: loadClis().filter((cli) => cli.id === "crush"),
		pathEnv: makeTree({ node: "" }),
	});

	assert.equal(findings.length, 1);
	assert.equal(findings[0].event, "PreToolUse");
	assert.equal(findings[0].kind, "missing-script");
	assert.match(findings[0].command ?? "", /missing\.js/);
});

test("Goose discovers plugin hooks and resolves commands from the plugin root", () => {
	const cwd = makeTree({
		".agents/plugins/guard/hooks/hooks.json": JSON.stringify({
			hooks: {
				SessionStart: [{ hooks: [{ command: "./scripts/check.sh" }] }],
				NotAGooseEvent: [],
			},
		}),
		".agents/plugins/guard/scripts/check.sh": "#!/bin/sh\nexit 0\n",
	});
	chmodSync(join(cwd, ".agents/plugins/guard/scripts/check.sh"), 0o755);

	const findings = checkHooks({
		cwd,
		homeDir: EMPTY_HOME,
		clis: loadClis().filter((cli) => cli.id === "goose"),
		pathEnv: EMPTY_PATH,
	});

	assert.equal(findings.length, 1);
	assert.equal(findings[0].kind, "unknown-event");
	assert.equal(findings[0].event, "NotAGooseEvent");
});

test("Continue co-loads Claude and Continue hook settings from user and cwd", () => {
	const cwd = makeTree({
		".continue/settings.local.json": JSON.stringify({
			hooks: {
				Stop: [
					{ hooks: [{ type: "command", command: "./missing-project.sh" }] },
				],
			},
		}),
	});
	const homeDir = makeTree({
		".claude/settings.json": JSON.stringify({
			hooks: {
				SessionStart: [
					{ hooks: [{ type: "command", command: "./missing-user.sh" }] },
				],
			},
		}),
	});
	const findings = checkHooks({
		cwd,
		homeDir,
		clis: loadClis().filter((cli) => cli.id === "continue-cli"),
		pathEnv: EMPTY_PATH,
	});

	assert.deepEqual(
		findings.map(({ kind, command }) => [kind, command]).sort(),
		[
			["missing-script", "./missing-project.sh"],
			["missing-script", "./missing-user.sh"],
		],
	);
});

test("Command Code checks its strict settings hook events", () => {
	const cwd = makeTree({
		".commandcode/settings.local.json": JSON.stringify({
			hooks: {
				SessionStart: [
					{ hooks: [{ type: "command", command: "/usr/bin/true" }] },
				],
			},
		}),
	});
	const findings = checkHooks({
		cwd,
		homeDir: EMPTY_HOME,
		clis: loadClis().filter((cli) => cli.id === "command-code"),
		pathEnv: EMPTY_PATH,
	});

	assert.deepEqual(findings, []);
});
