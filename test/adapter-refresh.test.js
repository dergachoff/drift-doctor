import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { checkHooks } from "../lib/checks/hooks.js";
import { resolveLoadPaths } from "../lib/checks/load-paths.js";
import { loadClis, resolveCliVersion } from "../lib/data/clis.js";
import { makeTree } from "./helpers.js";

/** @param {string} id @param {string} version */
function adapter(id, version) {
	const entry = loadClis().find((cli) => cli.id === id);
	assert.ok(entry);
	const resolved = resolveCliVersion(entry, version);
	assert.ok(resolved);
	return resolved;
}

test("new hook events are validated while older contracts remain versioned", () => {
	for (const { id, current, old, path, events } of [
		{
			id: "claude-code",
			current: "2.1.263",
			old: "2.1.220",
			path: ".claude/settings.json",
			events: ["PreModelSwitch", "PostModelSwitch"],
		},
		{
			id: "codex",
			current: "0.153.4",
			old: "0.146.0",
			path: ".codex/hooks.json",
			events: ["Interrupt"],
		},
	]) {
		for (const event of events) {
			const cwd = makeTree({
				[path]: JSON.stringify({
					hooks: {
						[event]: [
							{ hooks: [{ type: "command", command: "node ./missing.js" }] },
						],
					},
				}),
			});
			const inspect = (/** @type {string} */ version) =>
				checkHooks({
					cwd,
					homeDir: cwd,
					clis: [adapter(id, version)],
					pathEnv: "",
				});
			assert.ok(
				inspect(current).some((finding) => finding.kind === "missing-script"),
				`${id} ${event} should reach command validation`,
			);
			assert.ok(
				inspect(old).some((finding) => finding.kind === "unknown-event"),
				`${id} ${event} should remain unknown in old contract`,
			);
		}
	}
});

test("DirectoryAdded is recognized in Claude 2.1.220 as well as the refreshed version", () => {
	const cwd = makeTree({
		".claude/settings.json": '{"hooks":{"DirectoryAdded":null}}',
	});
	for (const version of ["2.1.220", "2.1.263"]) {
		const findings = checkHooks({
			cwd,
			homeDir: cwd,
			clis: [adapter("claude-code", version)],
			pathEnv: "",
		});
		assert.ok(findings.some((finding) => finding.kind === "invalid-entry"));
		assert.ok(!findings.some((finding) => finding.kind === "unknown-event"));
	}
});

test("Cline discovers its additional home rules directory only in the new contract", () => {
	const homeDir = makeTree({
		"Cline/Rules/team.md": "Use focused tests.",
		"Documents/Cline/Rules/style.txt": "Use plain names.",
	});
	const cwd = makeTree({});
	const paths = (/** @type {string} */ version) =>
		resolveLoadPaths({
			cwd,
			homeDir,
			clis: [adapter("cline-cli", version)],
		}).flatMap((resolution) =>
			resolution.files.filter((file) => file.loads).map((file) => file.path),
		);
	assert.ok(paths("3.0.61").includes(join(homeDir, "Cline/Rules/team.md")));
	assert.ok(
		paths("3.0.61").includes(join(homeDir, "Documents/Cline/Rules/style.txt")),
	);
	assert.ok(!paths("3.0.47").includes(join(homeDir, "Cline/Rules/team.md")));
	assert.ok(
		paths("3.0.47").includes(join(homeDir, "Documents/Cline/Rules/style.txt")),
	);
});
