import { readFileSync } from "node:fs";
import { sep } from "node:path";
import { resolveAgentConfig } from "./agent-config.js";
import { buildBootstrap } from "./bootstrap.js";
import { inspectAgentRegistries } from "./checks/agents.js";
import { checkCompatibility } from "./checks/compatibility.js";
import { inspectHooks } from "./checks/hooks.js";
import { resolveLoadPaths } from "./checks/load-paths.js";
import { inspectMcp } from "./checks/mcp.js";
import { inspectMemory } from "./checks/memory.js";
import { checkShadowing } from "./checks/shadowing.js";
import { inspectSkillLocks } from "./checks/skill-locks.js";
import { inspectSkillUpdates } from "./checks/skill-updates.js";
import { inspectSkills } from "./checks/skills.js";
import { checkSymlinks } from "./checks/symlinks.js";
import { buildComparison } from "./compare.js";
import { resolveCoverage } from "./coverage.js";
import { loadClis, resolveCliVersion } from "./data/clis.js";
import { classifyFindings } from "./findings.js";
import { dirsUp } from "./paths.js";

/**
 * A finding from any check. Core fields every finding carries: check, kind,
 * message, suggestedFix. Remaining fields (path, cli, server, event, hops,
 * definitions, source, verified, ...) are check-specific evidence; see the
 * per-check typedefs. The schema versions with the package version.
 *
 * @typedef {import("./checks/shadowing.js").Finding
 * 	| import("./checks/symlinks.js").SymlinkFinding
 * 	| import("./checks/mcp.js").McpFinding
 * 	| import("./checks/hooks.js").HookFinding
 * 	| import("./checks/skill-locks.js").SkillLockFinding
 * 	| import("./checks/skill-updates.js").SkillUpdateFinding
 * 	| import("./checks/skills.js").SkillFinding
 * 	| import("./checks/memory.js").MemoryFinding
 * 	| import("./checks/agents.js").AgentRegistryFinding
 * 	| import("./checks/compatibility.js").CompatibilityFinding
 * 	| import("./agent-config.js").ConfigFinding} Finding
 */

/** @typedef {Finding & import("./findings.js").Classification} ReportedFinding */

/**
 * @typedef {object} Report
 * @property {string} version - package version; the finding schema versions with it
 * @property {string} cwd - directory the report was run against
 * @property {import("./coverage.js").Coverage} coverage - installed, supported, and checked CLI surfaces
 * @property {import("./checks/load-paths.js").CliResolution[]} loadPaths - what each CLI would load, per scope
 * @property {import("./checks/skills.js").Skill[]} skills - discovered local skills
 * @property {import("./checks/skill-locks.js").SkillLockInspection[]} skillLocks - existing skill locks checked against disk
 * @property {import("./checks/memory.js").MemoryRepository[]} memoryRepositories - metadata-only Git provenance for agent memory
 * @property {import("./checks/skill-updates.js").SkillUpdateReport} [skillUpdates] - opt-in public GitHub freshness
 * @property {import("./changes.js").Changes} [changes] - findings resolved or introduced since a prior report
 * @property {ReportedFinding[]} findings - everything broken, shadowed, or duplicated
 * @property {import("./bootstrap.js").Bootstrap} [bootstrap] - target-specific read-only setup plan
 * @property {import("./compare.js").Comparison} [comparison] - verified switch comparison
 */

/**
 * ANSI painter; identity function when color is off.
 *
 * @type {(color: boolean) => (code: string) => (s: string) => string}
 */
export const painter = (color) => (code) => (s) =>
	color ? `\x1b[${code}m${s}\x1b[0m` : s;

/** @param {string} subtitle @param {boolean} color */
export function terminalBanner(subtitle, color, live = false) {
	const paint = painter(color),
		teal = paint("1;38;5;80");
	return [
		`${teal("   ──     ▄██████▄")}      ${paint("1")("D R I F T  /  D O C T O R")}`,
		`${teal(" ━━━▄▄▄▄██▀  ") + paint("1;38;5;209")("✚") + teal("  ▀██▄▄")}   ${subtitle}`,
		`${teal("  ▀▀◉▀▀▀▀▀▀▀▀▀▀▀◉▀▀▀")}    ${paint("2")(live ? "Live scan  ·  Read only" : "Local scan  ·  Read only")}`,
	];
}

