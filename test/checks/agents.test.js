import assert from "node:assert/strict";
import test from "node:test";
import { inspectAgentRegistries } from "../../lib/checks/agents.js";
import { loadClis } from "../../lib/data/clis.js";
import { makeTree } from "../helpers.js";

function desktop() {
	return loadClis().filter((cli) => cli.id === "devin-desktop");
}

/** @param {string} target @param {string} cmd */
function registry(target, cmd) {
	return JSON.stringify({
		version: "1.0.0",
		agents: [
			{
				id: "devin-cli",
				name: "Devin Local",
				version: "1.0.0",
				description: "Local agent",
				distribution: {
					binary: { [target]: { archive: "", cmd, args: ["acp"] } },
				},
			},
		],
		extensions: [],
	});
}

test("ACP registry accepts a discoverable local launcher", () => {
	const homeDir = makeTree({
		".windsurf/acp/registry.json": registry("darwin-aarch64", "devin"),
	});
	const pathEnv = makeTree({ devin: "" });

	assert.deepEqual(
		inspectAgentRegistries({
			cwd: makeTree({ ".git/HEAD": "" }),
			homeDir,
			clis: desktop(),
			pathEnv,
			platform: "darwin",
			arch: "arm64",
		}),
		[],
	);
});

test("ACP registry validates the Windows launch target", () => {
	const homeDir = makeTree({
		".windsurf/acp/registry.json": registry("windows-x86_64", "devin.exe"),
	});
	const pathEnv = makeTree({ "devin.exe": "" });

	assert.deepEqual(
		inspectAgentRegistries({
			cwd: makeTree({ ".git/HEAD": "" }),
			homeDir,
			clis: desktop(),
			pathEnv,
			platform: "win32",
			arch: "x64",
		}),
		[],
	);
});

test("ACP registry keeps relative launcher resolution explicit", () => {
	const homeDir = makeTree({
		".windsurf/acp/registry.json": registry("darwin-aarch64", "./devin"),
	});
	const findings = inspectAgentRegistries({
		cwd: makeTree({ ".git/HEAD": "" }),
		homeDir,
		clis: desktop(),
		pathEnv: "",
		platform: "darwin",
		arch: "arm64",
	});

	assert.deepEqual(
		findings.map(({ kind }) => kind),
		["relative-launch"],
	);
});

test("ACP registry reports duplicate agents and missing launchers without values", () => {
	const entry = {
		id: "codex-acp",
		name: "Codex",
		version: "1.0.0",
		description: "Local agent",
		distribution: {
			binary: {
				"darwin-aarch64": {
					archive: "",
					cmd: "secret-command-value",
				},
			},
		},
	};
	const homeDir = makeTree({
		".windsurf/acp/registry.json": JSON.stringify({
			version: "1.0.0",
			agents: [entry, entry],
		}),
	});
	const findings = inspectAgentRegistries({
		cwd: makeTree({ ".git/HEAD": "" }),
		homeDir,
		clis: desktop(),
		pathEnv: "",
		platform: "darwin",
		arch: "arm64",
	});

	assert.deepEqual(
		findings.map(({ kind }) => kind),
		["missing-binary", "duplicate-agent"],
	);
	assert.ok(!JSON.stringify(findings).includes("secret-command-value"));
});

test("ACP registry parse failures do not expose file contents", () => {
	const homeDir = makeTree({
		".windsurf/acp/registry.json": '{"token":"sentinel-secret",',
	});
	const findings = inspectAgentRegistries({
		cwd: makeTree({ ".git/HEAD": "" }),
		homeDir,
		clis: desktop(),
	});

	assert.equal(findings[0].kind, "parse-error");
	assert.ok(!JSON.stringify(findings).includes("sentinel-secret"));
});
