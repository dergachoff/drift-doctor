#!/usr/bin/env node
import { readFileSync } from "node:fs";

const NPM = /^https:\/\/www\.npmjs\.com\/package\/(.+)\/v\/([^/]+)$/;
const PYPI = /^https:\/\/pypi\.org\/project\/([^/]+)\/([^/]+)\/?$/;
const GITHUB = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/releases\/tag\/(.+)$/;

/**
 * Derive where "latest" lives from an adapter's pinned source URLs.
 * @param {{ sources: string[], detect?: { verifiedVersion?: string } }} entry
 * @returns {{ kind: "npm" | "pypi" | "github", url: string, prefix?: string } | undefined}
 */
export function releaseLookup(entry) {
	const version = entry.detect?.verifiedVersion;
	for (const source of entry.sources) {
		let m = source.match(NPM);
		if (m)
			return { kind: "npm", url: `https://registry.npmjs.org/${m[1]}/latest` };
		m = source.match(PYPI);
		if (m) return { kind: "pypi", url: `https://pypi.org/pypi/${m[1]}/json` };
		m = source.match(GITHUB);
		if (m && version) {
			const tag = decodeURIComponent(m[3]);
			if (!tag.endsWith(version)) continue;
			return {
				kind: "github",
				url: `https://api.github.com/repos/${m[1]}/${m[2]}/releases?per_page=100`,
				prefix: tag.slice(0, -version.length),
			};
		}
	}
	return undefined;
}

/** @param {ReturnType<typeof releaseLookup> & {}} lookup */
async function fetchLatest(lookup) {
	/** @type {Record<string, string>} */
	const headers = { "user-agent": "drift-doctor-check-releases" };
	if (lookup.kind === "github" && process.env.GITHUB_TOKEN) {
		headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
	}
	const res = await fetch(lookup.url, { headers });
	if (!res.ok) throw new Error(`${res.status} ${lookup.url}`);
	const body = await res.json();
	if (lookup.kind === "npm") return body.version;
	if (lookup.kind === "pypi") return body.info.version;
	const prefix = lookup.prefix ?? "";
	/** @type {{ draft: boolean, prerelease: boolean, tag_name: string }[]} */
	const releases = body;
	const hit = releases.find(
		(r) => !r.draft && !r.prerelease && r.tag_name.startsWith(prefix),
	);
	return hit?.tag_name.slice(prefix.length);
}

async function main() {
	/** @type {(Parameters<typeof releaseLookup>[0] & { id: string })[]} */
	const clis = JSON.parse(
		readFileSync(new URL("../lib/data/clis.json", import.meta.url), "utf8"),
	);
	const rows = await Promise.all(
		clis.map(async (entry) => {
			const pinned = entry.detect?.verifiedVersion ?? "-";
			const lookup = releaseLookup(entry);
			if (!lookup)
				return [entry.id, pinned, "?", "no registry source; check manually"];
			try {
				const latest = (await fetchLatest(lookup)) ?? "?";
				return [entry.id, pinned, latest, latest === pinned ? "ok" : "NEWER"];
			} catch (error) {
				return [entry.id, pinned, "?", String(error)];
			}
		}),
	);
	const width = rows.map((r) => r.map((c) => c.length));
	const pad = (/** @type {string} */ c, /** @type {number} */ i) =>
		c.padEnd(Math.max(...width.map((w) => w[i])));
	for (const row of rows) console.log(row.map(pad).join("  "));
}

if (
	process.argv[1] &&
	import.meta.url === new URL(`file://${process.argv[1]}`).href
) {
	main().catch((error) => {
		console.error(error);
		process.exit(1);
	});
}
