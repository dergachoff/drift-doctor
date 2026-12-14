import { tomlStringArray } from "./agent-config.js";

/** Read named server tables only. Unsupported TOML must never become an empty inventory.
 * @param {string} text
 * @param {string} key
 */
export function parseTomlServers(text, key) {
	const servers = new Map();
	let server;
	let nested;
	const lines = text.split(/\r?\n/);
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i].trim();
		if (!line || line.startsWith("#")) continue;
		if (line.includes('"""') || line.includes("'''")) throw new SyntaxError();
		if (line.startsWith("[")) {
			server = undefined;
			const header = line.match(
				/^\[\s*([\w-]+)\s*\.\s*(?:([\w-]+)|"([^"\\]+)"|'([^']+)')\s*(?:\.\s*([\w-]+))?\s*\]\s*(?:#.*)?$/,
			);
			if (!header || header[1] !== key) {
				if (line.replace(/^[\s["']+/, "").startsWith(key))
					throw new SyntaxError();
				continue;
			}
			const name = header[2] ?? header[3] ?? header[4];
			nested = header[5];
			if (!nested && servers.has(name)) throw new SyntaxError();
			server = servers.get(name) ?? Object.create(null);
			servers.set(name, server);
			continue;
		}
		if (!server) {
			if (line.startsWith(key)) throw new SyntaxError();
			continue;
		}
		const pair = line.match(/^([\w-]+)\s*=\s*(.+)$/);
		if (!pair) throw new SyntaxError();
		const [, field, value] = pair;
		if (nested) {
			if (nested === "env") {
				server.env ??= Object.create(null);
				server.env[field] = true;
			}
			continue;
		}
		if (Object.hasOwn(server, field)) throw new SyntaxError();
		if (value.startsWith("[")) {
			let array = line;
			while (!/\]\s*(?:#.*)?$/.test(array) && i + 1 < lines.length)
				array += `\n${lines[++i]}`;
			if (field === "args" || field === "env_vars")
				server[field] = tomlStringArray(array, field);
		} else if (field === "enabled") {
			if (!/^(true|false)\s*(?:#.*)?$/.test(value)) throw new SyntaxError();
			server.enabled = value.startsWith("true");
		} else if (["command", "url", "cwd"].includes(field)) {
			const m = value.match(/^("(?:[^"\\]|\\.)*"|'[^']*')\s*(?:#.*)?$/);
			if (!m) throw new SyntaxError();
			server[field] = m[1][0] === '"' ? JSON.parse(m[1]) : m[1].slice(1, -1);
		} else if (["args", "env", "env_vars"].includes(field))
			throw new SyntaxError();
	}
	return { [key]: Object.fromEntries(servers) };
}
