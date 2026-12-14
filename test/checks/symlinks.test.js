import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkSymlinks } from "../../lib/checks/symlinks.js";
import { loadClis } from "../../lib/data/clis.js";
import { makeLinks, makeTree } from "../helpers.js";

const EMPTY_HOME = join(tmpdir(), "drift-doctor-no-such-home");

test("dangling symlink is flagged", () => {
	const root = makeTree({ ".git/HEAD": "" });
	makeLinks(root, { "AGENTS.md": "missing-target.md" });
	const findings = checkSymlinks({
		cwd: root,
		homeDir: EMPTY_HOME,
		clis: loadClis(),
	});

	assert.equal(findings.length, 1);
	const [finding] = findings;
	assert.equal(finding.kind, "dangling");
	assert.equal(finding.path, join(root, "AGENTS.md"));
	assert.deepEqual(finding.clis, [
		"opencode",
		"claude-code",
		"codex",
		"omp",
		"cursor",
		"copilot-cli",
		"vscode",
		"antigravity-cli",
		"cline-cli",
		"pi",
		"kiro-cli",
		"qwen-code",
		"kilo-code",
		"crush",
		"goose",
		"continue-cli",
		"devin-cli",
		"devin-desktop",
		"kimi-code",
		"command-code",
		"zcode",
		"deepseek-harness",
	]);
	assert.ok(finding.hops[0].endsWith("missing-target.md"));
});

test("healthy single-hop symlink passes", () => {
	const root = makeTree({ ".git/HEAD": "", "real.md": "content" });
	makeLinks(root, { "AGENTS.md": "real.md" });
	const findings = checkSymlinks({
		cwd: root,
		homeDir: EMPTY_HOME,
		clis: loadClis(),
	});
	assert.deepEqual(findings, []);
});

test("multi-hop chain is flagged with the full hop list", () => {
	const root = makeTree({ ".git/HEAD": "", "b.md": "content" });
	makeLinks(root, { "a.md": "b.md", "AGENTS.md": "a.md" });
	const findings = checkSymlinks({
		cwd: root,
		homeDir: EMPTY_HOME,
		clis: loadClis(),
	});

	assert.equal(findings.length, 1);
	assert.equal(findings[0].kind, "multi-hop");
	assert.equal(findings[0].hops.length, 2);
	assert.ok(findings[0].hops[1].endsWith("b.md"));
});

test("symlink loop is flagged", () => {
	const root = makeTree({ ".git/HEAD": "" });
	makeLinks(root, { "A.md": "B.md", "B.md": "A.md" });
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
					filenames: ["A.md"],
					walkUp: { limit: "git-root", mode: "nearest" },
				},
			],
		},
	];
	const findings = checkSymlinks({ cwd: root, homeDir: EMPTY_HOME, clis });

	assert.equal(findings.length, 1);
	assert.equal(findings[0].kind, "loop");
	assert.equal(findings[0].path, join(root, "A.md"));
});

test("plain files are not findings", () => {
	const root = makeTree({ ".git/HEAD": "", "AGENTS.md": "real rules" });
	const findings = checkSymlinks({
		cwd: root,
		homeDir: EMPTY_HOME,
		clis: loadClis(),
	});
	assert.deepEqual(findings, []);
});

test("cwd-only rules do not inspect a parent AGENTS.md", () => {
	const root = makeTree({ ".git/HEAD": "", "nested/.keep": "" });
	makeLinks(root, { "AGENTS.md": "missing-target.md" });
	const findings = checkSymlinks({
		cwd: join(root, "nested"),
		homeDir: EMPTY_HOME,
		clis: loadClis().filter((cli) => cli.id === "cline-cli"),
	});

	assert.deepEqual(findings, []);
});

test("Qwen inspects instruction symlinks above the git root", () => {
	const parent = makeTree({ "repo/.git/HEAD": "" });
	makeLinks(parent, { "QWEN.md": "missing-target.md" });
	const findings = checkSymlinks({
		cwd: join(parent, "repo"),
		homeDir: EMPTY_HOME,
		clis: loadClis().filter((cli) => cli.id === "qwen-code"),
	});

	assert.equal(findings.length, 1);
	assert.deepEqual(findings[0].clis, ["qwen-code"]);
});