export const packageVersion = /** @type {{ version: string }} */ (
	JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))
).version;

/**
 * Runs every check against a directory and returns the full report.
 *
 * @param {object} opts
 * @param {string} opts.cwd
 * @param {string} opts.homeDir
 * @param {string} [opts.pathEnv] - PATH value to resolve binaries against
 * @param {(path: string, args: string[], timeoutMs?: number) => string | null} [opts.runVersion]
 * @param {Record<string, string | undefined>} [opts.env]
 * @param {NodeJS.Platform} [opts.platform]
 * @param {NodeJS.Architecture} [opts.arch]
 * @param {(gitPath: string, repoPath: string) => string[] | null} [opts.readMemoryConfigNames]
 * @param {string} [opts.targetId]
 * @param {[string, string]} [opts.compareIds]
 * @returns {Report}
 */
export function runReport({
	cwd,
	homeDir,
	pathEnv = process.env.PATH ?? "",
	runVersion,
	env = process.env,
	platform,
	arch,
	readMemoryConfigNames,
	targetId,
	compareIds,
}) {
	if (targetId && compareIds)
		throw new Error(
			"target setup and switch comparison are mutually exclusive",
		);
	if (compareIds && compareIds[0] === compareIds[1])
		throw new Error("comparison endpoints must differ");
	const clis = loadClis().filter(
		(cli) => !compareIds || compareIds.includes(cli.id),
	);
	const coverage = resolveCoverage({
		clis,
		pathEnv,
		homeDir,
		cwd,
		platform,
		runVersion,
	});
	const checkedVersions = new Map(
		coverage.clis
			.filter((cli) => cli.status === "checked")
			.map((cli) => [cli.id, cli.version]),
	);
	const checkedClis = clis.flatMap((cli) => {
		const version = checkedVersions.get(cli.id);
		const resolved = version ? resolveCliVersion(cli, version) : null;
		return resolved ? [resolved] : [];
	});
	const configured = resolveAgentConfig({
		clis: checkedClis,
		cwd,
		homeDir,
		env,
		platform,
	});
	const configuredClis = configured.clis;
	const skillReport = inspectSkills({ cwd, homeDir, clis: configuredClis });
	const lockReport = compareIds
		? { locks: [], findings: [] }
		: inspectSkillLocks({ cwd, homeDir, env });
	const mcpReport = inspectMcp({
		cwd,
		homeDir,
		clis: configuredClis,
		pathEnv,
	});
	const hookReport = inspectHooks({
		cwd,
		homeDir,
		clis: configuredClis,
		pathEnv,
	});
	const memoryReport = inspectMemory({
		cwd,
		homeDir,
		clis: configuredClis,
		pathEnv,
		env,
		platform,
		readConfigNames: readMemoryConfigNames,
	});
	if (lockReport.locks.length > 0) coverage.checks.push("skill-locks");
	const findings = classifyFindings([
		...configured.findings,
		...inspectAgentRegistries({
			cwd,
			homeDir,
			clis: configuredClis,
			pathEnv,
			platform,
			arch,
		}),
		...checkCompatibility({ cwd, homeDir, clis: configuredClis }),
		...checkShadowing({
			projectDirs: dirsUp(cwd, "git-root"),
			homeDir,
			clis: configuredClis,
		}),
		...checkSymlinks({ cwd, homeDir, clis: configuredClis }),
		...mcpReport.findings,
		...hookReport.findings,
		...memoryReport.findings,
		...skillReport.findings,
		...lockReport.findings,
	]);
	const loadPaths = resolveLoadPaths({ cwd, homeDir, clis: configuredClis });
	const report = {
		version: packageVersion,
		cwd,
		coverage,
		loadPaths,
		skills: skillReport.skills,
		skillLocks: lockReport.locks,
		memoryRepositories: memoryReport.repositories,
		findings,
	};
	const allClis = configuredAll(clis, configured.clis);
	/** @param {string} id */
	const bootstrap = (id) =>
		buildBootstrap({
			targetId: id,
			cwd,
			homeDir,
			coverage,
			clis: allClis,
			loadPaths,
			skills: skillReport.skills,
			memoryRepositories: memoryReport.repositories,
			findings,
		});
	if (targetId) return { ...report, bootstrap: bootstrap(targetId) };
	if (compareIds) {
		const [fromId, toId] = compareIds;
		return {
			...report,
			comparison: buildComparison({
				loadPaths,
				from: bootstrap(fromId),
				to: bootstrap(toId),
				skills: skillReport.skills,
				mcpServers: mcpReport.servers,
				disabled: mcpReport.disabled,
				mcpIncompleteClis: mcpReport.incompleteClis,
				hookEvents: hookReport.events,
				hookIncompleteClis: hookReport.incompleteClis,
			}),
		};
	}
	return report;
}

