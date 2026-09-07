import assert from "node:assert/strict";
import test from "node:test";
import { releaseLookup } from "../scripts/check-releases.js";

test("releaseLookup derives registry endpoints from pinned sources", () => {
	assert.deepEqual(
		releaseLookup({ sources: ["https://www.npmjs.com/package/@x/y/v/1.2.3"] }),
		{ kind: "npm", url: "https://registry.npmjs.org/@x/y/latest" },
	);
	assert.deepEqual(
		releaseLookup({ sources: ["https://pypi.org/project/aider-chat/0.86.2/"] }),
		{ kind: "pypi", url: "https://pypi.org/pypi/aider-chat/json" },
	);
	assert.deepEqual(
		releaseLookup({
			sources: ["https://github.com/o/r/releases/tag/%40o%2Fr%400.31.0"],
			detect: { verifiedVersion: "0.31.0" },
		}),
		{
			kind: "github",
			url: "https://api.github.com/repos/o/r/releases?per_page=100",
			prefix: "@o/r@",
		},
	);
	assert.equal(
		releaseLookup({
			sources: [
				"https://github.com/o/r/releases/tag/v9.9.9",
				"https://example.com/docs",
			],
			detect: { verifiedVersion: "1.0.0" },
		}),
		undefined,
	);
});
