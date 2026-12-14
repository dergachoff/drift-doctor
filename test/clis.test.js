import assert from "node:assert/strict";
import test from "node:test";
import { loadClis, resolveCliVersion } from "../lib/data/clis.js";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const URL_RE = /^https?:\/\//;
const WALK_UP_LIMITS = new Set([
	"git-root",
	"git-parent",
	"workspace-home",
	"fs-root",
	"unknown",
]);
const WALK_UP_MODES = new Set([
	"nearest",
	"concatenate",
	"filename-major",
	"root",
	"cwd",
]);
const PLATFORMS = new Set([
	"aix",
	"android",
	"darwin",
	"freebsd",
	"linux",
	"openbsd",
	"sunos",
	"win32",
]);

/** @param {{ platforms?: string[] }} location @param {string} label */
function assertPlatforms(location, label) {
	assert.ok(
		location.platforms === undefined ||
			(location.platforms.length > 0 &&
				location.platforms.every((platform) => PLATFORMS.has(platform))),
		`${label}: bad platforms`,
	);
}

test("cli data table is well-formed", () => {
	const clis = loadClis();
	assert.ok(clis.length > 0, "table must not be empty");

	const ids = new Set();
	for (const cli of clis) {
		assert.match(cli.id, /^[a-z0-9-]+$/, `${cli.id}: id format`);
		assert.ok(!ids.has(cli.id), `${cli.id}: duplicate id`);
		ids.add(cli.id);

		assert.ok(cli.name, `${cli.id}: name required`);
		assert.match(
			cli.verified,
			DATE_RE,
			`${cli.id}: verified must be YYYY-MM-DD`,
		);
		assert.ok(
			!Number.isNaN(Date.parse(cli.verified)),
			`${cli.id}: verified must be a real date`,
		);
		assert.ok(
			cli.sources.length > 0,
			`${cli.id}: at least one source required`,
		);
		for (const source of cli.sources) {
			assert.match(
				source,
				URL_RE,
				`${cli.id}: source must be a URL: ${source}`,
			);
		}
		assert.ok(
			cli.mcpCollision === undefined || cli.mcpCollision === "last-wins",
			`${cli.id}: bad MCP collision policy`,
		);

		assert.ok(
			cli.detect.commands.length > 0 || (cli.detect.metadata?.length ?? 0) > 0,
			`${cli.id}: command or metadata probe required`,
		);
		if (cli.configHome !== undefined) {
			assert.ok(cli.configHome.env, `${cli.id}: config home env required`);
			assert.ok(
				cli.configHome.default,
				`${cli.id}: config home default required`,
			);
			assert.ok(
				cli.configHome.envSuffix === undefined || cli.configHome.envSuffix,
				`${cli.id}: bad config home suffix`,
			);
			for (const [platform, config] of Object.entries(
				cli.configHome.byPlatform ?? {},
			)) {
				assert.ok(PLATFORMS.has(platform), `${cli.id}: bad config platform`);
				assert.ok(config.env, `${cli.id}: platform config home env required`);
				assert.ok(
					config.default,
					`${cli.id}: platform config home default required`,
				);
				assert.ok(
					config.envSuffix === undefined || config.envSuffix,
					`${cli.id}: bad platform config home suffix`,
				);
			}
		}
		for (const statePath of cli.detect.statePaths ?? []) {
			assert.ok(statePath, `${cli.id}: empty state path`);
		}
		for (const probe of cli.detect.metadata ?? []) {
			assertPlatforms(probe, `${cli.id} metadata`);
			assert.ok(
				probe.commands.length > 0,
				`${cli.id}: metadata command required`,
			);
			assert.ok(
				probe.commands.every((command) => /^[a-z0-9.-]+$/.test(command)),
				`${cli.id}: bad metadata command`,
			);
			assert.ok(
				probe.versionArgs.length > 0,
				`${cli.id}: metadata version args required`,
			);
			for (const statePath of probe.statePaths ?? []) {
				assert.ok(statePath, `${cli.id}: empty metadata state path`);
			}
		}
		assert.ok(
			cli.ruleSurface === undefined ||
				cli.ruleSurface === "rules" ||
				cli.ruleSurface === "rules-user-config" ||
				cli.ruleSurface === "rules-core" ||
				cli.ruleSurface === "rules-root-files",
			`${cli.id}: bad rule surface`,
		);
		assert.ok(
			cli.mcpSurface === undefined ||
				cli.mcpSurface === "mcp" ||
				cli.mcpSurface === "mcp-native" ||
				cli.mcpSurface === "mcp-root-files",
			`${cli.id}: bad MCP surface`,
		);
		for (const command of cli.detect.commands) {
			assert.match(command, /^[a-z0-9-]+$/, `${cli.id}: bad command`);
		}
		assert.ok(
			cli.detect.versionArgs.length > 0,
			`${cli.id}: version args required`,
		);
		assert.ok(
			cli.detect.versionTimeoutMs === undefined ||
				(Number.isInteger(cli.detect.versionTimeoutMs) &&
					cli.detect.versionTimeoutMs > 0),
			`${cli.id}: bad version timeout`,
		);
		assert.ok(
			cli.detect.verifiedVersion,
			`${cli.id}: verified version required`,
		);
		const versions = new Set([cli.detect.verifiedVersion]);
		for (const variant of cli.variants ?? []) {
			assert.ok(variant.version, `${cli.id}: variant version required`);
			assert.ok(!versions.has(variant.version), `${cli.id}: duplicate version`);
			versions.add(variant.version);
			assert.ok(
				resolveCliVersion(cli, variant.version),
				`${cli.id}: variant must resolve`,
			);
			assert.match(variant.verified, DATE_RE);
			assert.ok(variant.sources.length > 0, `${cli.id}: variant sources`);
			for (const source of variant.sources) assert.match(source, URL_RE);
		}
		assert.ok(Array.isArray(cli.rules), `${cli.id}: rules must be an array`);
		assert.ok(
			cli.ruleBootstrap === undefined || cli.ruleBootstrap === "read-list",
			`${cli.id}: bad rule bootstrap`,
		);
		for (const loc of cli.mcp ?? []) {
			const label = `${cli.id} mcp ${loc.scope}`;
			assert.ok(
				loc.scope === "project" || loc.scope === "user",
				`${label}: bad scope`,
			);
			assert.ok(loc.path, `${label}: path required`);
			assert.ok(
				loc.format === undefined ||
					loc.format === "jsonc" ||
					loc.format === "yaml" ||
					loc.format === "toml",
				`${label}: bad format`,
			);
			assertPlatforms(loc, label);
			assert.ok(
				loc.walkUp === undefined ||
					typeof loc.walkUp === "boolean" ||
					loc.walkUp === "bounded" ||
					loc.walkUp === "nearest-directory",
				`${label}: bad walkUp`,
			);
			assert.ok(
				loc.root === undefined || loc.root === "git-root",
				`${label}: bad root`,
			);
			assert.ok(
				Boolean(loc.serversKey) !== Boolean(loc.serversPath),
				`${label}: use exactly one serversKey or serversPath`,
			);
			assert.ok(
				loc.serversPath === undefined ||
					(loc.serversPath.length > 0 && loc.serversPath.every(Boolean)),
				`${label}: bad serversPath`,
			);
			assert.ok(
				loc.format !== "yaml" || loc.serversKey,
				`${label}: YAML requires serversKey`,
			);
			assert.ok(
				loc.bareServers === undefined || typeof loc.bareServers === "boolean",
				`${label}: bad bareServers`,
			);
			assert.ok(
				loc.fallback === undefined || typeof loc.fallback === "boolean",
				`${label}: bad fallback`,
			);
			assert.ok(
				loc.remoteKeys === undefined ||
					(Array.isArray(loc.remoteKeys) && loc.remoteKeys.length > 0),
				`${label}: bad remoteKeys`,
			);
			assert.ok(
				loc.types === undefined ||
					(Array.isArray(loc.types) && loc.types.length > 0),
				`${label}: bad types`,
			);
			assert.ok(
				loc.typeKey === undefined || Boolean(loc.typeKey),
				`${label}: bad typeKey`,
			);
			assert.ok(
				loc.typeKeys === undefined ||
					(Array.isArray(loc.typeKeys) &&
						loc.typeKeys.length > 0 &&
						loc.typeKeys.every(Boolean)),
				`${label}: bad typeKeys`,
			);
			assert.ok(
				loc.typeKey === undefined || loc.typeKeys === undefined,
				`${label}: use typeKey or typeKeys, not both`,
			);
			assert.ok(
				loc.pathTemplate === undefined ||
					(loc.pathTemplate === "cwd-slug" && loc.path.includes("{cwd-slug}")),
				`${label}: bad pathTemplate`,
			);
			assert.ok(
				loc.ignoredTypes === undefined ||
					(Array.isArray(loc.ignoredTypes) && loc.ignoredTypes.length > 0),
				`${label}: bad ignoredTypes`,
			);
			assert.ok(
				loc.typeOptional === undefined || typeof loc.typeOptional === "boolean",
				`${label}: bad typeOptional`,
			);
			assert.ok(
				loc.serversList === undefined || typeof loc.serversList === "boolean",
				`${label}: bad serversList`,
			);
			assert.ok(
				loc.referenceKey === undefined || Boolean(loc.referenceKey),
				`${label}: bad referenceKey`,
			);
			assert.ok(
				loc.commandKey === undefined || Boolean(loc.commandKey),
				`${label}: bad commandKey`,
			);
			assert.ok(
				loc.envKey === undefined || Boolean(loc.envKey),
				`${label}: bad envKey`,
			);
			assert.ok(
				loc.disabledKey === undefined || Boolean(loc.disabledKey),
				`${label}: bad disabledKey`,
			);
			assert.ok(
				loc.enabledKey === undefined || Boolean(loc.enabledKey),
				`${label}: bad enabledKey`,
			);
			assert.ok(
				loc.definitionKey === undefined || Boolean(loc.definitionKey),
				`${label}: bad definitionKey`,
			);
			assert.ok(
				loc.definitionTypes === undefined ||
					(loc.definitionKey && loc.definitionTypes.length > 0),
				`${label}: definitionTypes need a definitionKey`,
			);
			assert.ok(
				loc.commandStyle === "string-args" || loc.commandStyle === "array",
				`${label}: bad commandStyle`,
			);
			assert.ok(
				loc.commandBase === undefined || loc.commandBase === "config-dir",
				`${label}: bad commandBase`,
			);
		}
		for (const config of cli.unsupportedConfigs ?? []) {
			const label = `${cli.id} unsupported ${config.surface}`;
			assert.ok(config.surface, `${label}: surface required`);
			assert.ok(config.locations.length > 0, `${label}: locations required`);
			assert.ok(config.reason, `${label}: reason required`);
			assert.ok(config.suggestedFix, `${label}: suggestedFix required`);
			for (const loc of config.locations) {
				assert.ok(
					loc.scope === "project" || loc.scope === "user",
					`${label}: bad scope`,
				);
				assert.ok(loc.path, `${label}: path required`);
				assert.ok(
					loc.root === undefined ||
						loc.root === "cwd" ||
						loc.root === "git-root",
					`${label}: bad root`,
				);
			}
		}
		for (const config of cli.migrationConfigs ?? []) {
			const label = `${cli.id} migration ${config.surface}`;
			assert.ok(config.surface, `${label}: surface required`);
			assert.ok(
				config.legacyLocations.length > 0,
				`${label}: legacy locations required`,
			);
			assert.ok(
				config.currentLocations.length > 0,
				`${label}: current locations required`,
			);
			assert.ok(config.reason, `${label}: reason required`);
			assert.ok(config.suggestedFix, `${label}: suggestedFix required`);
			for (const loc of [
				...config.legacyLocations,
				...config.currentLocations,
			]) {
				assert.ok(
					loc.scope === "project" || loc.scope === "user",
					`${label}: bad scope`,
				);
				assert.ok(loc.path, `${label}: path required`);
				assertPlatforms(loc, label);
			}
		}
		if (cli.agentRegistry) {
			assert.equal(cli.agentRegistry.surface, "agents-acp-registry");
			assert.ok(cli.agentRegistry.locations.length > 0);
			for (const location of cli.agentRegistry.locations) {
				assert.equal(location.scope, "user");
				assert.ok(location.path);
				assertPlatforms(location, `${cli.id} agent registry`);
			}
		}
		for (const config of cli.unknownConfigs ?? []) {
			const label = `${cli.id} unknown ${config.surface}`;
			assert.ok(config.surface, `${label}: surface required`);
			assert.ok(config.locations.length > 0, `${label}: locations required`);
			assert.ok(config.reason, `${label}: reason required`);
			assert.ok(
				config.condition === undefined ||
					config.condition === "non-ascii-cwd" ||
					config.condition === "outside-git",
				`${label}: bad condition`,
			);
			for (const loc of config.locations) {
				assert.ok(
					loc.scope === "project" || loc.scope === "user",
					`${label}: bad scope`,
				);
				assert.ok(loc.path, `${label}: path required`);
				assertPlatforms(loc, label);
			}
		}
		if (cli.hooks !== undefined) {
			const label = `${cli.id} hooks`;
			assert.ok(
				cli.hooks.shape === "event-matchers" ||
					cli.hooks.shape === "commands" ||
					cli.hooks.shape === "named-event-matchers",
				`${label}: bad shape`,
			);
			assert.ok(
				cli.hooks.surface === undefined ||
					cli.hooks.surface === "hooks" ||
					cli.hooks.surface === "hooks-json",
				`${label}: bad surface`,
			);
			assert.ok(cli.hooks.events.length > 0, `${label}: events required`);
			assert.ok(
				cli.hooks.eventNormalization === undefined ||
					cli.hooks.eventNormalization === "case-insensitive-snake",
				`${label}: bad event normalization`,
			);
			assert.ok(
				(cli.hooks.directEvents ?? []).every((event) =>
					cli.hooks?.events.includes(event),
				),
				`${label}: direct event must be known`,
			);
			for (const keys of Object.values(cli.hooks.commandKeys ?? {})) {
				assert.ok(
					Array.isArray(keys) && keys.length > 0,
					`${label}: command keys`,
				);
			}
			for (const [key, removed] of Object.entries(
				cli.hooks.removedEvents ?? {},
			)) {
				assert.ok(key, `${label}: empty removedEvents key`);
				assert.match(removed.issue, URL_RE, `${label}: bad issue URL`);
				assert.ok(removed.note, `${label}: removedEvents note required`);
			}
			assert.ok(cli.hooks.locations.length > 0, `${label}: locations required`);
			for (const loc of cli.hooks.locations) {
				assert.ok(
					loc.scope === "project" || loc.scope === "user",
					`${label}: bad scope`,
				);
				assert.ok(loc.path, `${label}: path required`);
				assertPlatforms(loc, label);
				assert.ok(
					loc.format === undefined || loc.format === "jsonc",
					`${label}: bad format`,
				);
				const hookSources = [loc.hooksKey, loc.hooksPath, loc.bareHooks].filter(
					Boolean,
				).length;
				assert.ok(
					loc.extensions
						? hookSources === 0 && loc.directory
						: hookSources === 1,
					`${label}: script directories need extensions; JSON locations need exactly one hooksKey, hooksPath, or bareHooks`,
				);
				assert.ok(
					loc.hooksPath === undefined ||
						(loc.hooksPath.length > 0 && loc.hooksPath.every(Boolean)),
					`${label}: bad hooksPath`,
				);
				assert.ok(
					loc.enabledPath === undefined ||
						(loc.enabledPath.length > 0 && loc.enabledPath.every(Boolean)),
					`${label}: bad enabledPath`,
				);
				assert.ok(
					loc.root === undefined ||
						loc.root === "cwd" ||
						loc.root === "git-root",
					`${label}: bad root`,
				);
				assert.ok(
					loc.walkUp === undefined ||
						typeof loc.walkUp === "boolean" ||
						loc.walkUp === "bounded" ||
						loc.walkUp === "nearest-directory",
					`${label}: bad walkUp`,
				);
				assert.ok(
					loc.directory === undefined || typeof loc.directory === "boolean",
					`${label}: bad directory`,
				);
				assert.ok(
					loc.shape === undefined ||
						loc.shape === "event-matchers" ||
						loc.shape === "commands" ||
						loc.shape === "named-event-matchers",
					`${label}: bad location shape`,
				);
				assert.ok(
					loc.commandBase === undefined ||
						loc.commandBase === "config-dir" ||
						loc.commandBase === "plugin-root",
					`${label}: bad commandBase`,
				);
				assert.ok(
					loc.childrenPath === undefined || Boolean(loc.childrenPath),
					`${label}: bad childrenPath`,
				);
				assert.ok(
					loc.ignoreUnknownEvents === undefined ||
						typeof loc.ignoreUnknownEvents === "boolean",
					`${label}: bad ignoreUnknownEvents`,
				);
			}
			assert.ok(
				cli.hooks.defaultCommandType === undefined ||
					typeof cli.hooks.defaultCommandType === "boolean",
				`${label}: bad default command type`,
			);
			assert.ok(
				cli.hooks.commandTypes === undefined ||
					(cli.hooks.commandTypes.length > 0 &&
						cli.hooks.commandTypes.every(Boolean)),
				`${label}: bad command types`,
			);
		}
		if (cli.skills !== undefined) {
			assert.ok(cli.skills.locations.length > 0, `${cli.id}: skills locations`);
			assert.ok(
				cli.skills.surface === undefined ||
					cli.skills.surface === "skills" ||
					cli.skills.surface === "skills-local" ||
					cli.skills.surface === "skills-native",
				`${cli.id}: bad skill surface`,
			);
			assert.ok(
				cli.skills.collision === undefined ||
					cli.skills.collision === "first-wins" ||
					cli.skills.collision === "last-wins",
				`${cli.id}: bad skill collision behavior`,
			);
			assert.ok(
				cli.skills.ignoreDirectories === undefined ||
					cli.skills.ignoreDirectories.every(Boolean),
				`${cli.id}: bad ignored skill directory`,
			);
			assert.ok(
				cli.skills.manifestFilenames === undefined ||
					(cli.skills.manifestFilenames.length > 0 &&
						cli.skills.manifestFilenames.every(Boolean)),
				`${cli.id}: bad skill manifest filenames`,
			);
			assert.ok(
				cli.skills.maxDepth === undefined ||
					(Number.isInteger(cli.skills.maxDepth) && cli.skills.maxDepth >= 0),
				`${cli.id}: bad skill max depth`,
			);
			if (cli.skills.namePattern !== undefined) {
				const { namePattern } = cli.skills;
				assert.doesNotThrow(() => new RegExp(namePattern));
			}
			assert.ok(
				cli.skills.nameMatchesDirectory === undefined ||
					typeof cli.skills.nameMatchesDirectory === "boolean",
				`${cli.id}: bad nameMatchesDirectory`,
			);
			for (const loc of cli.skills.disabledLocations ?? []) {
				assert.ok(
					loc.scope === "project" || loc.scope === "user",
					`${cli.id}: bad disabled skill scope`,
				);
				assert.ok(loc.path, `${cli.id}: disabled skill path required`);
				assert.ok(loc.key, `${cli.id}: disabled skill key required`);
				assert.ok(
					loc.root === undefined || loc.root === "git-root",
					`${cli.id}: bad disabled skill root`,
				);
			}
			assert.ok(
				cli.skills.nameFallback === undefined ||
					cli.skills.nameFallback === "directory",
				`${cli.id}: bad skill name fallback`,
			);
			assert.ok(
				cli.skills.nameSource === undefined ||
					cli.skills.nameSource === "directory",
				`${cli.id}: bad skill name source`,
			);
			assert.ok(
				cli.skills.types === undefined ||
					(Array.isArray(cli.skills.types) && cli.skills.types.length > 0),
				`${cli.id}: bad skill types`,
			);
			assert.ok(
				cli.skills.rootMarkdownMetadataFallback === undefined ||
					typeof cli.skills.rootMarkdownMetadataFallback === "boolean",
				`${cli.id}: bad rootMarkdownMetadataFallback`,
			);
			assert.ok(
				cli.skills.directoryShadowsRootMarkdown === undefined ||
					typeof cli.skills.directoryShadowsRootMarkdown === "boolean",
				`${cli.id}: bad directoryShadowsRootMarkdown`,
			);
			assert.ok(
				cli.skills.caseInsensitiveNames === undefined ||
					typeof cli.skills.caseInsensitiveNames === "boolean",
				`${cli.id}: bad caseInsensitiveNames`,
			);
			for (const loc of cli.skills.locations) {
				assert.ok(
					loc.scope === "project" || loc.scope === "user",
					`${cli.id}: bad skill scope`,
				);
				assert.ok(loc.path, `${cli.id}: skill path required`);
				assertPlatforms(loc, `${cli.id}: skill location`);
				assert.ok(
					loc.root === undefined || loc.root === "git-root",
					`${cli.id}: bad skill root`,
				);
				if (loc.walkUp !== undefined) {
					assert.equal(typeof loc.walkUp, "boolean", `${cli.id}: bad walkUp`);
				}
				if (loc.recursive !== undefined) {
					assert.equal(
						typeof loc.recursive,
						"boolean",
						`${cli.id}: bad recursive`,
					);
				}
				if (loc.rootMarkdown !== undefined) {
					assert.equal(
						typeof loc.rootMarkdown,
						"boolean",
						`${cli.id}: bad rootMarkdown`,
					);
				}
			}
		}
		if (cli.memory !== undefined) {
			const label = `${cli.id} memory`;
			assert.equal(cli.memory.surface, "memory-git", `${label}: bad surface`);
			assert.ok(
				cli.memory.activeEnv.length > 0,
				`${label}: active env required`,
			);
			assert.ok(
				cli.memory.activeEnv.every((name) => /^[A-Z][A-Z0-9_]+$/.test(name)),
				`${label}: bad active env`,
			);
			assert.ok(cli.memory.childPath, `${label}: child path required`);
			assert.ok(cli.memory.roots.length > 0, `${label}: roots required`);
			for (const root of cli.memory.roots) {
				assert.ok(
					root.scope === "project" || root.scope === "user",
					`${label}: bad scope`,
				);
				assert.ok(root.path, `${label}: root path required`);
				assert.ok(
					root.backend === "hosted" || root.backend === "local",
					`${label}: bad backend`,
				);
				assert.ok(
					root.envSuffix === undefined || root.env,
					`${label}: suffix needs env`,
				);
				assertPlatforms(root, label);
			}
		}
		for (const rule of cli.rules) {
			const label = `${cli.id} ${rule.scope}`;
			assert.ok(
				rule.scope === "project" || rule.scope === "user",
				`${label}: bad scope`,
			);
			assert.ok(rule.filenames.length > 0, `${label}: filenames required`);
			assertPlatforms(rule, label);
			assert.ok(
				rule.preferred === undefined || typeof rule.preferred === "boolean",
				`${label}: bad preferred rule location`,
			);
			for (const filename of rule.filenames) {
				assert.ok(filename, `${label}: empty filename`);
			}
			if (rule.coLoad !== undefined) {
				assert.equal(
					typeof rule.coLoad,
					"boolean",
					`${label}: coLoad must be boolean`,
				);
			}
			if (rule.directory && rule.extensions !== undefined) {
				assert.ok(
					Array.isArray(rule.extensions) && rule.extensions.length > 0,
					`${label}: bad directory extensions`,
				);
			}
			if (rule.recursive !== undefined) {
				assert.equal(
					rule.directory,
					true,
					`${label}: recursive needs directory`,
				);
			}
			if (rule.acceptFile !== undefined) {
				assert.equal(
					rule.directory,
					true,
					`${label}: acceptFile needs directory`,
				);
			}
			if (rule.skipEmpty !== undefined) {
				assert.equal(
					typeof rule.skipEmpty,
					"boolean",
					`${label}: skipEmpty must be boolean`,
				);
			}
			if (rule.fallbackConfigKey !== undefined) {
				assert.ok(
					rule.fallbackConfigKey,
					`${label}: empty fallback config key`,
				);
			}
			assert.ok(
				rule.section === undefined || Boolean(rule.section),
				`${label}: bad rule section`,
			);
			assert.ok(
				rule.activation === undefined ||
					rule.activation === "always-apply" ||
					rule.activation === "cursor-always-apply" ||
					rule.activation === "windsurf-always-on",
				`${label}: bad rule activation`,
			);
			if (rule.onlyWhen !== undefined) {
				assert.ok(
					Array.isArray(rule.onlyWhen.absent),
					`${label}: onlyWhen.absent must be an array`,
				);
				for (const path of rule.onlyWhen.absent) {
					assert.ok(path, `${label}: empty onlyWhen.absent path`);
				}
			}
			if (rule.scope === "user") {
				assert.ok(rule.baseDir, `${label}: user scope needs baseDir`);
				assert.equal(
					rule.walkUp,
					undefined,
					`${label}: user scope cannot walkUp`,
				);
			} else {
				assert.ok(rule.walkUp, `${label}: project scope needs walkUp`);
				assert.ok(
					WALK_UP_LIMITS.has(rule.walkUp.limit),
					`${label}: bad walkUp limit`,
				);
				assert.ok(
					WALK_UP_MODES.has(rule.walkUp.mode),
					`${label}: bad walkUp mode`,
				);
			}
		}
		for (const scope of ["project", "user"]) {
			assert.ok(
				cli.rules.filter((rule) => rule.scope === scope && rule.preferred)
					.length <= 1,
				`${cli.id}: multiple preferred ${scope} rule locations`,
			);
		}
	}
});

test("derived adapters inherit a shared surface contract without data copies", () => {
	const clis = loadClis();
	const cli = clis.find((entry) => entry.id === "devin-cli");
	const desktop = clis.find((entry) => entry.id === "devin-desktop");

	assert.ok(cli && desktop);
	assert.deepEqual(desktop.rules, cli.rules);
	assert.deepEqual(desktop.mcp, cli.mcp);
	assert.deepEqual(desktop.hooks, cli.hooks);
	assert.deepEqual(desktop.skills, cli.skills);
	assert.deepEqual(desktop.unsupportedConfigs, []);
	assert.ok(cli.sources.every((source) => desktop.sources.includes(source)));
	assert.ok(desktop.sources.includes("https://docs.devin.ai/desktop/acp"));
	assert.ok(!("extends" in desktop));
});