/**
 * @param {Report} report
 * @param {object} opts
 * @param {string} opts.homeDir
 * @param {Record<string, string | undefined>} [opts.env]
 * @param {typeof fetch} [opts.fetchFn]
 * @returns {Promise<Report>}
 */
export async function addLiveChecks(
	report,
	{ homeDir, env = process.env, fetchFn = fetch },
) {
	const updates = await inspectSkillUpdates({
		cwd: report.cwd,
		homeDir,
		env,
		fetchFn,
	});
	return {
		...report,
		coverage: {
			...report.coverage,
			checks: [...new Set([...report.coverage.checks, "skill-updates-live"])],
		},
		skillUpdates: updates.report,
		findings: [...report.findings, ...classifyFindings(updates.findings)],
	};
}

/**
 * Keeps unchecked registry entries while using relocated config paths for checked CLIs.
 * @param {import("./data/clis.js").CliEntry[]} all
 * @param {import("./data/clis.js").CliEntry[]} checked
 */
function configuredAll(all, checked) {
	const byId = new Map(checked.map((cli) => [cli.id, cli]));
	return all.map((cli) => byId.get(cli.id) ?? cli);
}

/** @param {import("./bootstrap.js").Bootstrap["target"]} target */
function targetLabel(target) {
	const version = target.version ? ` ${target.version}` : "";
	const assumed = target.assumed
		? ` (assumed from ${target.verifiedVersion})`
		: "";
	return `${target.status}${version}${assumed}`;
}

// Config values can contain terminal controls. Escape them before adding our own color and line breaks.
/** @template T @param {T} value @returns {T} */
function displayCopy(value) {
	return JSON.parse(
		JSON.stringify(value, (_, v) =>
			typeof v === "string"
				? v.replace(
						/[\p{Cc}\p{Cf}]/gu,
						(c) => `\\u{${c.codePointAt(0)?.toString(16)}}`,
					)
				: v,
		),
	);
}

/**
 * Terminal output abbreviates paths. JSON keeps the original absolute paths.
 *
 * @param {Report} report
 * @param {object} [opts]
 * @param {string} [opts.homeDir] - collapse this prefix to ~
 * @param {boolean} [opts.color] - emit ANSI colors
 * @returns {string}
 */
