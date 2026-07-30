/**
 * Parses one serde_yaml-style top-level mapping without interpreting unrelated config.
 *
 * @param {string} content
 * @param {string} section
 */
export function parseYamlSection(content, section) {
	const lines = content.split(/\r?\n/);
	for (let index = 0; index < lines.length; index += 1) {
		const raw = lines[index];
		if (/^\s*#|^\s*$/.test(raw)) continue;
		if (/^\t+/.test(raw)) throw new SyntaxError("tabs cannot indent YAML");
		const indent = raw.match(/^ */)?.[0].length ?? 0;
		if (indent !== 0) continue;
		const pair = splitPair(stripComment(raw));
		if (!pair || parseScalar(pair.key) !== section) continue;
		if (pair.value) return { [section]: parseScalar(pair.value) };

		const tokens = [];
		for (index += 1; index < lines.length; index += 1) {
			const line = lines[index];
			if (/^\s*#|^\s*$/.test(line)) continue;
			if (/^\t+/.test(line)) throw new SyntaxError("tabs cannot indent YAML");
			const childIndent = line.match(/^ */)?.[0].length ?? 0;
			if (childIndent <= indent) break;
			tokens.push({
				indent: childIndent,
				text: stripComment(line.slice(childIndent)),
			});
		}
		if (tokens.length === 0) return { [section]: null };
		const parsed = parseBlock(tokens, 0, tokens[0].indent);
		if (parsed.index !== tokens.length)
			throw new SyntaxError(
				`unexpected indentation near "${tokens[parsed.index].text}"`,
			);
		return { [section]: parsed.value };
	}
	return {};
}

/** @param {{ indent: number, text: string }[]} tokens @param {number} start @param {number} indent @returns {{ value: unknown, index: number }} */
function parseBlock(tokens, start, indent) {
	return tokens[start]?.text === "-" || tokens[start]?.text.startsWith("- ")
		? parseList(tokens, start, indent)
		: parseMap(tokens, start, indent);
}

/** @param {{ indent: number, text: string }[]} tokens @param {number} start @param {number} indent @returns {{ value: Record<string, unknown>, index: number }} */
function parseMap(tokens, start, indent) {
	/** @type {Record<string, unknown>} */
	const value = {};
	let index = start;
	while (index < tokens.length && tokens[index].indent === indent) {
		if (tokens[index].text === "-" || tokens[index].text.startsWith("- "))
			break;
		const pair = splitPair(tokens[index].text);
		if (!pair)
			throw new SyntaxError(`expected a mapping near "${tokens[index].text}"`);
		const key = parseScalar(pair.key);
		if (typeof key !== "string" || !key)
			throw new SyntaxError("mapping keys must be non-empty strings");
		index += 1;
		if (/^[|>](?:[+-]?\d?|\d[+-]?)$/.test(pair.value)) {
			while (index < tokens.length && tokens[index].indent > indent) index += 1;
			value[key] = "";
		} else if (pair.value) {
			value[key] = parseScalar(pair.value);
		} else if (
			index < tokens.length &&
			(tokens[index].indent > indent ||
				(tokens[index].indent === indent &&
					(tokens[index].text === "-" || tokens[index].text.startsWith("- "))))
		) {
			const child = parseBlock(tokens, index, tokens[index].indent);
			value[key] = child.value;
			index = child.index;
		} else {
			value[key] = null;
		}
	}
	return { value, index };
}

/** @param {{ indent: number, text: string }[]} tokens @param {number} start @param {number} indent @returns {{ value: unknown[], index: number }} */
function parseList(tokens, start, indent) {
	/** @type {unknown[]} */
	const value = [];
	let index = start;
	while (
		index < tokens.length &&
		tokens[index].indent === indent &&
		(tokens[index].text === "-" || tokens[index].text.startsWith("- "))
	) {
		const text = tokens[index].text.slice(1).trim();
		index += 1;
		if (!text) {
			if (index >= tokens.length || tokens[index].indent <= indent)
				value.push(null);
			else {
				const child = parseBlock(tokens, index, tokens[index].indent);
				value.push(child.value);
				index = child.index;
			}
			continue;
		}
		const pair = splitPair(text);
		if (!pair) {
			value.push(parseScalar(text));
			continue;
		}
		const key = parseScalar(pair.key);
		if (typeof key !== "string" || !key)
			throw new SyntaxError("mapping keys must be non-empty strings");
		const item = { [key]: pair.value ? parseScalar(pair.value) : null };
		if (index < tokens.length && tokens[index].indent > indent) {
			const child = parseMap(tokens, index, tokens[index].indent);
			Object.assign(item, child.value);
			index = child.index;
		}
		value.push(item);
	}
	return { value, index };
}

/** @param {string} text */
function splitPair(text) {
	let quote = "";
	let depth = 0;
	for (let index = 0; index < text.length; index += 1) {
		const char = text[index];
		if (quote) {
			if (char === quote && (quote === "'" || text[index - 1] !== "\\"))
				quote = "";
			continue;
		}
		if (char === "'" || char === '"') quote = char;
		else if (char === "[" || char === "{") depth += 1;
		else if (char === "]" || char === "}") depth -= 1;
		else if (
			char === ":" &&
			depth === 0 &&
			(text[index + 1] === undefined || /\s/.test(text[index + 1]))
		)
			return {
				key: text.slice(0, index).trim(),
				value: text.slice(index + 1).trim(),
			};
	}
	return null;
}

/** @param {string} text */
function stripComment(text) {
	let quote = "";
	for (let index = 0; index < text.length; index += 1) {
		const char = text[index];
		if (quote) {
			if (char === quote && (quote === "'" || text[index - 1] !== "\\"))
				quote = "";
			continue;
		}
		if (char === "'" || char === '"') quote = char;
		else if (char === "#" && (index === 0 || /\s/.test(text[index - 1])))
			return text.slice(0, index).trimEnd();
	}
	return text.trimEnd();
}

/** @param {string} text @returns {unknown} */
function parseScalar(text) {
	const value = text.trim();
	if (value.startsWith('"')) return JSON.parse(value);
	if (value.startsWith("'") && value.endsWith("'"))
		return value.slice(1, -1).replaceAll("''", "'");
	if (/^(?:null|~)$/i.test(value)) return null;
	if (/^(?:true|false)$/i.test(value)) return value.toLowerCase() === "true";
	if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)) return Number(value);
	if (value === "[]") return [];
	if (value === "{}") return {};
	if (value.startsWith("[") && value.endsWith("]"))
		return splitFlow(value.slice(1, -1)).map(parseScalar);
	if (value.startsWith("{") && value.endsWith("}"))
		return Object.fromEntries(
			splitFlow(value.slice(1, -1)).map((entry) => {
				const pair = splitPair(entry);
				if (!pair)
					throw new SyntaxError(`invalid flow mapping near "${entry}"`);
				const key = parseScalar(pair.key);
				if (typeof key !== "string" || !key)
					throw new SyntaxError("mapping keys must be non-empty strings");
				return [key, parseScalar(pair.value)];
			}),
		);
	return value;
}

/** @param {string} text @returns {string[]} */
function splitFlow(text) {
	/** @type {string[]} */
	const parts = [];
	let start = 0;
	let quote = "";
	let depth = 0;
	for (let index = 0; index < text.length; index += 1) {
		const char = text[index];
		if (quote) {
			if (char === quote && (quote === "'" || text[index - 1] !== "\\"))
				quote = "";
			continue;
		}
		if (char === "'" || char === '"') quote = char;
		else if (char === "[" || char === "{") depth += 1;
		else if (char === "]" || char === "}") depth -= 1;
		else if (char === "," && depth === 0) {
			parts.push(text.slice(start, index).trim());
			start = index + 1;
		}
	}
	parts.push(text.slice(start).trim());
	return parts.filter(Boolean);
}
