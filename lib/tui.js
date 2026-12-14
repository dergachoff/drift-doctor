import { on } from "node:events";
import { statSync } from "node:fs";
import { sep } from "node:path";
import { emitKeypressEvents } from "node:readline";
import { loadClis } from "./data/clis.js";
import { findOnPath } from "./paths.js";
import { compareProjects } from "./projects.js";
import { recentProjects } from "./recent.js";
import { painter, terminalBanner } from "./report.js";

/** @param {string} text @param {number} width */
function fit(text, width, keep = 0) {
	const chars = Array.from(text.replace(/[\p{Cc}\p{Cf}]/gu, " "));
	if (chars.length <= width) return chars.join("");
	return `${chars.slice(0, keep).join("")}…${chars.slice(keep + 1 - width).join("")}`;
}

/** @typedef {{title:string,rows:{label:string,compact?:string,details:string[]}[]}} Page */

/** @param {ReturnType<typeof compareProjects>} scan @param {string[]} agents */
function resultPages(scan, agents) {
	const [from, to] = agents;
	const kinds = {
		overBudget: "Limit",
		fromOnly: `${from} only`,
		changed: "Changed",
		disabledFrom: `${from} off`,
		disabledTo: `${to} off`,
		otherScope: "Scope",
		toOnly: `${to} only`,
	};
	const priority = Object.keys(kinds);
	/** @param {import("./compare.js").ScopedChange[]} items @returns {Page["rows"]} */
	const rows = (items) =>
		items
			.slice()
			.sort((a, b) => priority.indexOf(a.kind) - priority.indexOf(b.kind))
			.map((item) => {
				const details = [`${kinds[item.kind]}   /   ${item.name}`];
				for (const side of /** @type {const} */ (["from", "to"])) {
					const agent = side === "from" ? from : to;
					const scope = side === "from" ? item.fromScope : item.toScope;
					const paths = item[side];
					if (paths.length)
						details.push(
							`${agent} · ${scope === "user" ? "global" : "project"}   ${paths.join("  +  ")}`,
						);
					else if (item.kind !== "overBudget")
						details.push(`${agent} · no checked declaration`);
				}
				return {
					compact: `${item.surface.toUpperCase().padEnd(7)} ${item.name}`,
					label: `${kinds[item.kind].padEnd(17)}  ${item.surface.toUpperCase().padEnd(7)} ${item.name}`,
					details,
				};
			});
	const pages = scan.selected.map((report) => {
		const list = rows(report.comparison?.items ?? []);
		for (const f of report.findings) {
			if (f.severity === "error" && f.confidence === "confirmed")
				list.unshift({
					label: `! ${f.check} · ${f.kind}`,
					details: [f.message, f.suggestedFix],
				});
		}
		if (report.comparison?.blockers.length) {
			for (const b of report.comparison.blockers)
				list.push({
					label: `? ${b.agent} · ${b.reason}`,
					details: [b.instruction, "Esc  Choose another pair"],
				});
		} else {
			for (const surface of report.comparison?.surfaces ?? []) {
				if (surface.result === "unknown")
					list.push({
						label: `? Unverified         ${surface.name}`,
						details: [surface.reason],
					});
			}
		}
		return { title: report.cwd, rows: list };
	});
	if (scan.global.length)
		pages.unshift({ title: "Global", rows: rows(scan.global) });
	return pages;
}