export function formatPretty(report, { homeDir = "", color = false } = {}) {
	report = displayCopy(report);
	homeDir = displayCopy(homeDir);
	const paint = painter(color);
	const green = paint("32");
	const yellow = paint("33");
	const red = paint("31");
	const dim = paint("2");
	const bold = paint("1");

	const n = report.findings.length;
	const diagnosticFindings = report.skillUpdates
		? report.findings.filter((finding) => {
				if (finding.check === "skill-updates") return false;
				if (
					finding.check !== "skill-locks" ||
					![
						"missing-skill",
						"modified-skill",
						"unreadable-skill",
						"invalid-entry",
					].includes(finding.kind)
				)
					return true;
				return !report.skillUpdates?.actions.some(
					(action) =>
						action.skills.includes(finding.name) &&
						action.evidence.some(({ path }) =>
							finding.evidence.some((item) => item.path === path),
						),
				);
			})
		: report.findings;
	const errors = report.findings.filter(
		(finding) =>
			finding.severity === "error" && finding.confidence === "confirmed",
	);
	const failures = errors.length;
	const advisories = n - failures;
	const lines =
		(process.stdout.columns ?? 80) >= 62
			? [
					...terminalBanner(
						`v${report.version}`,
						color,
						Boolean(report.skillUpdates),
					),
					"",
					bold(report.cwd),
					"",
				]
			: [bold("✚ drift-doctor"), report.cwd, ""];
	if (report.changes) {
		const changes = report.changes;
		const symbol =
			changes.status === "improved"
				? green("✓")
				: ["regressed", "mixed"].includes(changes.status)
					? yellow("!")
					: changes.status === "unknown"
						? "?"
						: green("=");
		lines.push(
			bold(`changes · ${changes.status}`),
			`  ${symbol} ${changes.resolved.length} resolved · ${changes.introduced.length} introduced · ${changes.unchanged} unchanged`,
		);
		if (changes.reason) lines.push(dim(`    ${changes.reason}`));
		for (const finding of changes.resolved) {
			lines.push(
				`  ${green("✓")} resolved ${finding.check}:${finding.kind} · ${finding.evidence.map(({ path, pointer = "" }) => `${path}${pointer}`).join(", ")}`,
			);
		}
		for (const finding of changes.introduced) {
			lines.push(
				`  ${yellow("!")} introduced ${finding.check}:${finding.kind} · ${finding.evidence.map(({ path, pointer = "" }) => `${path}${pointer}`).join(", ")}`,
			);
		}
		lines.push("");
	}
	const finish = () => {
		let out = lines.join("\n");
		out = out.replaceAll(`${report.cwd}${sep}`, `.${sep}`);
		if (homeDir) out = out.replaceAll(`${homeDir}${sep}`, `~${sep}`);
		return out;
	};
	if (report.comparison) {
		const comparison = report.comparison;
		const status =
			comparison.status === "same"
				? green("= same")
				: comparison.status === "different"
					? yellow("! different")
					: "? unknown";
		lines.push(
			bold(`switch · ${comparison.from.name} → ${comparison.to.name}`),
			`  ${status}`,
			dim(`  ${targetLabel(comparison.from)} → ${targetLabel(comparison.to)}`),
			...errors.map((e) => `  ${red("✗")} ${e.message}`),
		);
		if (comparison.blockers.length) {
			lines.push(
				"",
				bold("Comparison unavailable"),
				...comparison.blockers.map((b) => `  ? ${b.instruction}`),
			);
			return finish();
		}
		for (const scope of ["project", "user"]) {
			const changes = comparison.items.filter((i) => i.scope === scope);
			lines.push(
				"",
				bold(scope === "project" ? "This project" : "Global"),
				...(changes.length
					? changeLines(changes, comparison)
					: ["  No differences identified in checked files"]),
			);
		}
		lines.push("", bold("Coverage"));
		for (const surface of comparison.surfaces) {
			const symbol =
				surface.result === "same"
					? green("=")
					: surface.result === "different"
						? yellow("!")
						: "?";
			lines.push(`  ${symbol} ${surface.name.padEnd(8)} ${surface.reason}`);
		}
		lines.push(
			dim(
				"  Only checked declarations are compared. Plugin coverage, access and runtime behavior may differ.",
			),
		);
		if (n > 0) {
			lines.push(
				"",
				dim(
					`setup diagnostic: ${failures} confirmed error${failures === 1 ? "" : "s"} · ${advisories} ${advisories === 1 ? "advisory" : "advisories"}; use --json for evidence`,
				),
			);
		}
		if (report.skillUpdates) {
			lines.push(
				"",
				dim(`live skills: ${skillUpdateSummary(report.skillUpdates)}`),
			);
		}
		return finish();
	}
	if (report.bootstrap) {
		const bootstrap = report.bootstrap;
		lines.push(
			bold(`target setup · ${bootstrap.target.name}`),
			dim(`  ${bootstrap.status} · ${targetLabel(bootstrap.target)}`),
		);
		for (const surface of bootstrap.surfaces) {
			const symbol = ["loaded", "discovered", "declared"].includes(
				surface.state,
			)
				? green("✓")
				: surface.state === "unknown"
					? "?"
					: yellow("!");
			lines.push(
				`  ${symbol} ${surface.name}${surface.scope ? ` · ${surface.scope}` : ""} · ${surface.state} (${surface.coverage})`,
			);
		}
		lines.push("", bold("next"));
		for (const [index, step] of bootstrap.steps.entries()) {
			lines.push(`  ${index + 1}. ${step.instruction}`);
		}
		if (n > 0) {
			lines.push(
				"",
				dim(
					`setup diagnostic: ${failures} confirmed error${failures === 1 ? "" : "s"} · ${advisories} ${advisories === 1 ? "advisory" : "advisories"}; run without --target for details`,
				),
			);
		}
		if (report.skillUpdates) {
			lines.push(
				"",
				dim(`live skills: ${skillUpdateSummary(report.skillUpdates)}`),
			);
		}
		return finish();
	}
	if (!report.coverage.detected && !n && !report.skillUpdates) {
		lines.push(
			"No supported agents detected.",
			"Check PATH or install an agent, then run drift-doctor again.",
		);
		return finish();
	}
	if (n === 0) {
		const verdict = `${report.coverage.checked} of ${report.coverage.detected} detected CLIs`;
		lines.push(
			report.coverage.checked > 0
				? `══════════════════▸  ${green(`✓ 0 findings across ${verdict}`)}`
				: `══════════════════▸  ${dim("– 0 findings · no detected CLI was checked")}`,
		);
	} else if (failures > 0) {
		lines.push("══════════╗");
		const verdict =
			advisories > 0
				? `${failures} confirmed error${failures === 1 ? "" : "s"} · ${advisories} ${advisories === 1 ? "advisory" : "advisories"}`
				: `${n} finding${n === 1 ? "" : "s"} — you're sideways`;
		lines.push(`          ╚═══════▸  ${red(`✗ ${verdict}`)}`);
	} else {
		lines.push(
			`══════════════════▸  ${yellow(`! ${n} advisory finding${n === 1 ? "" : "s"}`)}`,
		);
	}
	lines.push("");
	if (diagnosticFindings.length > 0) {
		lines.push(bold("symptoms"), "");
		/** @type {Map<string,string[]>} */
		const missing = new Map();
		for (const finding of diagnosticFindings) {
			if (finding.check === "skill-locks" && finding.kind === "missing-skill") {
				const lock = finding.evidence[0].path;
				const group = missing.get(lock) ?? [];
				group.push(finding.name);
				missing.set(lock, group);
				continue;
			}
			if (
				finding.check === "mcp" &&
				finding.kind === "drifted" &&
				finding.definitions
			) {
				const agents = [...new Set(finding.definitions.map((d) => d.cli))];
				lines.push(
					`  ${yellow("!")} MCP · ${bold(finding.server ?? "")} · different launch settings`,
					dim(`      Compare ${agents.join(", ")} before syncing.`),
				);
				continue;
			}
			if (
				finding.check === "skills" &&
				finding.kind === "collision" &&
				finding.copies
			) {
				lines.push(
					`  ${yellow("!")} Skill · ${bold(finding.name)} · ${finding.copies.length} copies`,
					dim(
						`      Check which copy ${finding.ambiguousClis?.join(", ") || "each agent"} loads.`,
					),
				);
				continue;
			}
			const symbol = finding.severity === "error" ? red("✗") : yellow("!");
			lines.push(
				`  ${symbol} ${finding.severity} · ${finding.confidence} · ${finding.check}  ${finding.message}`,
			);
			lines.push(`      ${dim(`fix: ${finding.suggestedFix}`)}`);
		}
		for (const [path, names] of missing) {
			lines.push(
				`  ${yellow("!")} ${names.length} missing skill${names.length === 1 ? "" : "s"} · ${path}`,
				`      ${names.join(", ")}`,
				dim(
					"      Restore the skills or remove stale lock entries after review.",
				),
			);
		}
		lines.push("");
	}
	lines.push(bold("coverage"));
	lines.push(
		dim(
			`  ${report.coverage.checked} of ${report.coverage.detected} detected CLIs checked`,
		),
	);
	lines.push(dim(`  checks: ${report.coverage.checks.join(", ") || "none"}`));
	for (const cli of report.coverage.clis) {
		const version = cli.version ? ` ${cli.version}` : "";
		switch (cli.status) {
			case "checked": {
				const partial =
					cli.unsupportedSurfaces.length || cli.unknownSurfaces.length;
				const assumed = cli.assumed
					? ` (assumed from ${cli.verifiedVersion})`
					: "";
				lines.push(
					`  ${green("✓")} ${cli.name}${version}${assumed}${partial ? dim(" · partial coverage") : ""}`,
				);
				break;
			}
			case "unsupported":
				lines.push(dim(`  – ${cli.name}${version} · detected, unsupported`));
				break;
			case "unknown-version":
				lines.push(
					`  ? ${cli.name} · detected, version unknown; supported surfaces not checked`,
				);
				break;
			case "state-only":
				lines.push(
					`  ? ${cli.name} · configuration found at ${cli.path}; executable not detected`,
				);
				break;
			case "unverified-version":
				lines.push(
					`  ? ${cli.name}${version} · knowledge verified at ${cli.verifiedVersion}; not checked`,
				);
				break;
		}
	}
	lines.push("");
	if (report.memoryRepositories.length > 0) {
		lines.push(bold("memory provenance"));
		for (const repository of report.memoryRepositories) {
			const healthy =
				repository.gitBacked &&
				repository.preCommit === "present" &&
				repository.origin !== "not-configured" &&
				(repository.mirror !== "configured" ||
					repository.postCommit === "present");
			lines.push(
				`  ${healthy ? green("✓") : yellow("!")} ${repository.cli} · ${repository.active ? "active · " : ""}${repository.backend} · ${repository.gitBacked ? "git-backed" : "not git-backed"}`,
				dim(
					`      origin ${repository.origin} · mirror ${repository.mirror} · pre-commit ${repository.preCommit} · post-commit ${repository.postCommit} · ${repository.path}`,
				),
			);
		}
		lines.push("");
	}
	if (report.skillUpdates) {
		lines.push(
			bold("live skill maintenance"),
			dim(
				`  ${report.skillUpdates.status} · ${skillUpdateSummary(report.skillUpdates)}`,
			),
		);
		const upstreamLabels = {
			current: "upstream current",
			"update-available": "update available",
			"removed-upstream": "removed upstream",
			unknown: "upstream unknown",
		};
		const localLabels = {
			"matches-lock": "matches lock",
			present: "present locally",
			missing: "missing locally",
			modified: "modified locally",
			unreadable: "unreadable locally",
			invalid: "invalid lock entry",
		};
		for (const action of report.skillUpdates.actions) {
			const symbol = action.state === "unknown" ? "?" : yellow("!");
			lines.push(
				`  ${symbol} ${action.scope} · ${localLabels[action.localState]} · ${upstreamLabels[action.state]} · ${action.skills.map((name) => JSON.stringify(name)).join(", ")}`,
			);
			const sources =
				action.sources.length > 0
					? `sources: ${action.sources.join(", ")}`
					: "source unavailable";
			lines.push(
				dim(
					`      ${sources} · ${action.reasons.join("; ")} · locks: ${action.evidence.map(({ path }) => path).join(", ")}`,
				),
			);
		}
		lines.push("");
	}
	lines.push(bold("load paths"));
	if (!report.loadPaths.some((r) => r.files.length)) {
		lines.push(dim("  No rule files found in checked locations"));
	}
	for (const resolution of report.loadPaths) {
		if (!resolution.files.length) continue;
		lines.push(
			`  ${resolution.cli} · ${resolution.scope === "user" ? "global" : "project"}`,
		);
		if (resolution.overBudget)
			lines.push(
				yellow(
					`    ! ${resolution.overBudget.bytes} bytes exceed the ${resolution.overBudget.limit} byte project limit`,
				),
			);
		for (const file of resolution.files) {
			const reason = file.reason ? dim(` — ${file.reason}`) : "";
			lines.push(
				file.loads
					? `    ${green("✓")} ${file.path}${reason}`
					: `${dim(`    – ${file.path}`)}${reason}`,
			);
		}
	}
	lines.push(
		"",
		dim("Explore  drift-doctor --tui     Full report  drift-doctor --json"),
	);
	return finish();
}

