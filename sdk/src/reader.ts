/**
 * Reader: YAML string → validated, normalized Launch object.
 *
 * Handles all scalar-or-object shorthands:
 *   - "postgres" → { type: "postgres" }
 *   - "." → { context: "." }
 *   - "/health" → { path: "/health" }
 *   - "backend" → { component: "backend" }
 *   - "node server.js" → { command: "node server.js" }
 *   - "8080" → { default: "8080" }
 */

import { parse } from "yaml";
import { LaunchSchema } from "./schema.js";
import type {
	Launch,
	NormalizedLaunch,
	NormalizedComponent,
	NormalizedRequirement,
	NormalizedDependsOnEntry,
	NormalizedCommand,
	NormalizedBuild,
	NormalizedHealth,
	NormalizedEnvVar,
	Build,
	Health,
	Host,
	Requirement,
	Support,
	HostCapability,
	DependsOnEntry,
	Commands,
	EnvVar,
	Component,
	Provides,
	StorageVolume,
} from "./types.js";

// Security: cap input size and YAML alias expansion to prevent
// billion-laughs DoS and memory exhaustion from untrusted input.
const MAX_YAML_SIZE = 1_048_576; // 1 MB
const MAX_ALIAS_COUNT = 100;

/**
 * Parse a YAML string into a raw document with the size and alias caps
 * applied. Exposed separately from {@link readLaunch} because schema
 * validation strips unrecognized keys — a caller that needs to inspect
 * what the author actually wrote (e.g. `validate`'s unknown-storage-key
 * lint) must read the raw document, and this keeps that read behind the
 * same security caps as the validated path.
 */
export function parseLaunchYaml(yaml: string): unknown {
	if (yaml.length > MAX_YAML_SIZE) {
		throw new Error(`Launchfile exceeds maximum size of ${MAX_YAML_SIZE} bytes`);
	}
	return parse(yaml, { maxAliasCount: MAX_ALIAS_COUNT });
}

/** Parse and validate a YAML string into a normalized Launch object */
export function readLaunch(yaml: string): NormalizedLaunch {
	const raw = parseLaunchYaml(yaml);
	const validated = LaunchSchema.parse(raw) as Launch;
	return normalizeLaunch(validated);
}

/** Validate a parsed object (already from YAML) */
export function validateLaunch(data: unknown): NormalizedLaunch {
	const validated = LaunchSchema.parse(data) as Launch;
	return normalizeLaunch(validated);
}

/** Normalize a validated Launch into its fully expanded form */
function normalizeLaunch(launch: Launch): NormalizedLaunch {
	const result: NormalizedLaunch = {
		version: launch.version,
		generator: launch.generator,
		name: launch.name,
		description: launch.description,
		repository: launch.repository,
		website: launch.website,
		logo: launch.logo,
		keywords: launch.keywords,
		secrets: launch.secrets,
		components: {},
	};

	if (launch.components && Object.keys(launch.components).length > 0) {
		// Multi-component mode
		for (const [name, component] of Object.entries(launch.components)) {
			result.components[name] = normalizeComponent(component, launch);
		}
	} else {
		// Single-component mode — create a "default" component from top-level fields
		result.components.default = normalizeComponent(extractComponentFields(launch));
	}

	return result;
}

/** Extract component-level fields from top-level Launch (single-component mode) */
function extractComponentFields(launch: Launch): Component {
	return {
		runtime: launch.runtime,
		image: launch.image,
		build: launch.build,
		source: launch.source,
		provides: launch.provides,
		requires: launch.requires,
		supports: launch.supports,
		env: launch.env,
		commands: launch.commands,
		health: launch.health,
		depends_on: launch.depends_on,
		storage: launch.storage,
		restart: launch.restart,
		schedule: launch.schedule,
		singleton: launch.singleton,
		platform: launch.platform,
		host: launch.host,
	};
}

/** Normalize a component, expanding all shorthands */
function normalizeComponent(component: Component, defaults?: Launch): NormalizedComponent {
	return {
		runtime: component.runtime ?? defaults?.runtime,
		image: component.image ?? defaults?.image,
		build: normalizeBuild(component.build ?? defaults?.build),
		source: component.source ?? defaults?.source,
		provides: normalizeProvides(component.provides ?? defaults?.provides),
		requires: normalizeRequirements(component.requires ?? defaults?.requires),
		supports: normalizeRequirements(component.supports ?? defaults?.supports),
		env: normalizeEnv(component.env ?? defaults?.env),
		commands: normalizeCommands(component.commands ?? defaults?.commands),
		health: normalizeHealth(component.health ?? defaults?.health),
		depends_on: normalizeDependsOn(component.depends_on ?? defaults?.depends_on),
		storage: normalizeStorage(component.storage ?? defaults?.storage),
		restart: component.restart ?? defaults?.restart,
		schedule: component.schedule ?? defaults?.schedule,
		singleton: component.singleton ?? defaults?.singleton,
		platform: normalizePlatform(component.platform ?? defaults?.platform),
		host: normalizeHost(component.host ?? defaults?.host),
	};
}

