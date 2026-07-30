#!/usr/bin/env node
import { homedir } from "node:os";
import { formatPretty, packageVersion, runReport } from "../lib/report.js";

const USAGE = `usage: drift-doctor [--pretty] [--help] [--version]

Read-only diagnostic for multi-CLI agent coding setups.
JSON report goes to stdout. Exit codes: 0 = no findings, 1 = findings, 2 = error.

  --pretty    human-readable output instead of JSON
  --help      show this text
  --version   show the package version`;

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
	process.stdout.write(
		`${pretty ? formatPretty(report, home) : JSON.stringify(report, null, 2)}\n`,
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
