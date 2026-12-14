import { readFileSync } from "node:fs";

/**
 * @typedef {object} CliEntry
 * @property {string} id - stable lowercase identifier
 * @property {string} name - display name
 * @property {string} verified - YYYY-MM-DD the entry was last checked against `sources`
 * @property {string[]} sources - URLs backing every claim in the entry
 * @property {{env:string,home:string,file:string,directory:string,time:string}} [recent] - optional local JSONL session index
 * @property {CliDetection} detect - executable and version probe
 * @property {RuleLocation[]} rules - every place the CLI looks for instruction files
 * @property {McpConfigLocation[]} [mcp] - every place the CLI defines MCP servers
 * @property {{group:string,settings:Record<string,string[]>,discriminators:string[]}} [mcpTable] - optional grouped servers alongside flat declarations
 * @property {"last-wins"} [mcpCollision]
 * @property {HooksConfig} [hooks] - shell-command hook system; absent when the CLI has none
 * @property {SkillsConfig} [skills] - local skill discovery roots
 * @property {MemoryConfig} [memory] - Git-backed agent memory roots
 * @property {AgentRegistryConfig} [agentRegistry] - local ACP agents launched by a host
 * @property {ConfigHome} [configHome]
 * @property {MigrationConfig[]} [migrationConfigs] - legacy paths that should have a current replacement
 * @property {"rules" | "rules-user-config" | "rules-core" | "rules-root-files"} [ruleSurface]
 * @property {"read-list"} [ruleBootstrap] - target setup writes peer rule paths into a config read list
 * @property {"mcp" | "mcp-native" | "mcp-root-files"} [mcpSurface]
 * @property {UnsupportedConfig[]} [unsupportedConfigs]
 * @property {UnknownConfig[]} [unknownConfigs]
 * @property {CliVariant[]} [variants] - older exact-version overrides
 */

/**
 * @typedef {object} CliVariant
 * @property {string} version
 * @property {string} verified
 * @property {string[]} sources
 * @property {RuleLocation[]} [rules]
 * @property {McpConfigLocation[] | null} [mcp]
 * @property {CliEntry["mcpTable"] | null} [mcpTable]
 * @property {"last-wins" | null} [mcpCollision]
 * @property {HooksConfig | null} [hooks]
 * @property {SkillsConfig | null} [skills]
 * @property {MemoryConfig | null} [memory]
 * @property {AgentRegistryConfig | null} [agentRegistry]
 * @property {ConfigHome | null} [configHome]
 * @property {MigrationConfig[] | null} [migrationConfigs]
 * @property {"rules" | "rules-user-config" | "rules-core" | "rules-root-files"} [ruleSurface]
 * @property {"mcp" | "mcp-native" | "mcp-root-files"} [mcpSurface]
 * @property {UnsupportedConfig[] | null} [unsupportedConfigs]
 * @property {UnknownConfig[] | null} [unknownConfigs]
 */

/** @typedef {CliEntry & { extends?: string }} RawCliEntry */

/**
 * @typedef {object} AgentRegistryConfig
 * @property {"agents-acp-registry"} surface
 * @property {UnsupportedConfigLocation[]} locations
 */

/**
 * @typedef {object} MemoryConfig
 * @property {"memory-git"} surface
 * @property {string[]} activeEnv - direct active-memory path variables in precedence order
 * @property {string} childPath - memory repository path below each immediate agent directory
 * @property {MemoryRoot[]} roots
 * @property {string} [notes]
 */

/**
 * @typedef {object} MemoryRoot
 * @property {"project" | "user"} scope
 * @property {string} path
 * @property {"hosted" | "local"} backend
 * @property {string} [env] - optional root relocation variable
 * @property {string} [envSuffix]
 * @property {NodeJS.Platform[]} [platforms]
 */

/**
 * @typedef {object} MigrationConfig
 * @property {string} surface
 * @property {UnsupportedConfigLocation[]} legacyLocations
 * @property {UnsupportedConfigLocation[]} currentLocations
 * @property {string} reason
 * @property {string} suggestedFix
 */

/**
 * @typedef {object} UnsupportedConfig
 * @property {string} surface
 * @property {UnsupportedConfigLocation[]} locations
 * @property {string} reason
 * @property {string} suggestedFix
 */

/**
 * @typedef {object} UnknownConfig
 * @property {string} surface
 * @property {UnsupportedConfigLocation[]} locations
 * @property {string} reason
 * @property {"non-ascii-cwd" | "outside-git"} [condition]
 */