// --- Normalizers for each shorthand type ---

function normalizeBuild(build: string | Build | undefined): NormalizedBuild | undefined {
	if (build === undefined) return undefined;
	if (typeof build === "string") return { context: build };
	return {
		context: build.context,
		dockerfile: build.dockerfile,
		target: build.target,
		args: build.args && { ...build.args },
		secrets: build.secrets && [...build.secrets],
	};
}

/**
 * Copies the provides array and each entry so components that inherit the
 * top-level `provides` do not share entry objects. This is a shallow copy:
 * nested values (`spec`, `at`, and the object form of `tls`) stay shared
 * across inheriting components. Do not mutate them in place.
 */
function normalizeProvides(provides: Provides[] | undefined): Provides[] | undefined {
	return provides?.map((p) => ({ ...p }));
}

/** Copies the storage map and each volume so inheriting components do not share objects. */
function normalizeStorage(
	storage: Record<string, StorageVolume> | undefined,
): Record<string, StorageVolume> | undefined {
	if (!storage) return undefined;
	return Object.fromEntries(Object.entries(storage).map(([k, v]) => [k, { ...v }]));
}

function normalizePlatform(
	platform: string | string[] | undefined,
): string | string[] | undefined {
	return Array.isArray(platform) ? [...platform] : platform;
}

function normalizeHost(host: Host | undefined): Host | undefined {
	return host && { ...host };
}

/**
 * Builds a new array and entry objects so components that inherit the
 * top-level `requires` or `supports` do not share them. This is a shallow
 * copy: nested values (`config`, `uses`, `set_env`, and the `host` of a
 * host-capability entry) stay shared across inheriting components. Do not
 * mutate them in place.
 */
function normalizeRequirements(
	reqs: Array<string | Requirement | Support | HostCapability> | undefined,
): NormalizedRequirement[] | undefined {
	if (!reqs) return undefined;
	return reqs.map((r) => {
		if (typeof r === "string") return { type: r };
		if ("host" in r) {
			// Host-capability entry (D-44): the `host:` marker is the kind
			// discriminator; `type` is synthesized as "host" so consumers that
			// key on type keep working. The `host` field stays authoritative.
			return { type: "host", host: r.host, set_env: r.set_env };
		}
		return {
			name: r.name,
			type: r.type,
			endpoint: r.endpoint,
			version: r.version,
			config: r.config,
			uses: r.uses,
			set_env: r.set_env,
		};
	});
}

function normalizeEnv(
	env: Record<string, string | number | boolean | EnvVar> | undefined,
): Record<string, NormalizedEnvVar> | undefined {
	if (!env) return undefined;
	const result: Record<string, NormalizedEnvVar> = {};
	for (const [key, val] of Object.entries(env)) {
		if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
			result[key] = { default: val };
		} else {
			result[key] = {
				default: val.default,
				description: val.description,
				label: val.label,
				required: val.required,
				generator: val.generator,
				sensitive: val.sensitive,
				example: val.example,
			};
		}
	}
	return result;
}

/**
 * Builds a new map and entry objects so components that inherit the top-level
 * `commands` do not share them. This is a shallow copy: the nested `capture`
 * stays shared across inheriting components. Do not mutate it in place.
 */
function normalizeCommands(
	commands: Commands | undefined,
): Record<string, NormalizedCommand> | undefined {
	if (!commands) return undefined;
	const result: Record<string, NormalizedCommand> = {};
	for (const [key, val] of Object.entries(commands)) {
		if (val === undefined) continue;
		if (typeof val === "string") {
			result[key] = { command: val };
		} else {
			result[key] = {
				command: val.command,
				timeout: val.timeout,
				capture: val.capture,
			};
		}
	}
	return result;
}

function normalizeHealth(health: string | Health | undefined): NormalizedHealth | undefined {
	if (health === undefined) return undefined;
	if (typeof health === "string") return { path: health };
	return {
		path: health.path,
		command: health.command,
		interval: health.interval,
		timeout: health.timeout,
		retries: health.retries,
		start_period: health.start_period,
	};
}

function normalizeDependsOn(
	deps: Array<string | DependsOnEntry> | undefined,
): NormalizedDependsOnEntry[] | undefined {
	if (!deps) return undefined;
	return deps.map((d) => {
		if (typeof d === "string") return { component: d };
		return { component: d.component, condition: d.condition };
	});
}
