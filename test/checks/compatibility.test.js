import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { checkCompatibility } from "../../lib/checks/compatibility.js";
import { loadClis, resolveCliVersion } from "../../lib/data/clis.js";
import { makeTree } from "../helpers.js";

function oldCursor() {
	const cursor = loadClis().find((cli) => cli.id === "cursor");
	const resolved = cursor
		? resolveCliVersion(cursor, "2025.09.18-7ae6800")
		: null;
	return resolved ? [resolved] : [];
}

test("old Cursor reports configured hooks and skills it cannot load", () => {
	const root = makeTree({
		".agents/skills/review/SKILL.md": "",
		".git/HEAD": "ref: refs/heads/main",
		"packages/app/.keep": "",
	});
	const cwd = join(root, "packages", "app");
	const homeDir = makeTree({ ".cursor/hooks.json": "{}" });
	const cursor = oldCursor();
	const findings = checkCompatibility({ cwd, homeDir, clis: cursor });

	assert.deepEqual(
		findings.map((finding) => finding.surface),
		["hooks", "skills"],
	);
	assert.equal(
		findings[0].evidence[0].path,
		join(homeDir, ".cursor", "hooks.json"),
	);
	assert.match(findings[0].suggestedFix, /Upgrade Cursor CLI/);
});

test("absent unsupported config is not a finding", () => {
	const cursor = oldCursor();
	assert.deepEqual(
		checkCompatibility({
			cwd: makeTree({}),
			homeDir: makeTree({}),
			clis: cursor,
		}),
		[],
	);
});

test("Pi legacy hooks resolve from cwd and its relocated user directory", () => {
	const root = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		"packages/app/.pi/hooks/legacy.ts": "",
	});
	const cwd = join(root, "packages", "app");
	const homeDir = makeTree({ ".pi/agent/hooks/legacy.ts": "" });
	const findings = checkCompatibility({
		cwd,
		homeDir,
		clis: loadClis().filter((cli) => cli.id === "pi"),
	});

	assert.deepEqual(findings[0].evidence, [
		{ path: join(cwd, ".pi", "hooks") },
		{ path: join(homeDir, ".pi", "agent", "hooks") },
	]);
	assert.match(findings[0].suggestedFix, /extensions/);
});

test("Kilo reports Roo configuration that its migrators ignore", () => {
	const root = makeTree({
		".git/HEAD": "ref: refs/heads/main",
		".roo/rules/main.md": "rules",
		".roo/mcp.json": "{}",
		"packages/app/.keep": "",
	});
	const homeDir = makeTree({ ".roo/skills/review/SKILL.md": "skill" });
	const findings = checkCompatibility({
		cwd: join(root, "packages", "app"),
		homeDir,
		clis: loadClis().filter((cli) => cli.id === "kilo-code"),
	});

	assert.deepEqual(
		findings.map(({ surface }) => surface),
		["rules-roo", "mcp-roo", "skills-roo"],
	);
	assert.deepEqual(findings[0].evidence, [
		{ path: join(root, ".roo", "rules") },
	]);
	assert.deepEqual(findings[1].evidence, [
		{ path: join(root, ".roo", "mcp.json") },
	]);
	assert.deepEqual(findings[2].evidence, [
		{ path: join(homeDir, ".roo", "skills") },
	]);
	assert.match(findings[0].suggestedFix, /AGENTS\.md/);
});

test("Continue CLI reports IDE-only MCP block directories", () => {
	const cwd = makeTree({ ".continue/mcpServers/local.json": "{}" });
	const homeDir = makeTree({
		".continue/mcpServers/global.yaml": "name: global\n",
	});
	const findings = checkCompatibility({
		cwd,
		homeDir,
		clis: loadClis().filter((cli) => cli.id === "continue-cli"),
	});

	assert.equal(findings.length, 1);
	assert.equal(findings[0].surface, "mcp-block-directories");
	assert.deepEqual(findings[0].evidence, [
		{ path: join(cwd, ".continue", "mcpServers") },
		{ path: join(homeDir, ".continue", "mcpServers") },
	]);
});
