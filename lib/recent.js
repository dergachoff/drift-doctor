import { createReadStream, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { createInterface } from "node:readline";
import { loadClis } from "./data/clis.js";
import { expandHome } from "./paths.js";

/** @param {string} homeDir @param {NodeJS.ProcessEnv} [env] */
export async function recentProjects(homeDir, env = process.env) {
	/** @type {Map<string,{path:string,lastUsed:string,agents:string[]}>} */
	const projects = new Map();
	const skipped = [];
	for (const { name, recent } of loadClis()) {
		if (!recent) continue;
		const root = env[recent.env] || expandHome(recent.home, homeDir);
		const path = resolve(root, recent.file);
		try {
			const lines = createInterface({
				input: createReadStream(path),
				crlfDelay: Infinity,
			});
			for await (const line of lines) {
				let row;
				try {
					row = JSON.parse(line);
				} catch {
					continue;
				}
				const dir = row?.[recent.directory];
				const time = row?.[recent.time];
				if (
					typeof dir !== "string" ||
					!isAbsolute(dir) ||
					/[\p{Cc}\p{Cf}]/u.test(dir) ||
					!(typeof time === "string" || typeof time === "number")
				)
					continue;
				const date = new Date(time);
				if (!Number.isFinite(date.getTime())) continue;
				const lastUsed = date.toISOString();
				const key = resolve(dir);
				const project = projects.get(key) ?? {
					path: key,
					lastUsed,
					agents: [],
				};
				if (project.lastUsed < lastUsed) project.lastUsed = lastUsed;
				if (!project.agents.includes(name)) project.agents.push(name);
				projects.set(key, project);
			}
		} catch (error) {
			if (
				!(error instanceof Error && "code" in error && error.code === "ENOENT")
			)
				skipped.push(name);
		}
	}
	return {
		projects: [...projects.values()]
			.filter(({ path }) => {
				try {
					return statSync(path).isDirectory();
				} catch {
					return false;
				}
			})
			.sort((a, b) => b.lastUsed.localeCompare(a.lastUsed)),
		skipped,
	};
}
