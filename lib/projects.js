import { readVersion } from "./coverage.js";
import { runReport } from "./report.js";

/** @param {string[]} paths @param {string} homeDir @param {[string,string]} compareIds */
export function compareProjects(paths, homeDir, compareIds) {
	const versions = new Map();
	const reports = paths.map((cwd) =>
		runReport({
			cwd,
			homeDir,
			compareIds,
			runVersion(path, args, timeout) {
				const key = JSON.stringify([path, args, timeout]);
				if (!versions.has(key))
					versions.set(key, readVersion(path, args, timeout));
				return versions.get(key);
			},
		}),
	);
	const first = reports[0].comparison;
	if (!first) throw new Error("No comparison available");
	const seen = reports.map(
		(r) => new Set(r.comparison?.items.map((i) => JSON.stringify(i))),
	);
	const global = first.items.filter(
		(item) =>
			item.scope === "user" &&
			seen.every((set) => set.has(JSON.stringify(item))),
	);
	const shared = new Set(global.map((i) => JSON.stringify(i)));
	const selected = reports.map((r) => ({
		...r,
		comparison: r.comparison && {
			...r.comparison,
			items: r.comparison.items.filter((i) => !shared.has(JSON.stringify(i))),
		},
	}));
	return { reports, selected, global };
}
