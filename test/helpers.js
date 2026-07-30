import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after } from "node:test";

/**
 * @param {Record<string, string>} entries - relative path to file content
 * @returns {string} the created root directory
 */
export function makeTree(entries) {
	const root = mkdtempSync(join(tmpdir(), "drift-doctor-"));
	for (const [rel, content] of Object.entries(entries)) {
		const path = join(root, rel);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, content);
	}
	after(() => rmSync(root, { recursive: true, force: true }));
	return root;
}

/**
 * @param {string} root
 * @param {Record<string, string>} links - relative link path to raw target
 */
export function makeLinks(root, links) {
	for (const [rel, target] of Object.entries(links)) {
		symlinkSync(target, join(root, rel));
	}
}