/**
 * @typedef {object} UnsupportedConfigLocation
 * @property {"project" | "user"} scope
 * @property {string} path
 * @property {"cwd" | "git-root"} [root] - project path base; legacy default is git-root
 * @property {NodeJS.Platform[]} [platforms]
 */

/**
 * @typedef {object} ConfigHome
 * @property {string} env
 * @property {string} default
 * @property {string} [envSuffix]
 * @property {Partial<Record<NodeJS.Platform, ConfigHomeBase>>} [byPlatform]
 */

/**
 * @typedef {object} ConfigHomeBase
 * @property {string} env
 * @property {string} default
 * @property {string} [envSuffix]
 */

/**
 * @typedef {object} SkillsConfig
 * @property {"skills" | "skills-local" | "skills-native"} [surface]
 * @property {"first-wins" | "last-wins"} [collision]
 * @property {boolean} [nestedManifests] - keep scanning below skill manifests
 * @property {boolean} [requireDescription]
 * @property {"directory"} [nameFallback]
 * @property {"directory"} [nameSource]
 * @property {boolean} [manifestEnabled]
 * @property {boolean} [rootMarkdownMetadataFallback]
 * @property {boolean} [directoryShadowsRootMarkdown]
 * @property {string[]} [types]
 * @property {boolean} [caseInsensitiveNames]
 * @property {boolean} [ignoreHidden]
 * @property {string[]} [ignoreDirectories]
 * @property {string[]} [manifestFilenames]
 * @property {number} [maxDepth]
 * @property {string} [namePattern]
 * @property {boolean} [nameMatchesDirectory]
 * @property {SkillDisabledLocation[]} [disabledLocations]
 * @property {SkillLocation[]} locations
 * @property {string} [notes]
 */

/**
 * @typedef {object} SkillDisabledLocation
 * @property {"project" | "user"} scope
 * @property {string} path
 * @property {string} key
 * @property {"git-root"} [root]
 */

/**
 * @typedef {object} SkillLocation
 * @property {"project" | "user"} scope
 * @property {string} path
 * @property {boolean} [walkUp]
 * @property {"git-root"} [root]
 * @property {boolean} [recursive]
 * @property {boolean} [rootMarkdown] - immediate .md files in the root are skills
 * @property {NodeJS.Platform[]} [platforms] - operating systems where this location exists
 */

/**
 * @typedef {object} CliDetection
 * @property {string[]} commands - executable names in precedence order
 * @property {string[]} versionArgs - arguments for a local, non-interactive version probe
 * @property {string} verifiedVersion - exact version used to verify this entry
 * @property {number} [versionTimeoutMs] - override the default 2-second probe timeout
 * @property {string[]} [statePaths] - config or launcher paths that prove local state exists even when no executable is discoverable
 * @property {MetadataProbe[]} [metadata] - read-only desktop installation/version probes
 */

/**
 * @typedef {object} MetadataProbe
 * @property {NodeJS.Platform[]} platforms
 * @property {string[]} commands - native metadata readers in precedence order
 * @property {string[]} versionArgs - arguments; `{path}` expands to the detected state path
 * @property {string[]} [statePaths] - app paths required before running the metadata reader
 */

/**
 * @typedef {object} HooksConfig
 * @property {"event-matchers" | "commands" | "named-event-matchers"} shape
 * @property {"hooks" | "hooks-json"} [surface] - coverage label; use hooks-json when inline config is not supported
 * @property {string[]} events - known hook event names as of the entry's `verified` date
 * @property {"case-insensitive-snake"} [eventNormalization] - configured JSON event aliases accepted by the CLI
 * @property {boolean} [caseInsensitiveEvents] - script filenames match event names without case sensitivity
 * @property {Partial<Record<NodeJS.Platform, string[]>>} [commandKeys] - flat-command key precedence by OS
 * @property {string[]} [directEvents] - matcher-schema events whose value is a flat handler array
 * @property {boolean} [mixedCommands] - direct commands and matcher groups can share the same event
 * @property {boolean} [defaultCommandType] - actions without a type are command actions
 * @property {string[]} [commandTypes] - handler types carrying executable commands; defaults to `command`
 * @property {string} [docsUrl] - canonical hook reference, linked from unknown-event findings
 * @property {Object<string, RemovedKey>} [removedEvents] - curated removed/renamed event keys that poison the whole file
 * @property {HookLocation[]} locations - every config file that can hold hooks
 */

