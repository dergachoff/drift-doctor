import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { resolveAgentConfig } from "../lib/agent-config.js";
import { resolveLoadPaths } from "../lib/checks/load-paths.js";
import { loadClis } from "../lib/data/clis.js";
import { makeTree } from "./helpers.js";

test("Codex home and configured fallback filenames feed rule resolution", () => {
	const homeDir = makeTree({});
	const cwd = makeTree({
		".git/HEAD": "",
		".custom-codex/config.toml":
			'project_doc_fallback_filenames = ["CLAUDE.md"]\n',
		".custom-codex/AGENTS.md": "global rules",
		"CLAUDE.md": "project rules",
	});
	const codexHome = join(cwd, ".custom-codex");
	const configured = resolveAgentConfig({
		clis: loadClis(),
		cwd,
		homeDir,
		env: { CODEX_HOME: ".custom-codex" },
	});
	const codex = configured.clis.filter((cli) => cli.id === "codex");
	const paths = resolveLoadPaths({ cwd, homeDir, clis: codex });

	assert.deepEqual(configured.findings, []);
	assert.ok(
		paths.some((entry) =>
			entry.files.some(
				(file) => file.path === join(cwd, "CLAUDE.md") && file.loads,
			),
		),
	);
	assert.ok(
		paths.some((entry) =>
			entry.files.some(
				(file) => file.path === join(codexHome, "AGENTS.md") && file.loads,
			),
		),
	);
	assert.equal(
		codex[0].hooks?.locations.find((location) => location.scope === "user")
			?.path,
		join(codexHome, "hooks.json"),
	);
});

test("a malformed fallback list is a precise config finding", () => {
	const codexHome = makeTree({
		"config.toml": 'project_doc_fallback_filenames = ["CLAUDE.md"\n',
	});
	const result = resolveAgentConfig({
		clis: loadClis(),
		cwd: makeTree({ ".git/HEAD": "" }),
		homeDir: makeTree({}),
		env: { CODEX_HOME: codexHome },
	});

	assert.equal(result.findings.length, 1);
	assert.equal(result.findings[0].kind, "invalid-config-value");
	assert.equal(
		result.findings[0].evidence[0].path,
		join(codexHome, "config.toml"),
	);
});

test("fallback filenames accept TOML strings, comments, and multiline arrays", () => {
	const codexHome = makeTree({
		"config.toml": `project_doc_fallback_filenames = [
			'CLAUDE.md', # literal string
			"nested\\\\AGENTS.md",
		]
		[projects.'/tmp/example']
		trust_level = "trusted"
		`,
	});
	const result = resolveAgentConfig({
		clis: loadClis(),
		cwd: makeTree({ ".git/HEAD": "" }),
		homeDir: makeTree({}),
		env: { CODEX_HOME: codexHome },
	});
	const projectRules = result.clis
		.find((cli) => cli.id === "codex")
		?.rules.find((rule) => rule.scope === "project");

	assert.deepEqual(result.findings, []);
	assert.deepEqual(projectRules?.filenames, [
		"AGENTS.override.md",
		"AGENTS.md",
		"CLAUDE.md",
		"nested\\AGENTS.md",
	]);
});

test("OMP agent dir relocates user rules, MCP, and skills", () => {
	const agentDir = makeTree({});
	const result = resolveAgentConfig({
		clis: loadClis().filter((cli) => cli.id === "omp"),
		cwd: makeTree({ ".git/HEAD": "" }),
		homeDir: makeTree({}),
		env: { PI_CODING_AGENT_DIR: agentDir },
	});
	const omp = result.clis[0];

	assert.ok(
		omp.rules.every(
			(rule) => rule.scope === "project" || rule.baseDir === agentDir,
		),
	);
	assert.ok(
		omp.mcp
			?.filter((location) => location.scope === "user")
			.every((location) => location.path.startsWith(agentDir)),
	);
	assert.equal(
		omp.mcp?.find((location) => location.scope === "project")?.path,
		".omp/mcp.json",
	);
	assert.equal(
		omp.skills?.locations.find((location) => location.scope === "user")?.path,
		join(agentDir, "skills"),
	);
	assert.equal(
		omp.skills?.locations.find((location) => location.scope === "project")
			?.path,
		".omp/skills",
	);
});

test("Devin appends its config directory to XDG_CONFIG_HOME", () => {
	const xdgHome = makeTree({});
	const result = resolveAgentConfig({
		clis: loadClis().filter((cli) => cli.id === "devin-cli"),
		cwd: makeTree({ ".git/HEAD": "" }),
		homeDir: makeTree({}),
		env: { XDG_CONFIG_HOME: xdgHome },
		platform: "linux",
	});
	const devin = result.clis[0];
	const configHome = join(xdgHome, "devin");

	assert.equal(
		devin.rules.find((rule) => rule.baseDir === configHome)?.filenames[0],
		"AGENTS.md",
	);
	assert.ok(
		devin.mcp?.some(
			(location) => location.path === join(configHome, "config.json"),
		),
	);
	assert.ok(
		devin.hooks?.locations.some(
			(location) => location.path === join(configHome, "config.json"),
		),
	);
	assert.ok(
		devin.skills?.locations.some(
			(location) => location.path === join(configHome, "skills"),
		),
	);
});

