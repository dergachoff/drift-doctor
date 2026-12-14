#!/usr/bin/env node
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { buildChanges } from "../lib/changes.js";
import { loadClis } from "../lib/data/clis.js";
import { compareProjects } from "../lib/projects.js";
import { recentProjects } from "../lib/recent.js";
import {
	addLiveChecks,
	formatPretty,
	formatProjects,
	packageVersion,
	runReport,
	terminalBanner,
} from "../lib/report.js";

/** @param {NodeJS.WriteStream} stream */
const wantColor = (stream) => stream.isTTY === true && !process.env.NO_COLOR;

/** @param {boolean} color */
function usage(color) {
	return `${terminalBanner("Compare coding agents", color).join("\n")}

  drift-doctor                         Check this folder and global settings
  drift-doctor --tui                   Pick projects and agents
  drift-doctor --compare claude codex  See what changes when switching
  drift-doctor --target codex          Plan a setup from existing evidence

  --project DIR   Select a folder for --compare or --tui. Repeat for more.
  --recent        List folders from local history without scanning them
  --since FILE    Compare findings with a previous JSON report
  --live          Check public GitHub skill sources over the network
  --pretty        Force terminal text
  --json          Force structured output for agents
  --help          Show this help
  --version       Print the version

Use an adapter ID or executable name. Pipes receive JSON by default.
Exit codes   0  No confirmed errors   1  Confirmed errors   2  Command error`;
}

/** @returns {Promise<number>} exit code */
async function main() {
	let interactive = false;
	let pretty = false;
	let json = false;
	let recent = false;
	const projects = new Set();
	let live = false;
	let targetId;
	let sincePath;
	/** @type {[string, string] | undefined} */
	let compareIds;
	const args = process.argv.slice(2);
	const clis = loadClis();
	/** @param {string} name */
	function agentId(name) {
		const cli =
			clis.find((c) => c.id === name) ??
			clis.find((c) => c.detect.commands.includes(name));
		if (!cli)
			throw new Error(
				`unknown target ${JSON.stringify(name)}; known targets: ${clis.map((c) => c.id).join(", ")}`,
			);
		return cli.id;
	}
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === "--tui") interactive = true;
		else if (arg === "--json") json = true;
		else if (arg === "--pretty") pretty = true;
		else if (arg === "--recent") recent = true;
		else if (arg === "--project") {
			const dir = args[++index];
			if (
				!dir ||
				dir.startsWith("--") ||
				!statSync(dir, { throwIfNoEntry: false })?.isDirectory()
			)
				throw new Error("--project requires an existing directory");
			projects.add(resolve(dir));
		} else if (arg === "--live") live = true;
		else if (arg === "--since") {
			sincePath = args[index + 1];
			if (!sincePath || sincePath.startsWith("--")) {
				console.error("--since requires a prior JSON report path");
				return 2;
			}
			index += 1;
		} else if (arg === "--target") {
			targetId = args[index + 1];
			if (!targetId || targetId.startsWith("--")) {
				console.error("--target requires a CLI adapter id");
				return 2;
			}
			targetId = agentId(targetId);
			index += 1;
		} else if (arg === "--compare") {
			const fromId = args[index + 1];
			const toId = args[index + 2];
			if (
				!fromId ||
				fromId.startsWith("--") ||
				!toId ||
				toId.startsWith("--")
			) {
				console.error("--compare requires FROM and TO adapter ids");
				return 2;
			}
			compareIds = [agentId(fromId), agentId(toId)];
			if (compareIds[0] === compareIds[1]) {
				console.error("--compare FROM and TO must differ");
				return 2;
			}

			index += 2;
		} else if (arg === "--help") {
			console.log(usage(wantColor(process.stdout)));
			return 0;
		} else if (arg === "--version") {
			console.log(packageVersion);
			return 0;
		} else {
			console.error(`unknown argument: ${arg}`);
			console.error(usage(wantColor(process.stderr)));
			return 2;
		}
	}
	if (targetId && compareIds) {
		console.error("--target and --compare are mutually exclusive");
		return 2;
	}
	const home = homedir();
	const color = wantColor(process.stdout);
	if (json && (pretty || interactive))
		throw new Error("--json cannot be combined with --pretty or --tui");
	if (interactive) {
		if (pretty || live || recent || sincePath || targetId)
			throw new Error("--tui accepts --compare and --project only");
		if (!process.stdin.isTTY || !process.stdout.isTTY)
			throw new Error(
				"--tui needs an interactive terminal. Use --pretty for text output.",
			);
		const { runTui } = await import("../lib/tui.js");
		return runTui(
			[...projects],
			home,
			compareIds ?? ["claude-code", "codex"],
			color,
		);
	}
	pretty ||= !json && process.stdout.isTTY === true;
	if (recent) {
		if (projects.size || targetId || compareIds || sincePath || live)
			throw new Error(
				"--recent lists folders only. Use --project to compare them.",
			);
		const list = await recentProjects(home);
		if (pretty) {
			console.log("Recent folders · no configuration scanned");
			for (const p of list.projects)
				console.log(
					p.lastUsed.slice(0, 10),
					" ",
					p.path,
					" · ",
					p.agents.join(", "),
				);
			if (!list.projects.length) console.log("No recent folders found");
			if (list.skipped.length)
				console.error("Unreadable history for", list.skipped.join(", "));
		} else console.log(JSON.stringify(list, null, 2));
		return 0;
	}
	if (projects.size && (!compareIds || sincePath || live))
		throw new Error("--project requires --compare without --since or --live");
	if (projects.size > 1 && compareIds) {
		const { reports, selected, global } = compareProjects(
			[...projects],
			home,
			compareIds,
		);
		if (pretty) console.log(formatProjects(selected, global, home, color));
		else
			console.log(
				JSON.stringify(
					{
						global,
						projects: selected.map(({ cwd, comparison, findings }) => ({
							cwd,
							errors: findings
								.filter(
									(f) => f.severity === "error" && f.confidence === "confirmed",
								)
								.map(({ check, kind, evidence }) => ({
									check,
									kind,
									evidence,
								})),
							comparison,
						})),
					},
					null,
					2,
				),
			);
		return reports.some((r) =>
			r.findings.some(
				(f) => f.severity === "error" && f.confidence === "confirmed",
			),
		)
			? 1
			: 0;
	}
	let report = runReport({
		cwd: projects.values().next().value ?? process.cwd(),
		homeDir: home,
		targetId,
		compareIds,
	});
	if (live) report = await addLiveChecks(report, { homeDir: home });
	if (sincePath) {
		let previous;
		try {
			previous = JSON.parse(readFileSync(sincePath, "utf8"));
		} catch {
			throw new Error(`cannot read prior JSON report: ${sincePath}`);
		}
		report = { ...report, changes: buildChanges(report, previous) };
	}

	process.stdout.write(
		`${
			pretty
				? formatPretty(report, { homeDir: home, color })
				: JSON.stringify(report, null, 2)
		}\n`,
	);
	return report.findings.some(
		(finding) =>
			finding.severity === "error" && finding.confidence === "confirmed",
	)
		? 1
		: 0;
}

try {
	process.exitCode = await main();
} catch (err) {
	console.error(
		`drift-doctor: ${err instanceof Error ? err.message : String(err)}`,
	);
	process.exitCode = 2;
}