/** @param {string[]} paths @param {string} home @param {[string,string]} ids @param {boolean} color */
export async function runTui(paths, home, ids, color) {
	const { stdin: input, stdout: out } = process;
	const paint = painter(color);
	const teal = paint("1;38;5;80"),
		coral = paint("1;38;5;209"),
		dim = paint("2"),
		bold = paint("1"),
		focus = paint("1;38;5;16;48;5;80");
	const clis = loadClis();
	const available = clis.filter((c) =>
		c.detect.commands.some((command) =>
			findOnPath(command, process.env.PATH ?? ""),
		),
	);
	const names = ids.map((id) => {
		const cli = clis.find((c) => c.id === id);
		if (!cli) throw new Error(`Unknown agent: ${id}`);
		return cli.name;
	});
	const selected = new Set(paths.length ? paths : [process.cwd()]);
	const folders = new Map(
		[...selected].map((path) => [
			path,
			path === process.cwd() ? "current folder" : "selected folder",
		]),
	);
	/** @param {string} path */
	const short = (path) => path.replaceAll(home + sep, `~${sep}`);
	/** @type {Page[]} */
	let pages = [];
	let cursor = 0,
		tab = 0,
		folderCursor = 0,
		exitCode = 0;
	/** @param {string} key */
	const keycap = (key) => (color ? focus(` ${key} `) : `[${key}]`);
	/** @param {string} line */
	const shortcuts = (line) =>
		line.replace(/\[([^\]]+)\]/g, (_, key) => keycap(key));
	const hint = "Load recent folders from history";
	let note = hint;
	function draw() {
		const width = Math.min(out.columns - 2, 100),
			height = out.rows;
		const page = pages[tab];
		/** @type {Page["rows"]} */
		const list = page
			? page.rows
			: [...folders].map(([path, detail]) => ({
					label: (selected.has(path) ? "[×] " : "[ ] ") + short(path),
					details: [detail],
				}));
		const lines = [];
		if (width < 36 || height < 12) lines.push("Enlarge terminal · Q quits");
		else {
			const route = names.join("  →  ");
			if (width >= 62 && height >= 19)
				lines.push("", ...terminalBanner(fit(route, width - 24), color), "");
			else lines.push(`${teal("✚ drift-doctor")}  ${fit(route, width - 17)}`);
			const count = page
				? `${list.length ? cursor + 1 : 0}/${list.length}  ·  ${tab + 1}/${pages.length}`
				: `${selected.size} selected`;
			const title = page ? short(page.title) : "Choose projects";
			lines.push(
				`${bold(fit(title, width - count.length - 3))}   ${coral(count)}`,
				dim("─".repeat(width)),
			);
			const detail = 3;
			const size = height - lines.length - detail - 3;
			const start = Math.min(
				Math.max(0, list.length - size),
				Math.max(0, cursor - Math.floor(size / 2)),
			);
			for (const [index, row] of list.slice(start, start + size).entries()) {
				const active = index + start === cursor;
				const label =
					(active ? "› " : "  ") +
					fit(
						width < 60 && row.compact ? row.compact : row.label,
						width - 3,
						page ? 10 : 4,
					);
				lines.push(active ? focus(label.padEnd(width)) : label);
			}
			if (!list.length)
				lines.push(dim("  No differences found in checked files"));
			while (lines.length < height - detail - 3) lines.push("");
			lines.push(dim("─".repeat(width)));
			const details = page
				? (list[cursor]?.details ?? [])
				: [list[cursor]?.details[0] ?? "", note];
			for (let i = 0; i < detail; i++) {
				if (!page && i === 2) {
					const options =
						width >= 58
							? "[F] Change source   [T] Change target   [X] Swap"
							: "[F] From  [T] To  [X] Swap";
					lines.push(shortcuts(options));
				} else if (!page && i === 1 && note === hint)
					lines.push(
						keycap("R") +
							" " +
							(width >= 40 ? hint : "Recent folders from history"),
					);
				else
					lines.push(
						(i === 0 ? bold : dim)(
							fit(
								short(details[i] ?? ""),
								width,
								page ? (i === 0 ? 20 : 10) : 0,
							),
						),
					);
			}
			const variants = page
				? [
						"[← →] Scope   [↑ ↓] Inspect   [Esc] Projects   [Q] Quit",
						"[←→] Tab [↑↓] Row [Esc] Back [Q]",
					]
				: [
						"[↑ ↓] Move   [Space] Toggle   [A] All   [Enter] Scan   [Q] Quit",
						"[↑↓] Move  [Space] Pick  [A] All  [↵] Scan  [Q] Quit",
						"[↑↓] Move [Space] Pick [↵] Scan [Q]",
					];
			const keys = variants.find((line) => line.length <= width) ?? "[Q] Quit";
			lines.push(shortcuts(keys));
		}
		out.write(`\x1b[H${lines.map((l) => `${l}\x1b[K`).join("\r\n")}\x1b[J`);
	}
	const raw = input.isRaw;
	emitKeypressEvents(input);
	const restore = () => {
		input.setRawMode(raw);
		out.write("\x1b[?7h\x1b[?25h\x1b[?1049l");
	};
	const quit = () => input.emit("keypress", "", { name: "q" });
	try {
		out.write("\x1b[?1049h\x1b[?25l\x1b[?7l");
		input.setRawMode(true);
		out.on("resize", draw);
		process.on("SIGTERM", quit);
		process.on("SIGINT", quit);
		draw();
		for await (const [, key] of on(input, "keypress")) {
			const k = key?.name;
			if (key?.ctrl && k === "c") break;
			if (key?.ctrl || (key?.meta && k !== "escape")) continue;
			if (k === "q" || (k === "escape" && !pages.length)) break;
			const size = pages[tab]?.rows.length ?? folders.size;
			if (k === "home") cursor = 0;
			else if (k === "end") cursor = Math.max(0, size - 1);
			else if (k === "up" || k === "k") cursor = Math.max(0, cursor - 1);
			else if (k === "down" || k === "j")
				cursor = Math.min(Math.max(0, size - 1), cursor + 1);
			else if (pages.length) {
				if (k === "escape") {
					pages = [];
					cursor = folderCursor;
					tab = 0;
				} else if (k === "left" || k === "right" || k === "tab") {
					tab = (tab + (k === "left" ? -1 : 1) + pages.length) % pages.length;
					cursor = 0;
				}
			} else if (k === "f" || k === "t") {
				const index = k === "f" ? 0 : 1;
				const options = available.filter((c) => c.id !== ids[1 - index]);
				const current = options.findIndex((c) => c.id === ids[index]);
				const next = options[current + 1] ?? options[0];
				if (next && next.id !== ids[index]) {
					ids[index] = next.id;
					names[index] = next.name;
					note = hint;
				} else note = "No other CLI found on PATH";
			} else if (k === "x") {
				ids.reverse();
				names.reverse();
			} else if (k === "space") {
				const path = [...folders.keys()][cursor];
				if (selected.has(path)) selected.delete(path);
				else selected.add(path);
			} else if (k === "a") {
				if (selected.size === folders.size) selected.clear();
				else for (const path of folders.keys()) selected.add(path);
			} else if (k === "r") {
				const recent = await recentProjects(home);
				for (const p of recent.projects)
					folders.set(
						p.path,
						`${p.lastUsed.slice(0, 10)} · ${p.agents.join(", ")}`,
					);
				note = recent.skipped.length
					? `History unavailable for ${recent.skipped.join(", ")}`
					: `Recent folders · ${folders.size} available`;
			} else if (k === "return" || k === "enter") {
				if (!selected.size) {
					note = "Select a folder with Space";
					draw();
					continue;
				}
				if (
					[...selected].some(
						(path) => !statSync(path, { throwIfNoEntry: false })?.isDirectory(),
					)
				) {
					note = "A folder is gone. Deselect it to continue.";
					draw();
					continue;
				}
				note = "Checking local configuration…";
				draw();
				const scan = compareProjects([...selected], home, ids);
				exitCode = scan.reports.some((r) =>
					r.findings.some(
						(f) => f.severity === "error" && f.confidence === "confirmed",
					),
				)
					? 1
					: 0;
				pages = resultPages(scan, names);
				folderCursor = cursor;
				cursor = 0;
				note = hint;
			}
			draw();
		}
		return exitCode;
	} finally {
		process.off("SIGTERM", quit);
		process.off("SIGINT", quit);
		out.off("resize", draw);
		restore();
		input.pause();
	}
}
