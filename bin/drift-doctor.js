#!/usr/bin/env node
import { homedir } from "node:os";
import { formatPretty, packageVersion, runReport } from "../lib/report.js";

const USAGE = `   ~ ~ (  ~
  ( ~ ~
   .---.
  (  +  )  drift-doctor
   \`---'

usage: drift-doctor [--pretty] [--help] [--version]

Read-only wiring diagnostic for multi-CLI coding-agent setups: what each
CLI would actually load, and what is broken, shadowed, or duplicated.
JSON report goes to stdout. Exit codes: 0 = no drift, 1 = findings, 2 = error.

  --pretty    human-readable output instead of JSON
  --help      show this text
  --version   show the package version

"I diagnose my configs a quarter mile at a time."`;

/** @returns {number} exit code */
function main() {
	let pretty = false;
	for (const arg of process.argv.slice(2)) {
		if (arg === "--pretty") pretty = true;
		else if (arg === "--help") {
			console.log(USAGE);
			return 0;
		} else if (arg === "--version") {
			console.log(packageVersion);
			return 0;
		} else {
			console.error(`unknown argument: ${arg}`);
			console.error(USAGE);
			return 2;
		}
	}
	const home = homedir();
	const report = runReport({ cwd: process.cwd(), homeDir: home });
	const color = process.stdout.isTTY === true && !process.env.NO_COLOR;
	process.stdout.write(
		`${
			pretty
				? formatPretty(report, { homeDir: home, color })
				: JSON.stringify(report, null, 2)
		}\n`,
	);
	return report.findings.length === 0 ? 0 : 1;
}

try {
	process.exitCode = main();
} catch (err) {
	console.error(
		`drift-doctor: ${err instanceof Error ? err.message : String(err)}`,
	);
	process.exitCode = 2;
}
