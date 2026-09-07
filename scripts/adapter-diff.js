#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const BLOB = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/blob\/([^/]+)\/(.+)$/;
const SHA = /^[a-f0-9]{40}$/i;

/** @param {Buffer} before @param {Buffer} after */
function diff(before, after) {
	const dir = mkdtempSync(join(tmpdir(), "drift-adapter-"));
	try {
		writeFileSync(join(dir, "old"), before);
		writeFileSync(join(dir, "new"), after);
		const result = spawnSync(
			"git",
			[
				"diff",
				"--no-index",
				"--no-ext-diff",
				"--no-textconv",
				"--no-color",
				"--",
				"old",
				"new",
			],
			{ cwd: dir, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 },
		);
		if (result.error) throw result.error;
		if (result.status !== 0 && result.status !== 1)
			throw new Error(`git diff failed: ${result.stderr}`);
		return result.stdout;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

/**
 * @param {{ sources: string[] }} entry
 * @param {string} target
 * @param {{ from?: string, repo?: string, fetcher?: typeof fetch }} options
 */
export async function adapterDiff(entry, target, options = {}) {
	const { from, repo, fetcher = fetch } = options;
	const files = [...new Set(entry.sources)].flatMap((source) => {
		const match = source.match(BLOB);
		return match && (!repo || match[1] === repo)
			? [
					{
						source,
						repo: match[1],
						ref: decodeURIComponent(match[2]),
						path: match[3],
					},
				]
			: [];
	});
	const lines = entry.sources
		.filter((source) => !files.some((file) => file.source === source))
		.map((source) => `manual: ${source}`);
	if (!files.length)
		return {
			text: [
				...lines,
				"No targeted GitHub files; review sources manually.",
			].join("\n"),
			incomplete: true,
		};
	if (new Set(files.map((file) => file.repo)).size > 1)
		throw new Error(
			"Sources span repositories; select one with --repo owner/name.",
		);

	const base = `https://api.github.com/repos/${files[0].repo}`;
	/** @type {Record<string, string>} */
	const headers = {
		accept: "application/vnd.github+json",
		"user-agent": "drift-doctor-adapter-diff",
	};
	if (process.env.GITHUB_TOKEN)
		headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
	/** @param {string} path @param {boolean} [missingAllowed] */
	async function get(path, missingAllowed = false) {
		const response = await fetcher(`${base}/${path}`, {
			headers,
			signal: AbortSignal.timeout(15000),
			redirect: "error",
		});
		if (missingAllowed && response.status === 404) return undefined;
		if (!response.ok)
			throw new Error(`HTTP ${response.status}: ${base}/${path}`);
		return response.json();
	}
	/** @type {Map<string, string>} */
	const commits = new Map();
	/** @param {string} ref @param {boolean} [requireTag] */
	async function resolve(ref, requireTag = false) {
		const lookup = requireTag && !SHA.test(ref) ? `refs/tags/${ref}` : ref;
		const cached = commits.get(lookup);
		if (cached) return cached;
		const body = await get(`commits/${encodeURIComponent(lookup)}`, requireTag);
		if (body === undefined)
			throw new Error(
				`Baseline ${ref} not found; use --from with the previously verified commit or tag.`,
			);
		const sha = body?.sha;
		if (typeof sha !== "string" || !SHA.test(sha))
			throw new Error(`Invalid commit response for ${ref}`);
		commits.set(lookup, sha);
		return sha;
	}
	/** @param {string} path @param {string} sha */
	async function content(path, sha) {
		const body = await get(`contents/${path}?ref=${sha}`, true);
		if (body === undefined) return null;
		if (
			body?.type !== "file" ||
			body.encoding !== "base64" ||
			typeof body.content !== "string"
		)
			throw new Error(`Unsupported file response: ${path}`);
		const bytes = Buffer.from(body.content, "base64");
		if (bytes.toString("base64") !== body.content.replace(/\s/g, ""))
			throw new Error(`Invalid base64 content: ${path}`);
		return bytes;
	}
	const targetSha = await resolve(target);
	let incomplete = false;
	const compared = new Set();
	for (const file of files) {
		try {
			const oldSha = await resolve(from ?? file.ref, !from);
			const comparison = `https://github.com/${file.repo}/compare/${oldSha}...${targetSha}`;
			if (!compared.has(comparison)) {
				lines.push(`Review release notes and changed paths: ${comparison}`);
				compared.add(comparison);
			}
			lines.push(
				`old: https://github.com/${file.repo}/blob/${oldSha}/${file.path}`,
				`new: https://github.com/${file.repo}/blob/${targetSha}/${file.path}`,
			);
			const [before, after] = await Promise.all([
				content(file.path, oldSha),
				content(file.path, targetSha),
			]);
			if (before === null || after === null) {
				incomplete = true;
				lines.push(
					`missing: ${file.path} (${before === null ? "baseline" : ""}${before === null && after === null ? " and " : ""}${after === null ? "target" : ""}; HTTP 404, check path/access)`,
				);
			} else if (before.equals(after)) {
				lines.push(`unchanged: ${file.path}`);
			} else {
				lines.push(`changed: ${file.path}`, diff(before, after));
			}
		} catch (error) {
			incomplete = true;
			lines.push(
				`fetch failed: ${file.path}: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}
	lines.push(
		"Targeted evidence only: follow changed callers/helpers and new loaders before updating adapter verification.",
	);
	return { text: lines.join("\n"), incomplete };
}

async function main() {
	const { positionals, values } = parseArgs({
		allowPositionals: true,
		options: {
			from: { type: "string" },
			repo: { type: "string" },
			help: { type: "boolean" },
		},
	});
	if (values.help) {
		console.log(
			"Usage: npm run adapter-diff -- <adapter> <target-ref> [--from <baseline-ref>] [--repo owner/name]",
		);
		return;
	}
	if (
		positionals.length !== 2 ||
		!positionals.every(Boolean) ||
		values.from === "" ||
		values.repo === ""
	)
		throw new Error("Expected <adapter> <target-ref>; see --help.");
	/** @type {{ id: string, sources: string[] }[]} */
	const entries = JSON.parse(
		readFileSync(new URL("../lib/data/clis.json", import.meta.url), "utf8"),
	);
	const entry = entries.find((entry) => entry.id === positionals[0]);
	if (!entry) throw new Error(`Unknown adapter: ${positionals[0]}`);
	const report = await adapterDiff(entry, positionals[1], values);
	console.log(report.text);
	if (report.incomplete) process.exitCode = 1;
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(process.argv[1]).href
) {
	main().catch((error) => {
		console.error(`fetch failed: ${error.message}`);
		process.exitCode = 1;
	});
}
