#!/usr/bin/env node
import { homedir } from "node:os";
import {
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

usage: drift-doctor [--pretty] [--help] [--version]

Read-only wiring diagnostic for multi-CLI coding-agent setups: what each
CLI would actually load, and what is broken, shadowed, or duplicated.
JSON report goes to stdout. Exit codes: 0 = no confirmed errors, 1 = confirmed errors, 2 = command error.

  --pretty    human-readable output instead of JSON
  --help      show this text
  --version   show the package version

${dim(`"I diagnose my configs a quarter mile at a time."`)}`;
}

/** @returns {number} exit code */
function main() {
	let pretty = false;
	for (const arg of process.argv.slice(2)) {
		if (arg === "--pretty") pretty = true;
		else if (arg === "--help") {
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
	const home = homedir();
	const report = runReport({ cwd: process.cwd(), homeDir: home });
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
	process.exitCode = main();
} catch (err) {
	console.error(
		`drift-doctor: ${err instanceof Error ? err.message : String(err)}`,
	);
	process.exitCode = 2;
}