/** @param {import("./checks/skill-updates.js").SkillUpdateReport} updates */
function skillUpdateSummary(updates) {
	return `${updates.current} current · ${updates.updates} updates · ${updates.removed} removed · ${updates.unknown} unknown`;
}

/** @param {import("./compare.js").ScopedChange[]} items @param {import("./compare.js").Comparison} comparison */
function changeLines(items, comparison) {
	const labels = {
		overBudget: "Check instruction limit",
		fromOnly: `Only in ${comparison.from.name}`,
		changed: "Different",
		disabledTo: `Disabled in ${comparison.to.name}`,
		disabledFrom: `Disabled in ${comparison.from.name}`,
		otherScope: "Different scope",
		toOnly: `Only in ${comparison.to.name}`,
	};
	const types = {
		skills: "Skills",
		hooks: "Hooks",
		mcp: "MCP",
		rules: "Rules",
	};
	const lines = [];
	for (const [kind, label] of Object.entries(labels)) {
		const selected = items.filter((i) => i.kind === kind);
		if (!selected.length) continue;
		lines.push(`  ${label}`);
		for (const [surface, title] of Object.entries(types)) {
			const names = selected
				.filter((i) => i.surface === surface)
				.map((i) =>
					i.fromScope && i.toScope && i.fromScope !== i.toScope
						? `${i.name} (${i.fromScope === "user" ? "global" : "project"} → ${i.toScope === "user" ? "global" : "project"})`
						: i.name,
				)
				.sort();
			if (!names.length) continue;
			const prefix = `    ${title.padEnd(8)}`;
			let row = prefix;
			for (const name of names) {
				if (
					row.length > prefix.length &&
					row.length + name.length > (process.stdout.columns || 80)
				) {
					lines.push(row);
					row = " ".repeat(prefix.length);
				}
				row += (row.length > prefix.length ? ", " : "") + name;
			}
			lines.push(row);
		}
	}
	return lines;
}