/**
 * @typedef {object} RemovedKey
 * @property {string} issue - URL documenting the removal and its effect
 * @property {string} note - what the CLI does when the key is present
 */

/**
 * @typedef {object} HookLocation
 * @property {"project" | "user"} scope
 * @property {string} path - config file; "~" = home dir, relative = from cwd
 * @property {Record<string,string>} [aliases] - native event names mapped to canonical events
 * @property {string} [disabledKey] - true disables this file
 * @property {string} [hooksKey] - top-level JSON key holding the hooks object
 * @property {string[]} [hooksPath] - nested JSON path holding the hooks object
 * @property {string[]} [enabledPath] - nested boolean that must be true for this location to load
 * @property {boolean} [bareHooks] - the whole document is the hooks object
 * @property {"jsonc"} [format] - config syntax; defaults to strict JSON
 * @property {boolean | "bounded" | "nearest-directory"} [walkUp] - check this project path through the Git root; bounded modes inspect only cwd outside Git
 * @property {"cwd" | "git-root"} [root] - resolve project config and commands from this base
 * @property {boolean} [directory] - path is a directory whose immediate *.json files load
 * @property {string} [childrenPath] - load this relative file from every immediate child directory
 * @property {string[]} [extensions] - script-hook extensions accepted from a directory; "" means extensionless
 * @property {"event-matchers" | "commands" | "named-event-matchers"} [shape] - overrides the CLI's default shape for this location
 * @property {boolean} [ignoreUnknownEvents] - unsupported event keys at this compatibility location are ignored
 * @property {"config-dir" | "plugin-root"} [commandBase] - base for relative commands
 * @property {string} [notes] - behavior the schema cannot express; findings may quote this
 * @property {NodeJS.Platform[]} [platforms] - operating systems where this location exists
 */

/**
 * @typedef {object} McpConfigLocation
 * @property {"project" | "user"} scope
 * @property {string} path - config file; "~" = home dir, relative = from cwd
 * @property {string} [serversKey] - top-level JSON key holding the servers object
 * @property {string[]} [serversPath] - nested JSON path holding the servers object
 * @property {boolean} [bareServers] - the whole document is also accepted as a server map
 * @property {boolean} [fallback] - skip this location when an earlier location in the same scope has entries
 * @property {string[]} [remoteKeys] - URL properties that identify remote servers
 * @property {string[]} [types] - accepted required top-level transport types
 * @property {string} [typeKey] - transport discriminator when it is not `type`
 * @property {string[]} [typeKeys] - transport discriminator precedence when aliases are accepted
 * @property {boolean} [typeOptional] - the transport type may be inferred from command or URL fields
 * @property {string[]} [ignoredTypes] - non-MCP entries sharing the server map
 * @property {boolean} [serversList] - the server section is a list whose entries carry `name`
 * @property {string} [referenceKey] - skip remotely resolved package references carrying this key
 * @property {"jsonc" | "yaml" | "toml"} [format] - config syntax; defaults to strict JSON
 * @property {string} [definitionKey] - nested object holding the transport or launch definition; flat definitions remain accepted
 * @property {string[]} [definitionTypes] - accepted nested transport types; nested definitions require one
 * @property {string} [disabledKey] - boolean property that disables a server when true
 * @property {string} [enabledKey] - boolean property that disables a server when false
 * @property {"string-args" | "array"} commandStyle - string-args: {command, args[], env}; array: {command[], environment}
 * @property {string} [commandKey] - command property when it is not `command`
 * @property {string} [envKey] - environment property when it is not implied by commandStyle
 * @property {"config-dir"} [commandBase] - base for relative commands and cwd
 * @property {boolean} [urlRequiresType]
 * @property {boolean} [coerceBooleanStrings]
 * @property {boolean} [skipEmpty]
 * @property {"git-root"} [root]
 * @property {boolean | "bounded" | "nearest-directory"} [walkUp] - check this project path through the Git root; "nearest-directory" stops at the first existing containing directory and bounded modes inspect only cwd outside Git
 * @property {string} [notes] - behavior the schema cannot express; findings may quote this
 * @property {NodeJS.Platform[]} [platforms] - operating systems where this location exists
 * @property {"cwd-slug"} [pathTemplate] - replace {cwd-slug} with the invocation directory slug
 */

