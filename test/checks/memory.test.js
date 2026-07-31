import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import test from "node:test";
import { inspectMemory, readGitConfigNames } from "../../lib/checks/memory.js";
import { loadClis } from "../../lib/data/clis.js";
import { findOnPath } from "../../lib/paths.js";
import { makeTree } from "../helpers.js";

const letta = loadClis().filter(({ id }) => id === "letta-code");

test("memory provenance inventories hosted and relocated active local repos", () => {
	const cwd = makeTree({
		"state/memfs/local-1/memory/.git/hooks/pre-commit": "",
		"state/memfs/local-1/memory/.git/hooks/post-commit": "",
	});
	const homeDir = makeTree({
		".letta/agents/hosted-1/memory/.git/hooks/pre-commit": "",
		".letta/agents/hosted-1/memory/.git/hooks/post-commit": "",
	});
	const localPath = join(cwd, "state/memfs/local-1/memory");
	const report = inspectMemory({
		cwd,
		homeDir,
		pathEnv: makeTree({ git: "" }),
		env: {
			LETTA_LOCAL_BACKEND_DIR: "state",
			LETTA_MEMORY_DIR: localPath,
		},
		clis: letta,
		readConfigNames: (_git, repo) =>
			repo === localPath
				? ["letta.memoryRepository.url"]
				: ["remote.origin.url"],
	});

	assert.deepEqual(report.findings, []);
	assert.deepEqual(
		report.repositories.map(
			({ backend, active, origin, mirror, preCommit, postCommit }) => ({
				backend,
				active,
				origin,
				mirror,
				preCommit,
				postCommit,
			}),
		),
		[
			{
				backend: "hosted",
				active: false,
				origin: "configured",
				mirror: "not-configured",
				preCommit: "present",
				postCommit: "present",
			},
			{
				backend: "local",
				active: true,
				origin: "not-applicable",
				mirror: "configured",
				preCommit: "present",
				postCommit: "present",
			},
		],
	);
});

test("memory provenance reports broken repository invariants", () => {
	const homeDir = makeTree({
		".letta/agents/legacy/memory/system/human.md": "private",
		".letta/agents/hosted/memory/.git/HEAD": "ref: refs/heads/main",
	});
	const report = inspectMemory({
		cwd: makeTree({}),
		homeDir,
		pathEnv: makeTree({ git: "" }),
		env: {},
		clis: letta,
		readConfigNames: () => ["letta.memoryRepository.url"],
	});

	assert.deepEqual(
		report.findings.map(({ kind }) => kind),
		[
			"missing-origin",
			"missing-pre-commit",
			"missing-mirror-hook",
			"not-git-backed",
		],
	);
	assert.doesNotMatch(JSON.stringify(report), /private|human\.md/);
});

test("Git config inspection returns key names without remote values", () => {
	const secretOrigin = "https://user:SENTINEL_TOKEN@example.test/memory.git";
	const secretMirror = "git@example.test:SENTINEL_MIRROR/memory.git";
	const repo = makeTree({});
	const gitPath = findOnPath("git", process.env.PATH ?? "");
	assert.ok(gitPath, "Git is required by the test and by Letta memory");
	assert.equal(spawnSync(gitPath, ["-C", repo, "init"]).status, 0);
	assert.equal(
		spawnSync(gitPath, [
			"-C",
			repo,
			"config",
			"remote.origin.url",
			secretOrigin,
		]).status,
		0,
	);
	assert.equal(
		spawnSync(gitPath, [
			"-C",
			repo,
			"config",
			"letta.memoryRepository.url",
			secretMirror,
		]).status,
		0,
	);
	const names = readGitConfigNames(gitPath, repo);

	assert.ok(names?.includes("remote.origin.url"));
	assert.ok(names?.includes("letta.memoryRepository.url"));
	assert.doesNotMatch(JSON.stringify(names), /SENTINEL_TOKEN|SENTINEL_MIRROR/);
});

test("an explicit Windows memory path is checked without enumerating contents", () => {
	const cwd = makeTree({});
	const memoryPath = join(cwd, "runtime-memory");
	const report = inspectMemory({
		cwd,
		homeDir: makeTree({}),
		pathEnv: "",
		env: { MEMORY_DIR: memoryPath },
		clis: letta,
		platform: "win32",
	});

	assert.equal(report.repositories[0].path, memoryPath);
	assert.equal(report.repositories[0].active, true);
	assert.equal(report.repositories[0].backend, "unknown");
	assert.equal(report.findings[0].kind, "not-git-backed");
});
