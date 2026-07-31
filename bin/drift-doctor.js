#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { buildChanges } from "../lib/changes.js";
import {
	addLiveChecks,
	formatPretty,
	packageVersion,
	painter,
	runReport,
} from "../lib/report.js";

/** @param {NodeJS.WriteStream} stream */
const wantColor = (stream) => stream.isTTY === true && !process.env.NO_COLOR;

/** @param {boolean} color */
function usage(color) {
	const paint = painter(color);
	const dim = paint("2");
	return `${dim("   ~ ~ (  ~")}
${dim("  ( ~ ~")}
   .---.
  (  ${paint("31")("+")}  )  ${paint("1")("drift-doctor")}
   \`---'

usage: drift-doctor [--target CLI | --compare FROM TO] [--since REPORT] [--live] [--pretty] [--help] [--version]

Read-only wiring diagnostic for multi-CLI coding-agent setups: what each
CLI would actually load, and what is broken, shadowed, or duplicated.
JSON report goes to stdout. Exit codes: 0 = no confirmed errors, 1 = confirmed errors, 2 = command error.

  --target CLI emit a read-only setup plan for one adapter
  --compare    compare the effective wiring of two adapters
  --since      identify findings resolved or introduced since a prior JSON report
  --live       check public GitHub skill sources for upstream drift
  --pretty    human-readable output instead of JSON
  --help      show this text
  --version   show the package version

${dim(`"I diagnose my configs a quarter mile at a time."`)}`;
}

/** @returns {Promise<number>} exit code */
async function main() {
	let pretty = false;
	let live = false;
	let targetId;
	let sincePath;
	/** @type {[string, string] | undefined} */
	let compareIds;
	const args = process.argv.slice(2);
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === "--pretty") pretty = true;
		else if (arg === "--live") live = true;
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
			if (fromId === toId) {
				console.error("--compare FROM and TO must differ");
				return 2;
			}
			compareIds = [fromId, toId];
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
	let report = runReport({
		cwd: process.cwd(),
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
	const color = wantColor(process.stdout);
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
