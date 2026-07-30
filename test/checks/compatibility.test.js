import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { checkCompatibility } from "../../lib/checks/compatibility.js";
import { loadClis } from "../../lib/data/clis.js";
import { makeTree } from "../helpers.js";

test("old Cursor reports configured hooks and skills it cannot load", () => {
	const root = makeTree({
		".agents/skills/review/SKILL.md": "",
		".git/HEAD": "ref: refs/heads/main",
		"packages/app/.keep": "",
	});
	const cwd = join(root, "packages", "app");
	const homeDir = makeTree({ ".cursor/hooks.json": "{}" });
	const cursor = loadClis().filter((cli) => cli.id === "cursor");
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
	const cursor = loadClis().filter((cli) => cli.id === "cursor");
	assert.deepEqual(
		checkCompatibility({
			cwd: makeTree({}),
			homeDir: makeTree({}),
			clis: cursor,
		}),
		[],
	);
});
