import assert from "node:assert/strict";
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
	assert.equal(result.findings[0].evidence.length, 2);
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