/**
 * @param {Report[]} reports
 * @param {import("./compare.js").ScopedChange[]} global
 * @param {string} home
 * @param {boolean} color
 */
export function formatProjects(reports, global, home, color) {
	reports = displayCopy(reports);
	global = displayCopy(global);
	home = displayCopy(home);
	const c = reports[0].comparison;
	if (!c) return "";
	const bold = painter(color)("1");
	const lines = [
		bold(`switch · ${c.from.name} → ${c.to.name}`),
		`${reports.length} projects · static configuration`,
	];
	if (c.blockers.length)
		lines.push(
			"",
			bold("Comparison unavailable"),
			...c.blockers.map((b) => `  ? ${b.instruction}`),
		);
	if (global.length)
		lines.push(
			"",
			bold("Global · shared across these projects"),
			...changeLines(global, c),
		);
	for (const r of reports) {
		const comparison = r.comparison;
		if (!comparison) continue;

		const errors = r.findings.filter(
			(f) => f.severity === "error" && f.confidence === "confirmed",
		);
		if (comparison.blockers.length && !errors.length) continue;
		lines.push(
			"",
			bold(r.cwd.replace(`${home}${sep}`, `~${sep}`)),
			...errors.map((e) => `  ✗ ${e.message}`),
		);
		if (comparison.blockers.length) continue;
		const local = comparison.items.filter((i) => i.scope === "project");
		lines.push(
			...(local.length
				? changeLines(local, c)
				: ["  No project differences identified"]),
		);
		const scoped = comparison.items.filter((i) => i.scope === "user");
		if (scoped.length)
			lines.push(
				"  Global settings affecting this project",
				...changeLines(scoped, c),
			);
		const unknown = comparison.surfaces
			.filter((s) => s.result === "unknown")
			.map((s) => s.name);
		if (unknown.length) lines.push(`  Unverified · ${unknown.join(", ")}`);
	}
	lines.push(
		"",
		"Only checked declarations are compared. Plugin coverage, access and runtime behavior may differ.",
	);
	return lines.join("\n");
}
