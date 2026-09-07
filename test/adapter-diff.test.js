import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { adapterDiff } from "../scripts/adapter-diff.js";

const oldSha = "a".repeat(40);
const newSha = "b".repeat(40);
const source = (/** @type {string} */ path, ref = "v1") =>
	`https://github.com/example/agent/blob/${ref}/${path}`;

/** @param {string} value */
const file = (value) => ({
	type: "file",
	encoding: "base64",
	content: Buffer.from(value).toString("base64"),
});

test("targeted comparison pins refs, reports all states, and produces a real Git diff", async () => {
	/** @type {string[]} */
	const requests = [];
	/** @type {typeof fetch} */
	const fetcher = async (input) => {
		const url = new URL(String(input));
		requests.push(url.href);
		if (url.pathname.includes("/commits/"))
			return Response.json({
				sha: url.pathname.endsWith("v2") ? newSha : oldSha,
			});
		const path = url.pathname.split("/contents/")[1];
		const isOld = url.searchParams.get("ref") === oldSha;
		assert.ok(isOld || url.searchParams.get("ref") === newSha);
		if (path === "missing" && !isOld)
			return new Response(null, { status: 404 });
		if (path === "denied") return new Response(null, { status: 403 });
		if (path === "nil") return Response.json(null);
		if (path === "bad-base64")
			return Response.json({ ...file(""), content: "!!!" });
		if (path === "malformed") return new Response("not json");
		if (path === "slow") throw new Error("request timed out");
		if (path === "directory") return Response.json([]);
		if (path === "empty") return Response.json(file(""));
		return Response.json(
			file(path === "changed" && !isOld ? "new setting\n" : "old setting\n"),
		);
	};
	const paths = [
		"changed",
		"same",
		"empty",
		"missing",
		"denied",
		"nil",
		"bad-base64",
		"malformed",
		"slow",
		"directory",
	];
	const result = await adapterDiff(
		{
			sources: [
				...paths.map((path) => source(path)),
				source("same"),
				"https://example.com/docs",
			],
		},
		"v2",
		{ fetcher },
	);
	assert.equal(result.incomplete, true);
	assert.match(result.text, /changed: changed/);
	assert.match(result.text, /-old setting\n\+new setting/);
	assert.match(result.text, /unchanged: same/);
	assert.match(result.text, /unchanged: empty/);
	assert.match(result.text, /missing: missing \(target/);
	for (const path of [
		"denied",
		"nil",
		"bad-base64",
		"malformed",
		"slow",
		"directory",
	])
		assert.match(result.text, new RegExp(`fetch failed: ${path}`));
	assert.match(result.text, /manual: https:\/\/example.com\/docs/);
	assert.ok(result.text.includes(`/compare/${oldSha}...${newSha}`));
	assert.equal(requests.filter((url) => url.includes("/commits/")).length, 2);
	assert.equal(
		requests.filter((url) => url.includes("/contents/same?")).length,
		2,
	);
});

test("moving baselines need an override; encoded refs and explicit baselines are supported", async () => {
	/** @type {typeof fetch} */
	const fetcher = async (input) => {
		const url = String(input);
		if (url.includes("/commits/refs%2Ftags%2F"))
			return new Response(null, { status: 404 });
		if (url.includes("/commits/")) {
			assert.ok(url.endsWith("release%2Fv2") || url.endsWith(oldSha));
			return Response.json({ sha: url.endsWith(oldSha) ? oldSha : newSha });
		}
		return Response.json(file(""));
	};
	const entry = { sources: [source("config.js", "main")] };
	const rejected = await adapterDiff(entry, "release/v2", { fetcher });
	assert.equal(rejected.incomplete, true);
	assert.match(rejected.text, /use --from/);
	const accepted = await adapterDiff(entry, "release/v2", {
		from: oldSha,
		fetcher,
	});
	assert.equal(accepted.incomplete, false);
	assert.match(accepted.text, /unchanged: config.js/);
	const encoded = await adapterDiff(
		{ sources: [source("config.js", "release%2Fv1")] },
		"release/v2",
		{ fetcher },
	);
	assert.match(encoded.text, /Baseline release\/v1/);
});

test("empty watchlists, ambiguous repositories, and invalid commit responses fail safely", async () => {
	const empty = await adapterDiff({ sources: [] }, "v2");
	assert.equal(empty.incomplete, true);
	assert.match(empty.text, /No targeted GitHub files/);
	await assert.rejects(
		adapterDiff(
			{ sources: [source("a"), "https://github.com/other/repo/blob/v1/b"] },
			"v2",
		),
		/--repo/,
	);
	await assert.rejects(
		adapterDiff({ sources: [source("a")] }, "v2", {
			fetcher: async () => Response.json(null),
		}),
		/Invalid commit/,
	);
});

test("CLI validates arguments and documents usage without network access", () => {
	for (const args of [[], ["nonexistent", "v2"], ["pi", "v2", "--from", ""]]) {
		const result = spawnSync(
			process.execPath,
			["scripts/adapter-diff.js", ...args],
			{ encoding: "utf8" },
		);
		assert.equal(result.status, 1);
	}
	const help = spawnSync(
		process.execPath,
		["scripts/adapter-diff.js", "--help"],
		{ encoding: "utf8" },
	);
	assert.equal(help.status, 0);
	assert.match(help.stdout, /--from/);
});
