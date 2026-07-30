import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkShadowing } from "../../lib/checks/shadowing.js";
import { loadClis } from "../../lib/data/clis.js";
import { makeTree } from "../helpers.js";

const FIXTURES = fileURLToPath(new URL("../fixtures", import.meta.url));
const EMPTY_HOME = join(FIXTURES, "no-such-home");

test("flags a project file masked by a higher-precedence file with different content", () => {
	const dir = join(FIXTURES, "shadowed");
	const findings = checkShadowing({
		projectDirs: [dir],
		homeDir: EMPTY_HOME,
		clis: loadClis().filter((cli) =>
			["opencode", "claude-code"].includes(cli.id),
		),
	});

	assert.equal(findings.length, 1);
	const [finding] = findings;
	assert.equal(finding.check, "shadowing");
	assert.equal(finding.cli, "opencode");
	assert.equal(finding.path, join(dir, "CLAUDE.md"));
	assert.equal(finding.shadowedBy, join(dir, "AGENTS.md"));
	assert.ok(finding.message.includes("CLAUDE.md"));
	assert.match(finding.suggestedFix, /keep CLAUDE\.md.*Claude Code.*loads it/i);
	assert.match(finding.source, /^https/);
	assert.match(finding.verified, /^\d{4}-\d{2}-\d{2}$/);
});

test("ignores files with identical content", () => {
	const findings = checkShadowing({
		projectDirs: [join(FIXTURES, "identical")],
		homeDir: EMPTY_HOME,
		clis: loadClis(),
	});
	assert.deepEqual(findings, []);
});

test("ignores single files and co-loading CLIs", () => {
	const findings = checkShadowing({
		projectDirs: [join(FIXTURES, "single"), join(FIXTURES, "co-load")],
		homeDir: EMPTY_HOME,
		clis: loadClis(),
	});
	assert.deepEqual(findings, []);
});

test("ignores empty higher-precedence Codex instruction files", () => {
	const dir = makeTree({
		"AGENTS.override.md": "",
		"AGENTS.md": "rules",
	});
	const codex = loadClis().filter((cli) => cli.id === "codex");
	const findings = checkShadowing({
		projectDirs: [dir],
		homeDir: EMPTY_HOME,
		clis: codex,
	});

	assert.deepEqual(findings, []);
});

test("checks user-scope baseDir relative to homeDir", () => {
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
			rules: [{ scope: "user", filenames: ["A.md", "B.md"], baseDir: "~/cfg" }],
		},
	];
	const findings = checkShadowing({
		projectDirs: [],
		homeDir: join(FIXTURES, "home"),
		clis,
	});

	assert.equal(findings.length, 1);
	assert.equal(findings[0].path, join(FIXTURES, "home", "cfg", "B.md"));
	assert.equal(findings[0].shadowedBy, join(FIXTURES, "home", "cfg", "A.md"));
});