test("Devin uses the native APPDATA config home on Windows", () => {
	const appData = makeTree({});
	const result = resolveAgentConfig({
		clis: loadClis().filter((cli) => cli.id === "devin-cli"),
		cwd: makeTree({ ".git/HEAD": "" }),
		homeDir: makeTree({}),
		env: { APPDATA: appData },
		platform: "win32",
	});
	const devin = result.clis[0];
	const configHome = join(appData, "devin");

	assert.ok(devin.rules.some((rule) => rule.baseDir === configHome));
	assert.ok(
		devin.mcp?.some(
			(location) => location.path === join(configHome, "config.json"),
		),
	);
	assert.ok(
		devin.skills?.locations.some(
			(location) => location.path === join(configHome, "skills"),
		),
	);
});

test("COPILOT_HOME relocates Copilot CLI user surfaces together", () => {
	const configHome = makeTree({});
	const result = resolveAgentConfig({
		clis: loadClis().filter((cli) => cli.id === "copilot-cli"),
		cwd: makeTree({ ".git/HEAD": "" }),
		homeDir: makeTree({}),
		env: { COPILOT_HOME: configHome },
	});
	const copilot = result.clis[0];
	const paths = [
		...copilot.rules
			.filter((location) => location.scope === "user")
			.map((location) => location.baseDir),
		...(copilot.mcp ?? [])
			.filter((location) => location.scope === "user")
			.map((location) => location.path),
		...(copilot.hooks?.locations ?? [])
			.filter((location) => location.scope === "user")
			.map((location) => location.path),
		...(copilot.skills?.locations ?? [])
			.filter((location) => location.path.startsWith("~/.copilot"))
			.map((location) => location.path),
	];

	assert.ok(paths.length > 0);
	assert.ok(paths.every((path) => path?.startsWith(configHome)));
});

test("GEMINI_CLI_HOME relocates Gemini and shared agent user roots", () => {
	const configHome = makeTree({});
	const result = resolveAgentConfig({
		clis: loadClis().filter((cli) => cli.id === "gemini-cli"),
		cwd: makeTree({ ".git/HEAD": "" }),
		homeDir: makeTree({}),
		env: { GEMINI_CLI_HOME: configHome },
	});
	const gemini = result.clis[0];
	const userPaths = [
		...gemini.rules
			.filter((location) => location.scope === "user")
			.map((location) => location.baseDir),
		...(gemini.mcp ?? [])
			.filter((location) => location.scope === "user")
			.map((location) => location.path),
		...(gemini.hooks?.locations ?? [])
			.filter((location) => location.scope === "user")
			.map((location) => location.path),
		...(gemini.skills?.locations ?? [])
			.filter((location) => location.scope === "user")
			.map((location) => location.path),
	];

	assert.ok(userPaths.length > 0);
	assert.ok(userPaths.every((path) => path?.startsWith(configHome)));
	assert.ok(
		userPaths.some((path) => path?.endsWith(join(".agents", "skills"))),
	);
});

test("CLINE_DIR relocates only Cline-owned user surfaces", () => {
	const configHome = makeTree({});
	const homeDir = makeTree({});
	const result = resolveAgentConfig({
		clis: loadClis().filter((cli) => cli.id === "cline-cli"),
		cwd: makeTree({}),
		homeDir,
		env: { CLINE_DIR: configHome },
	});
	const cline = result.clis[0];

	assert.equal(
		cline.rules.find((rule) => rule.baseDir === configHome)?.filenames[0],
		"rules",
	);
	assert.equal(
		cline.mcp?.[0].path,
		join(configHome, "data", "settings", "cline_mcp_settings.json"),
	);
	assert.ok(
		cline.hooks?.locations.some(
			(location) => location.path === join(configHome, "hooks"),
		),
	);
	assert.ok(
		cline.skills?.locations.some(
			(location) => location.path === join(configHome, "skills"),
		),
	);
	assert.ok(
		cline.skills?.locations.some(
			(location) => location.path === "~/.agents/skills",
		),
	);
});