/**
 * @typedef {object} RuleLocation
 * @property {"project" | "user"} scope
 * @property {string[]} filenames - candidates in one directory, in precedence order (first present wins, unless `coLoad`)
 * @property {boolean} [directory] - each filename names a directory whose immediate matching files load
 * @property {boolean} [recursive] - load matching files recursively from each directory
 * @property {boolean} [acceptFile] - a directory candidate may also be a legacy single file
 * @property {string[]} [extensions] - accepted lowercase file extensions for directory rules
 * @property {string[]} [fallbackFilenames] - used only when no primary file exists across the project walk
 * @property {boolean} [coLoad] - all present filenames load, in listed order; nothing in the list shadows
 * @property {boolean} [skipEmpty] - empty candidates are ignored
 * @property {{key:string,bytes:number,projectPath:string}} [projectBudget] - default cumulative project instructions limit and its TOML override
 * @property {string} [fallbackConfigKey] - top-level config key containing additional filenames
 * @property {string} [section] - YAML section that must contain at least one value for the file to load as rules
 * @property {"always-apply" | "cursor-always-apply" | "windsurf-always-on"} [activation] - frontmatter filter for always-loaded Markdown rules
 * @property {string} [baseDir] - fixed lookup directory; "~" is the OS home dir
 * @property {WalkUp} [walkUp] - upward search from cwd (project scope only)
 * @property {{ absent?: string[] }} [onlyWhen] - file loads only when every listed path ("~" = home dir) is absent
 * @property {string} [notes] - behavior the schema cannot express; findings may quote this
 * @property {NodeJS.Platform[]} [platforms] - operating systems where this location exists
 * @property {boolean} [preferred] - use this location as the bootstrap destination for its scope
 */

/**
 * @typedef {object} WalkUp
 * @property {"git-root" | "git-parent" | "fs-root" | "workspace-home" | "unknown"} limit - where the upward search stops; "unknown" means not pinned from sources, never a guess
 * @property {"nearest" | "concatenate" | "filename-major" | "root" | "cwd"} mode - nearest: the closest matching file wins; concatenate: every level's file loads; filename-major: every level of the first filename found loads nearest-first; root: only the search-limit directory is checked; cwd: only the working directory is checked
 */

/** @returns {CliEntry[]} */
export function loadClis() {
	const url = new URL("./clis.json", import.meta.url);
	const raw = /** @type {RawCliEntry[]} */ (
		JSON.parse(readFileSync(url, "utf8"))
	);
	/** @type {CliEntry[]} */
	const clis = [];
	for (const entry of raw) {
		if (!entry.extends) {
			clis.push(entry);
			continue;
		}
		const parent = clis.find((candidate) => candidate.id === entry.extends);
		if (!parent)
			throw new Error(
				`${entry.id}: unknown or forward adapter ${entry.extends}`,
			);
		const { extends: _, sources, ...child } = entry;
		clis.push({
			...parent,
			...child,
			sources: [...new Set([...parent.sources, ...sources])],
		});
	}
	return clis;
}

/**
 * @param {CliEntry} cli
 * @param {string} version
 * @returns {CliEntry | null}
 */
export function resolveCliVersion(cli, version) {
	const { variants: _, ...base } = cli;
	if (version === cli.detect.verifiedVersion) return base;
	const variant = cli.variants?.find((entry) => entry.version === version);
	if (!variant)
		return newerThan(version, cli.detect.verifiedVersion) ? base : null;
	const { version: verifiedVersion, ...overrides } = variant;
	return /** @type {CliEntry} */ (
		/** @type {unknown} */ (
			Object.fromEntries(
				Object.entries({
					...base,
					...overrides,
					sources: [...new Set([...base.sources, ...overrides.sources])],
					detect: { ...base.detect, verifiedVersion },
				}).filter(([, value]) => value !== null),
			)
		)
	);
}

/**
 * Compares dotted numeric prefixes only; equal numerics with different
 * suffixes are not "newer" (e.g. 1.2.0-beta vs 1.2.0-rc).
 * @param {string} version @param {string} verified
 */
export function newerThan(version, verified) {
	const parse = (/** @type {string} */ v) =>
		v.split("-")[0].split(".").map(Number);
	const a = parse(version);
	const b = parse(verified);
	if (![...a, ...b].every(Number.isInteger)) return false;
	for (let i = 0; i < Math.max(a.length, b.length); i++) {
		const diff = (a[i] ?? 0) - (b[i] ?? 0);
		if (diff !== 0) return diff > 0;
	}
	return false;
}
