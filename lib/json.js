/**
 * @param {string} content
 * @param {"jsonc"} [format]
 */
export function parseJson(content, format) {
	return JSON.parse(
		format === "jsonc"
			? stripTrailingCommas(stripJsonComments(content))
			: content,
	);
}

/**
 * @param {unknown} value
 * @param {string[]} path
 * @returns {unknown}
 */
export function valueAt(value, path) {
	let current = value;
	for (const key of path) {
		if (!current || typeof current !== "object" || Array.isArray(current))
			return undefined;
		current = /** @type {Record<string, unknown>} */ (current)[key];
	}
	return current;
}

/** @param {string} content */
function stripJsonComments(content) {
	let output = "";
	let inString = false;
	let escaped = false;
	for (let index = 0; index < content.length; index += 1) {
		const char = content[index];
		if (inString) {
			output += char;
			if (escaped) escaped = false;
			else if (char === "\\") escaped = true;
			else if (char === '"') inString = false;
			continue;
		}
		if (char === '"') {
			inString = true;
			output += char;
			continue;
		}
		if (char === "/" && content[index + 1] === "/") {
			while (index < content.length && content[index] !== "\n") index += 1;
			output += "\n";
			continue;
		}
		if (char === "/" && content[index + 1] === "*") {
			output += " ";
			index += 2;
			while (
				index < content.length &&
				!(content[index] === "*" && content[index + 1] === "/")
			) {
				if (content[index] === "\n") output += "\n";
				index += 1;
			}
			if (index >= content.length)
				throw new SyntaxError("Unclosed block comment");
			index += 1;
			continue;
		}
		output += char;
	}
	return output;
}

/** @param {string} content */
function stripTrailingCommas(content) {
	let output = "";
	let inString = false;
	let escaped = false;
	for (let index = 0; index < content.length; index += 1) {
		const char = content[index];
		if (inString) {
			output += char;
			if (escaped) escaped = false;
			else if (char === "\\") escaped = true;
			else if (char === '"') inString = false;
			continue;
		}
		if (char === '"') inString = true;
		if (char === ",") {
			let next = index + 1;
			while (/\s/.test(content[next] ?? "")) next += 1;
			if (content[next] === "}" || content[next] === "]") continue;
		}
		output += char;
	}
	return output;
}
