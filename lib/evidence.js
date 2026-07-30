/**
 * @typedef {object} Evidence
 * @property {string} path
 * @property {string} [pointer] - RFC 6901 JSON Pointer
 */

/**
 * @param {string} path
 * @param {(string | number)[]} segments
 * @returns {Evidence}
 */
export function jsonEvidence(path, ...segments) {
	if (segments.length === 0) return { path };
	const pointer = segments
		.map((segment) =>
			String(segment).replaceAll("~", "~0").replaceAll("/", "~1"),
		)
		.join("/");
	return { path, pointer: `/${pointer}` };
}