test("PI_CODING_AGENT_DIR relocates standalone Pi user surfaces", () => {
	const configHome = makeTree({});
	const result = resolveAgentConfig({
		clis: loadClis().filter((cli) => cli.id === "pi"),
		cwd: makeTree({}),
		homeDir: makeTree({}),
		env: { PI_CODING_AGENT_DIR: configHome },
	});
	const pi = result.clis[0];

	assert.equal(
		pi.rules.find((rule) => rule.scope === "user")?.baseDir,
		configHome,
	);
	assert.ok(
		pi.skills?.locations.some(
			(location) => location.path === join(configHome, "skills"),
		),
	);
	assert.ok(
		pi.skills?.locations.some(
			(location) => location.path === "~/.agents/skills",
		),
	);
	assert.equal(
		pi.unsupportedConfigs?.[0].locations.find(
			(location) => location.scope === "user",
		)?.path,
		join(configHome, "hooks"),
	);
});

test("KIRO_HOME relocates Kiro user surfaces together", () => {
	const configHome = makeTree({});
	const result = resolveAgentConfig({
		clis: loadClis().filter((cli) => cli.id === "kiro-cli"),
		cwd: makeTree({}),
		homeDir: makeTree({}),
		env: { KIRO_HOME: configHome },
	});
	const kiro = result.clis[0];

	assert.equal(
		kiro.rules.find((rule) => rule.scope === "user")?.baseDir,
		join(configHome, "steering"),
	);
	assert.equal(
		kiro.mcp?.find((location) => location.scope === "user")?.path,
		join(configHome, "settings", "mcp.json"),
	);
	assert.equal(
		kiro.hooks?.locations.find((location) => location.scope === "user")?.path,
		join(configHome, "agents"),
	);
	assert.equal(
		kiro.skills?.locations.find((location) => location.scope === "user")?.path,
		join(configHome, "skills"),
	);
});

test("QWEN_HOME relocates Qwen user surfaces except shared agent skills", () => {
	const configHome = makeTree({});
	const result = resolveAgentConfig({
		clis: loadClis().filter((cli) => cli.id === "qwen-code"),
		cwd: makeTree({}),
		homeDir: makeTree({}),
		env: { QWEN_HOME: configHome },
	});
	const qwen = result.clis[0];

	assert.equal(
		qwen.rules.find((rule) => rule.scope === "user")?.baseDir,
		configHome,
	);
	assert.equal(
		qwen.mcp?.find((location) => location.scope === "user")?.path,
		join(configHome, "settings.json"),
	);
	assert.equal(
		qwen.hooks?.locations.find((location) => location.scope === "user")?.path,
		join(configHome, "settings.json"),
	);
	assert.ok(
		qwen.skills?.locations.some(
			(location) => location.path === join(configHome, "skills"),
		),
	);
	assert.ok(
		qwen.skills?.locations.some(
			(location) => location.path === "~/.agents/skills",
		),
	);
});

test("XDG_CONFIG_HOME relocates only Kilo's XDG user config", () => {
	const configHome = makeTree({});
	const homeDir = makeTree({});
	const result = resolveAgentConfig({
		clis: loadClis().filter((cli) => cli.id === "kilo-code"),
		cwd: makeTree({}),
		homeDir,
		env: { XDG_CONFIG_HOME: configHome },
	});
	const kilo = result.clis[0];

	assert.equal(
		kilo.rules.find((rule) => rule.baseDir?.endsWith("kilo"))?.baseDir,
		join(configHome, "kilo"),
	);
	assert.ok(
		kilo.mcp?.some(
			(location) => location.path === join(configHome, "kilo", "kilo.jsonc"),
		),
	);
	assert.ok(
		kilo.skills?.locations.some(
			(location) => location.path === join(configHome, "kilo", "skills"),
		),
	);
	assert.ok(
		kilo.skills?.locations.some(
			(location) => location.path === "~/.kilo/skills",
		),
	);
	assert.deepEqual(
		kilo.rules.find((rule) => rule.baseDir === "~/.claude")?.onlyWhen?.absent,
		[join(configHome, "kilo", "AGENTS.md")],
	);
});

test("XDG_CONFIG_HOME relocates Crush config, rules, and skills", () => {
	const configHome = makeTree({});
	const homeDir = makeTree({});
	const result = resolveAgentConfig({
		clis: loadClis().filter((cli) => cli.id === "crush"),
		cwd: makeTree({}),
		homeDir,
		env: { XDG_CONFIG_HOME: configHome },
	});
	const crush = result.clis[0];

	assert.ok(
		crush.mcp?.some(
			(location) => location.path === join(configHome, "crush", "crush.json"),
		),
	);
	assert.ok(
		crush.skills?.locations.some(
			(location) => location.path === join(configHome, "agents", "skills"),
		),
	);
	assert.deepEqual(
		crush.rules
			.filter(({ scope }) => scope === "user")
			.map(({ baseDir }) => baseDir),
		[join(configHome, "crush"), configHome],
	);
	assert.ok(
		crush.mcp?.some(
			(location) => location.path === "~/.local/share/crush/crush.json",
		),
	);
});

