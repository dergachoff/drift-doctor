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