test("platform-specific Goose locations select Windows or XDG paths", () => {
	const goose = loadClis().filter((cli) => cli.id === "goose");
	const common = {
		clis: goose,
		cwd: makeTree({}),
		homeDir: makeTree({}),
		env: {},
	};
	const windows = resolveAgentConfig({ ...common, platform: "win32" }).clis[0];
	const linux = resolveAgentConfig({ ...common, platform: "linux" }).clis[0];
	const redirected = resolveAgentConfig({
		...common,
		platform: "win32",
		env: { APPDATA: "/redirected/appdata" },
	}).clis[0];

	assert.ok(
		windows.mcp?.some((location) =>
			location.path.includes(join("AppData", "Roaming")),
		),
	);
	assert.ok(
		!windows.mcp?.some(
			(location) => location.path === "~/.config/goose/config.yaml",
		),
	);
	assert.ok(
		linux.mcp?.some(
			(location) => location.path === "~/.config/goose/config.yaml",
		),
	);
	assert.ok(
		!linux.mcp?.some((location) =>
			location.path.includes(join("AppData", "Roaming")),
		),
	);
	assert.ok(
		windows.rules.some((rule) =>
			rule.baseDir?.includes(join("AppData", "Roaming")),
		),
	);
	assert.ok(!windows.rules.some((rule) => rule.baseDir === "~/.config/goose"));
	assert.ok(
		windows.skills?.locations.some((location) =>
			location.path.includes(join("AppData", "Roaming")),
		),
	);
	assert.ok(
		!windows.skills?.locations.some(
			(location) => location.path === "~/.config/goose/skills",
		),
	);
	assert.ok(
		redirected.mcp?.some(
			(location) =>
				location.path ===
				join("/redirected/appdata", "Block/goose/config/config.yaml"),
		),
	);
});

test("CONTINUE_GLOBAL_DIR relocates Continue user config, rules, hooks, and skills", () => {
	const root = makeTree({});
	const [cli] = resolveAgentConfig({
		clis: loadClis().filter((entry) => entry.id === "continue-cli"),
		cwd: makeTree({}),
		homeDir: makeTree({}),
		env: { CONTINUE_GLOBAL_DIR: root },
	}).clis;

	assert.ok(
		cli.mcp?.some((location) => location.path === join(root, "config.yaml")),
	);
	assert.ok(cli.rules.some((rule) => rule.baseDir === root));
	assert.ok(
		cli.hooks?.locations.some(
			(location) => location.path === join(root, "settings.json"),
		),
	);
	assert.ok(
		cli.skills?.locations.some(
			(location) => location.path === join(root, "skills"),
		),
	);
	assert.ok(
		cli.hooks?.locations.some(
			(location) => location.path === "~/.claude/settings.json",
		),
	);
});

test("QWEN_HOME expands relative and tilde paths", () => {
	const cwd = makeTree({});
	const homeDir = makeTree({});
	for (const [configuredHome, expected] of [
		["relative-qwen", join(cwd, "relative-qwen")],
		["~/custom-qwen", join(homeDir, "custom-qwen")],
		["~\\custom-qwen", join(homeDir, "custom-qwen")],
	]) {
		const result = resolveAgentConfig({
			clis: loadClis().filter((cli) => cli.id === "qwen-code"),
			cwd,
			homeDir,
			env: { QWEN_HOME: configuredHome },
		});

		assert.equal(
			result.clis[0].rules.find((rule) => rule.scope === "user")?.baseDir,
			expected,
		);
	}
});

test("KIMI_CODE_HOME relocates Kimi wiring while portable paths stay under OS home", () => {
	const cwd = makeTree({});
	const homeDir = makeTree({});
	const custom = join(cwd, "custom-kimi");
	const [windows] = resolveAgentConfig({
		clis: loadClis().filter((cli) => cli.id === "kimi-code"),
		cwd,
		homeDir,
		env: {},
		platform: "win32",
	}).clis;
	const [redirected] = resolveAgentConfig({
		clis: loadClis().filter((cli) => cli.id === "kimi-code"),
		cwd,
		homeDir,
		env: { KIMI_CODE_HOME: "custom-kimi" },
		platform: "win32",
	}).clis;

	assert.equal(windows.rules[0].baseDir, join(homeDir, ".kimi-code"));
	assert.equal(redirected.rules[0].baseDir, custom);
	assert.equal(redirected.rules[1].baseDir, "~/.agents");
	assert.equal(redirected.mcp?.[0].path, join(custom, "mcp.json"));
	assert.equal(redirected.skills?.locations[2].path, join(custom, "skills"));
	assert.equal(
		redirected.unknownConfigs?.[0].locations[0].path,
		join(custom, "config.toml"),
	);
	assert.equal(
		redirected.unsupportedConfigs?.[0].locations[0].path,
		join(custom, "mcp.migrated-from-kimi-cli.json"),
	);
});
