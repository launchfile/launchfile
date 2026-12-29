/**
 * Non-fatal lint checks over a normalized Launch.
 *
 * These complement the hard schema validation in {@link readLaunch}: a file can
 * be schema-valid yet still contain footguns worth surfacing. Like the
 * providers' warning channel, a lint result is a flat `string[]` of
 * human-readable messages — empty means clean. Lint never throws and never
 * rejects a file; it only advises.
 */

import {
	APP_ENDPOINT_PROPERTIES,
	parseReferences,
	TRANSFORMS,
} from "./resolver.js";
import {
	RESOURCE_PROPERTY_VOCABULARY,
	RESOURCE_USE_VOCABULARY,
} from "./resource-properties.js";
import { AT_APP_HOST } from "./at.js";
import { lintDurations } from "./durations.js";
import { StorageVolumeSchema } from "./schema.js";
import type {
	NormalizedComponent,
	NormalizedLaunch,
	NormalizedRequirement,
	UseDeclaration,
} from "./types.js";
import { declaredUse, useKeys } from "./uses.js";

export type { Deprecation, DeprecationRecord } from "./deprecations.js";
// Deprecation reporting is a lint check, but its findings are structured
// (D-42 requires machine-readable, and a prose string is not), so it has its
// own return type and its own channel out of `validate` — see deprecations.ts.
export {
	DEPRECATED_IN,
	DEPRECATION_REGISTRY,
	lintDeprecations,
	REMOVED_IN,
} from "./deprecations.js";

/** Reserved expression namespaces — never resource properties. */
const RESERVED_NAMESPACES = new Set([
	"app",
	"secrets",
	"components",
	"storage",
]);

/** A resource declaration seen at a particular location, for conflict reporting. */
interface ResourceDecl {
	/** Where it was declared (component name, or "(top-level)"). */
	where: string;
	req: NormalizedRequirement;
}

/** Options for {@link lintLaunch}. */
export interface LintOptions {
	/**
	 * Whether this file is being evaluated as read from a temp/cache location
	 * rather than the app's own source checkout (PROVIDERS.md § Source
	 * acquisition) — the input the D-43 case needs, which a static reader
	 * can't infer on its own. Default `false` (attached): an ordinary local
	 * `validate <path>` read is attached per PROVIDERS.md rule 2, so the D-43
	 * case stays silent unless the caller explicitly marks the read detached
	 * (e.g. a standalone catalog/distribution check).
	 */
	detached?: boolean;
	/** Silences the D-40/D-43 reduced-portability diagnostics only; every other check keeps firing. */
	suppressPortabilityWarnings?: boolean;
}

/** Stable string form of a `config` object for divergence comparison. */
function configKey(config: Record<string, unknown> | undefined): string {
	if (!config) return "";
	// Sort keys so declaration order doesn't register as a divergence.
	const sorted: Record<string, unknown> = {};
	for (const key of Object.keys(config).sort()) sorted[key] = config[key];
	return JSON.stringify(sorted);
}

/** Stable string form of a `uses` list for divergence comparison — order is not a divergence; `db` and `db: cache` are. */
function usesKey(uses: readonly UseDeclaration[] | undefined): string {
	return uses ? useKeys(uses).sort().join(",") : "";
}

/**
 * Resolve the name a resource declaration binds to. Per D-24, `name` defaults
 * to `type` when omitted, so two entries that omit `name` and share a `type`
 * resolve to the same resource.
 */
function resourceName(req: NormalizedRequirement): string {
	return req.name ?? req.type;
}

/**
 * Capability names a host-capability entry can carry (D-44). Used only for
 * the marker-enforcement advisory: a backing-service entry whose `type` is
 * one of these almost certainly meant to be a `host:`-marked capability.
 * The real vocabulary is open (L-4) — this set only powers the warning.
 */
const KNOWN_HOST_CAPABILITIES = new Set([
	"container_runtime",
	"network",
	"filesystem",
	"privileged",
]);

/**
 * Product-named spellings a pre-D-44 file actually writes, mapped to the
 * interface that replaces them. Suggesting `host: { docker: … }` would trade
 * one P-1 violation for another — the marker is only half the fix; naming an
 * interface rather than a product is the other half.
 */
const PRODUCT_SPELLINGS: Record<string, string> = {
	docker: "container_runtime: docker",
	"docker.sock": "container_runtime: docker",
	podman: "container_runtime: docker",
};

/** A bare single-segment reference found in a value, with its fallback if any. */
interface BareReference {
	/** The referenced property name (the reference's one path segment). */
	prop: string;
	/** The `${prop:-default}` fallback, when the reference carries one. */
	fallback?: string;
}

/**
 * Extract every bare single-segment reference (`$prop` / `${prop}` /
 * `${prop:-default}`) from a value. Bare references always target the
 * enclosing resource, so the resource type is unambiguous. Multi-segment
 * references (`$name.prop`, `$components.x.url`, …) are excluded: their first
 * segment names a namespace or another resource, not a property of this one.
 */
function bareReferences(value: string): BareReference[] {
	return parseReferences(value)
		.filter((r) => r.path.length === 1 && !RESERVED_NAMESPACES.has(r.path[0]!))
		.map((r) => ({ prop: r.path[0]!, fallback: r.fallback }));
}

/**
 * D-46 check: for each set_env expression on a requirement whose type is in
 * the standard vocabulary (SPEC.md § Resource Property Vocabulary), warn when
 * a bare property reference is outside that type's known set. Known-type
 * vocabularies are open — a provider extension is legitimate — so the copy is
 * advisory ("not in the standard vocabulary"), never an accusation of
 * invalidity. Unknown resource types are fully open (L-4) and stay silent.
 */
function checkResourceProperties(
	launch: NormalizedLaunch,
	warnings: string[],
): void {
	for (const [componentName, component] of Object.entries(launch.components)) {
		const where = componentName === "default" ? "(top-level)" : componentName;
		// Same-name entries are one pooled resource (D-24), so two entries can
		// produce an identical warning; each distinct message prints once.
		const emitted = new Set<string>();
		for (const req of [
			...(component.requires ?? []),
			...(component.supports ?? []),
		]) {
			// req.type is arbitrary user input (L-4). A bare index would resolve
			// Object.prototype keys (constructor, toString, …) to inherited values.
			const vocabulary = Object.hasOwn(RESOURCE_PROPERTY_VOCABULARY, req.type)
				? RESOURCE_PROPERTY_VOCABULARY[req.type]
				: undefined;
			if (!vocabulary || !req.set_env) continue;
			const label = req.name ? `${req.name} (${req.type})` : req.type;
			for (const [key, value] of Object.entries(req.set_env)) {
				// A property repeated within one env value warns once.
				const flagged = new Set<string>();
				for (const { prop } of bareReferences(value)) {
					if (vocabulary.includes(prop) || flagged.has(prop)) continue;
					flagged.add(prop);
					const message =
						`${where}: ${label}: ${key}: "$${prop}" is not in the standard ` +
						`vocabulary (known: ${vocabulary.join(", ")})`;
					if (emitted.has(message)) continue;
					emitted.add(message);
					warnings.push(message);
				}
			}
		}
	}
}

/**
 * Use-vocabulary check (SPEC.md § Resource Use Vocabulary): for each
 * `requires`/`supports` entry whose type has a standard use vocabulary, warn
 * on a declared token outside it. Warn-only for the same reason as
 * {@link checkResourceProperties} — the vocabulary is open — but the stake is
 * higher than a typo'd property, so the message says what happens at deploy
 * time: a provider refuses a `requires` entry declaring a use it does not
 * recognise, and leaves a `supports` entry unfulfilled. Types with no use
 * vocabulary are silent (L-4).
 */
function checkResourceUses(launch: NormalizedLaunch, warnings: string[]): void {
	for (const [componentName, component] of Object.entries(launch.components)) {
		const where = componentName === "default" ? "(top-level)" : componentName;
		// Same-name entries are one shared resource (D-24), so each can repeat a use.
		const emitted = new Set<string>();
		for (const [field, entries] of [
			["requires", component.requires ?? []],
			["supports", component.supports ?? []],
		] as const) {
			for (const req of entries) {
				if (!req.uses || req.host) continue;
				// Guarded like the property lookup: `req.type` is user input.
				const vocabulary = Object.hasOwn(RESOURCE_USE_VOCABULARY, req.type)
					? RESOURCE_USE_VOCABULARY[req.type]
					: undefined;
				if (!vocabulary) continue;
				const known = Object.keys(vocabulary);
				for (const item of req.uses) {
					const token = declaredUse(item).use;
					if (Object.hasOwn(vocabulary, token)) continue;
					const outcome =
						field === "requires"
							? "a provider refuses the component rather than cover a use it does not recognise"
							: "a provider leaves the entry unfulfilled rather than cover a use it does not recognise";
					const message =
						`${where}: use "${token}" is not in the standard use vocabulary for ${req.type} ` +
						`(known: ${known.join(", ")}) — ${outcome}`;
					if (emitted.has(message)) continue;
					emitted.add(message);
					warnings.push(message);
				}
			}
		}
	}
}

/**
 * `env:` bare-reference check (#184): a bare single-segment reference in an
 * `env:` value can never resolve, because `env:` is evaluated with no
 * enclosing resource in context (`resolver.ts`'s `ResolverContext.resource`
 * is only ever populated for a `set_env` value) — so `$anything` written
 * there always falls through to its `${prop:-default}` fallback, or to an
 * empty string when it has none. This is the same D-46-adjacent gap as
 * {@link checkResourceProperties}'s check but a different question: that
 * check asks whether a property is in a *known* resource's vocabulary; this
 * one asks whether there is any resource at all to resolve against, so it
 * applies regardless of vocabulary. Warn-only — never touches `resolver.ts`
 * or changes what a value resolves to. Command
 * slots have their own check, {@link checkCommandReferences}: there the
 * likely intent is a shell variable, so the advice differs.
 * Covers both the literal (`env: { PORT: "$host" }`) and expanded
 * (`env: { PORT: { default: "$host" } }`) forms — both normalize to
 * `NormalizedEnvVar.default`.
 */
function checkEnvBareReferences(
	launch: NormalizedLaunch,
	warnings: string[],
): void {
	for (const [componentName, component] of Object.entries(launch.components)) {
		for (const [key, envVar] of Object.entries(component.env ?? {})) {
			if (typeof envVar.default !== "string") continue;
			for (const { prop, fallback } of bareReferences(envVar.default)) {
				const outcome =
					fallback !== undefined
						? `the fallback "${fallback}" is always used instead`
						: "it always resolves to an empty string";
				warnings.push(
					`components.${componentName}.env.${key}: "$${prop}" has no resource to ` +
						`resolve against — env values are not evaluated in a resource's context, so ${outcome}`,
				);
			}
		}
	}
}

/**
 * D-49 cross-component mint check: `generator:` mints once per declaration, so
 * one env var name declared with `generator: secret` or `generator: uuid` in
 * two or more components gets a different value in each. Groups `env:`
 * declarations by name across components, the same way {@link lintLaunch}
 * groups D-24 resources, and warns on every name minted in 2+ components.
 * `generator: port` is exempt: a port is an allocation, not an identity
 * (D-49). Warn-only — never affects `valid`.
 */
function checkRepeatedEnvGenerators(
	launch: NormalizedLaunch,
	warnings: string[],
): void {
	const byName = new Map<string, string[]>();
	for (const [componentName, component] of Object.entries(launch.components)) {
		for (const [key, envVar] of Object.entries(component.env ?? {})) {
			if (envVar.generator !== "secret" && envVar.generator !== "uuid")
				continue;
			const places = byName.get(key) ?? [];
			places.push(componentName);
			byName.set(key, places);
		}
	}

	for (const [key, places] of [...byName.entries()].sort((a, b) =>
		a[0].localeCompare(b[0]),
	)) {
		if (places.length < 2) continue;
		warnings.push(
			`env "${key}" is minted by a generator in ${places.length} components ` +
				`(${[...places].sort().join(", ")}); each declaration mints its own value (D-49), ` +
				"so the components get different values — declare it once under top-level " +
				"`secrets:` and reference `$secrets.<name>` from each component",
		);
	}
}

/**
 * Storage keys the schema recognizes, derived from the schema itself so a
 * future ratified field can never produce a stale false warning.
 */
const KNOWN_STORAGE_KEYS = Object.keys(StorageVolumeSchema.shape);

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Warn on unrecognized keys in storage entries (#239). Zod's default strip
 * mode deletes unlisted keys at parse, so a `NormalizedLaunch` can never
 * carry them — this check MUST take the raw YAML document (as returned by
 * the reader's `parseLaunchYaml`), which is why it is a separate function rather
 * than part of {@link lintLaunch}. Warn-only per D-46's unknown-vocabulary
 * posture: parse still succeeds, `valid` and the exit code are untouched.
 * Covers both spellings — `components.<name>.storage` and the top-level
 * single-component `storage` block.
 */
export function lintUnknownStorageKeys(raw: unknown): string[] {
	const warnings: string[] = [];
	if (!isPlainObject(raw)) return warnings;

	const checkBlock = (storage: unknown, prefix: string): void => {
		if (!isPlainObject(storage)) return;
		for (const [entryName, entry] of Object.entries(storage)) {
			if (!isPlainObject(entry)) continue;
			const unrecognized = Object.keys(entry).filter(
				(key) => !KNOWN_STORAGE_KEYS.includes(key),
			);
			if (unrecognized.length === 0) continue;
			warnings.push(
				`storage "${prefix}${entryName}": unrecognized keys ` +
					`${unrecognized.map((key) => `"${key}"`).join(", ")} ` +
					`(known: ${KNOWN_STORAGE_KEYS.join(", ")}) — unknown keys are ` +
					"ignored and will not affect deployment",
			);
		}
	};

	checkBlock(raw.storage, "");
	if (isPlainObject(raw.components)) {
		for (const [componentName, component] of Object.entries(raw.components)) {
			if (isPlainObject(component)) {
				checkBlock(component.storage, `${componentName}.`);
			}
		}
	}

	return warnings;
}

/**
 * Reduced-portability diagnostics (D-40, D-43) — see PROVIDERS.md §6.
 * `validate`-only, non-fatal, suppressible; never affects `valid`.
 *
 * D-40: a component has no portable build path when it declares no
 * `runtime` and no `commands.build`/`commands.install` — its only build
 * path is either a prebuilt `image:` or a provider-discovered in-repo
 * recipe (a Dockerfile), neither of which every provider can build from.
 *
 * D-43: a component is source-needing (no `image:`) with no app-level
 * `repository:` to fall back to. This only strands a remote provider when
 * the file is evaluated detached (PROVIDERS.md § Source acquisition rule
 * 2) — an attached read has the source tree right there — so `opts.detached`
 * gates it; the default local `validate <path>` read is attached and stays
 * silent here.
 */
function checkPortability(
	launch: NormalizedLaunch,
	warnings: string[],
	opts: LintOptions,
): void {
	if (opts.suppressPortabilityWarnings) return;

	for (const [componentName, component] of Object.entries(launch.components)) {
		const where = componentName === "default" ? "(top-level)" : componentName;

		if (
			!component.runtime &&
			!component.commands?.build &&
			!component.commands?.install
		) {
			const sub = component.image
				? "a prebuilt `image:`"
				: "an in-repo build recipe";
			warnings.push(
				`${where}: builds only from ${sub} — no \`runtime\`, \`commands.build\`, or ` +
					`\`commands.install\` (D-40)`,
			);
		}

		if (opts.detached && !component.image && !launch.repository) {
			warnings.push(
				`${where}: source-needing with no \`repository:\` — unreachable by remote ` +
					`providers when distributed standalone (D-43)`,
			);
		}
	}
}

/** One `$app.endpoints…` reference found at a Launchfile expression site. */
export interface AppEndpointReference {
	/** The component that carries the reference. */
	component: string;
	/**
	 * Where in that component — `env.<KEY>`,
	 * `<requires|supports>[<name>].set_env.<KEY>`, `commands.<slot>` or
	 * `health.command`.
	 */
	site: string;
	/** The reference path after `$`: `["app", "endpoints", <name>?, <property>?, …]`. */
	path: string[];
}

/** The command slots a component carries (D-next): every `commands.*` value and `health.command`. */
function* commandSlots(
	component: NormalizedComponent,
): Generator<{ site: string; value: string }> {
	for (const [slot, { command }] of Object.entries(component.commands ?? {})) {
		yield { site: `commands.${slot}`, value: command };
	}
	if (component.health?.command !== undefined) {
		yield { site: "health.command", value: component.health.command };
	}
}

/** The expression sites a component carries: `env:` defaults, every `set_env:`, and the command slots. */
function* expressionSites(
	component: NormalizedComponent,
): Generator<{ site: string; value: string }> {
	for (const [key, envVar] of Object.entries(component.env ?? {})) {
		if (typeof envVar.default === "string") {
			yield { site: `env.${key}`, value: envVar.default };
		}
	}
	for (const field of ["requires", "supports"] as const) {
		for (const entry of component[field] ?? []) {
			for (const [key, value] of Object.entries(entry.set_env ?? {})) {
				yield {
					site: `${field}[${resourceName(entry)}].set_env.${key}`,
					value,
				};
			}
		}
	}
	yield* commandSlots(component);
}

/**
 * Command-slot reference check (D-next, #227): a command resolves with no
 * enclosing resource, so a single-segment reference never resolves, and
 * neither does a longer one whose first segment is not a reserved namespace or
 * a resource the file declares. Either way the shell receives an empty string
 * (or the fallback) where the author most likely meant a shell variable, which
 * is written `$$NAME`. Resources are read from every component, because a
 * provider MAY register a sibling's resource. Host-capability entries (D-44)
 * are not resources.
 */
function checkCommandReferences(
	launch: NormalizedLaunch,
	warnings: string[],
): void {
	const namespaces = new Set(RESERVED_NAMESPACES);
	for (const component of Object.values(launch.components)) {
		for (const req of [
			...(component.requires ?? []),
			...(component.supports ?? []),
		]) {
			if (!req.host) namespaces.add(resourceName(req));
		}
	}

	for (const [componentName, component] of Object.entries(launch.components)) {
		const where = componentName === "default" ? "(top-level)" : componentName;
		for (const { site, value } of commandSlots(component)) {
			for (const ref of parseReferences(value)) {
				if (ref.path.length > 1 && namespaces.has(ref.path[0]!)) continue;
				const outcome =
					ref.fallback !== undefined
						? `the shell always receives the fallback "${ref.fallback}"`
						: "the shell receives an empty string";
				warnings.push(
					`${where}: ${site}: "${ref.written}" names no value a command can read, so ` +
						`${outcome} — did you mean the shell's own "$${ref.written}"?`,
				);
			}
		}
	}
}

/**
 * Unknown-transform check (D-32, D-next): `|` after a reference starts a
 * transform, and text that names no defined transform is dropped. That is what
 * a shell pipe written against a bare reference looks like, in any field.
 */
function checkUnknownTransforms(
	launch: NormalizedLaunch,
	warnings: string[],
): void {
	for (const [componentName, component] of Object.entries(launch.components)) {
		const where = componentName === "default" ? "(top-level)" : componentName;
		for (const { site, value } of expressionSites(component)) {
			for (const ref of parseReferences(value)) {
				if (ref.unknownTransform === undefined) continue;
				const dropped = ref.unknownTransform;
				const [head = "", tail = ""] = ref.written.split(dropped);
				const kept = head.startsWith("${") ? head + tail : `\${${head.slice(1)}}`;
				warnings.push(
					`${where}: ${site}: "${dropped}" in "${ref.written}" names no ` +
						`transform (known: ${[...TRANSFORMS].join(", ")}) and is dropped — to keep ` +
						`it as text, such as a shell pipe, write "${kept}${dropped}" ` +
						'or put a space before the "|"',
				);
			}
		}
	}
}

/**
 * Every `$app.endpoints…` reference in a Launchfile's `env:` defaults,
 * `set_env:` values and command slots (D-63, D-next), in declaration order.
 * Providers use it to say which named endpoints an app actually asks for, so a
 * provider that publishes no per-endpoint address warns about the endpoints the
 * file references and stays silent about the rest.
 */
export function appEndpointReferences(
	launch: NormalizedLaunch,
): AppEndpointReference[] {
	const refs: AppEndpointReference[] = [];
	for (const [component, def] of Object.entries(launch.components)) {
		for (const { site, value } of expressionSites(def)) {
			for (const { path } of parseReferences(value)) {
				if (path[0] === "app" && path[1] === "endpoints") {
					refs.push({ component, site, path });
				}
			}
		}
	}
	return refs;
}

/** A named `provides` entry, with the component that declares it. */
interface NamedEndpoint {
	component: string;
	name: string;
	exposed: boolean;
}

function namedEndpoints(launch: NormalizedLaunch): NamedEndpoint[] {
	const out: NamedEndpoint[] = [];
	for (const [component, def] of Object.entries(launch.components)) {
		for (const p of def.provides ?? []) {
			if (p.name !== undefined) {
				out.push({ component, name: p.name, exposed: p.exposed === true });
			}
		}
	}
	return out;
}

/**
 * D-63 rule 4: a `$app.endpoints…` reference that addresses no value
 * resolves `""` at deploy time, silently, so the file is told here. Four
 * shapes warn — no name (`$app.endpoints`), no property
 * (`$app.endpoints.<name>`), a name no `provides` entry carries or one whose
 * entry is not `exposed: true` (D-27), and a property outside the six. A
 * reference to a named published endpoint is clean whatever its protocol: a
 * `tcp`/`udp` endpoint's `""` `url` is rule 3's defined answer, not a
 * degradation, so it draws no warning.
 */
function checkAppEndpointReferences(
	launch: NormalizedLaunch,
	warnings: string[],
): void {
	const endpoints = namedEndpoints(launch);
	const published = endpoints.filter((e) => e.exposed).map((e) => e.name);
	const form = "the form is `$app.endpoints.<name>.<property>` (D-63)";
	const properties = APP_ENDPOINT_PROPERTIES.join(", ");

	for (const { component, site, path } of appEndpointReferences(launch)) {
		const expr = `$${path.join(".")}`;
		const where = `${component}: ${site} references \`${expr}\``;
		if (path.length === 2) {
			warnings.push(`${where}, which names no endpoint — ${form}; it resolves ""`);
			continue;
		}
		const name = path[2]!;
		if (path.length === 3) {
			warnings.push(
				`${where}, which names no property — ${form}; it resolves ""`,
			);
			continue;
		}
		const matches = endpoints.filter((e) => e.name === name);
		if (matches.length === 0) {
			warnings.push(
				`${where}, but no \`provides\` entry is named "${name}" — ` +
					(published.length > 0
						? `named published endpoints: ${published.join(", ")}`
						: "an endpoint is addressable by its `name:` only (D-6); add one to the entry this references") +
					'; it resolves ""',
			);
			continue;
		}
		if (!matches.some((e) => e.exposed)) {
			const owner = matches[0]!.component;
			warnings.push(
				`${where}, but endpoint "${name}" on ${owner} is not \`exposed: true\` — ` +
					'an unpublished endpoint has no public address (D-27); it resolves ""',
			);
			continue;
		}
		const property = path[3]!;
		if (
			path.length > 4 ||
			!(APP_ENDPOINT_PROPERTIES as readonly string[]).includes(property)
		) {
			warnings.push(
				`${where}, but "${path.slice(3).join(".")}" is not a per-endpoint property ` +
					`(${properties}); it resolves ""`,
			);
		}
	}
}

/**
 * D-68 rule 4: a primary endpoint (D-60 rule 3) that declares `at:` without
 * `"@"` does not answer at the app host, yet `$app.url` still names that host.
 * Valid — `$app.host` is then a base name and not a surface — and the file is
 * told, as D-63 rule 4 tells it about an address that resolves `""`.
 */
function checkPrimaryWithoutAppHost(
	launch: NormalizedLaunch,
	warnings: string[],
): void {
	for (const [component, def] of Object.entries(launch.components)) {
		const where = component === "default" ? "(top-level)" : component;
		for (const req of [...(def.requires ?? []), ...(def.supports ?? [])]) {
			if (req.type !== "https-origin" || req.endpoint === undefined) continue;
			const primary = (def.provides ?? []).find((p) => p.name === req.endpoint);
			if (primary?.at === undefined || primary.at.includes(AT_APP_HOST)) continue;
			warnings.push(
				`${where}: primary endpoint "${req.endpoint}" declares \`at:\` without "@" — ` +
					"the app does not answer at the app host, so `$app.url` names a host " +
					"nothing in this app serves; build addresses from `$app.host` instead",
			);
		}
	}
}

/**
 * Lint a normalized Launch, returning non-fatal warning strings (empty = clean).
 *
 * Checks:
 * - (Q1) when two `requires`/`supports` entries across all components (and any
 *   single-component top-level fields, which normalize into the "default"
 *   component) resolve to the SAME resource name (D-24) but declare DIVERGENT
 *   `type`, `version`, or `config`, a single warning per conflicting resource
 *   names the field(s) that diverge. Same name + identical definition is
 *   normal resource sharing and is not warned about. Host-capability entries
 *   (D-44) are not resources and are excluded from this grouping.
 * - (D-44 marker enforcement, advisory) a backing-service entry whose `type`
 *   names a known host capability is warned about: host capabilities require
 *   the `host:` marker so the privilege surface stays machine-extractable.
 * - Non-standard resource properties (D-46): see {@link checkResourceProperties}.
 * - Bare references in `env:` values that can never resolve (#184): see
 *   {@link checkEnvBareReferences}.
 * - References in a command slot that can never resolve (#227): see
 *   {@link checkCommandReferences}.
 * - Text after a reference's `|` that names no transform (D-32): see
 *   {@link checkUnknownTransforms}.
 * - The same env var minted by `generator: secret`/`uuid` in 2+ components
 *   (D-49): see {@link checkRepeatedEnvGenerators}.
 * - Reduced-portability build path and source reachability (D-40, D-43): see
 *   {@link checkPortability}. Suppressible via `opts.suppressPortabilityWarnings`.
 *
 * Also checks every duration-valued field against the ratified duration
 * grammar — see {@link lintDurations}.
 */
export function lintLaunch(
	launch: NormalizedLaunch,
	opts: LintOptions = {},
): string[] {
	const warnings: string[] = [...lintDurations(launch)];

	// Collect every requires/supports declaration grouped by resolved name.
	const byName = new Map<string, ResourceDecl[]>();
	for (const [componentName, component] of Object.entries(launch.components)) {
		const where = componentName === "default" ? "(top-level)" : componentName;
		for (const req of [
			...(component.requires ?? []),
			...(component.supports ?? []),
		]) {
			if (req.host) continue; // capability entry, not a resource (D-44)
			// Guarded for the same reason as the vocabulary lookup above.
			const productSpelling = Object.hasOwn(PRODUCT_SPELLINGS, req.type)
				? PRODUCT_SPELLINGS[req.type]
				: undefined;
			if (productSpelling || KNOWN_HOST_CAPABILITIES.has(req.type)) {
				const suggestion = productSpelling ?? `${req.type}: ...`;
				warnings.push(
					`${where}: "${req.type}" looks like a host capability — the host: marker is ` +
						`required on privileged entries (D-44): use \`- host: { ${suggestion} }\``,
				);
				continue;
			}
			const name = resourceName(req);
			const decls = byName.get(name) ?? [];
			decls.push({ where, req });
			byName.set(name, decls);
		}
	}

	for (const [name, decls] of [...byName.entries()].sort((a, b) =>
		a[0].localeCompare(b[0]),
	)) {
		if (decls.length < 2) continue;

		const first = decls[0]!.req;
		const conflicting = new Set<string>();
		for (const { req } of decls.slice(1)) {
			if (req.type !== first.type) conflicting.add("type");
			if ((req.version ?? "") !== (first.version ?? ""))
				conflicting.add("version");
			if (configKey(req.config) !== configKey(first.config))
				conflicting.add("config");
			if (usesKey(req.uses) !== usesKey(first.uses)) conflicting.add("uses");
		}

		if (conflicting.size > 0) {
			const fields = [...conflicting].sort().join(", ");
			const places = [...new Set(decls.map((d) => d.where))].sort().join(", ");
			warnings.push(
				`resource "${name}" is declared with divergent ${fields} across ${places}; ` +
					"entries sharing a name should share their definition (see D-24)",
			);
		}
	}

	checkResourceProperties(launch, warnings);
	checkResourceUses(launch, warnings);
	checkEnvBareReferences(launch, warnings);
	checkCommandReferences(launch, warnings);
	checkUnknownTransforms(launch, warnings);
	checkRepeatedEnvGenerators(launch, warnings);
	checkAppEndpointReferences(launch, warnings);
	checkPrimaryWithoutAppHost(launch, warnings);
	checkOperatorStorageContradiction(launch, warnings);
	checkPortability(launch, warnings, opts);

	return warnings;
}

/**
 * D-50 contradiction check: `persistent` is not applicable on a volume whose
 * content is operator-supplied — the operator's directory outlives the
 * deployment by construction, so providers ignore it there. `persistent: false`
 * beside `content: operator` therefore asserts something the marker already
 * denies. MAY-warn per D-50 rule 5; advisory only, never affects `valid`.
 */
function checkOperatorStorageContradiction(
	launch: NormalizedLaunch,
	warnings: string[],
): void {
	for (const [componentName, component] of Object.entries(launch.components)) {
		const prefix = componentName === "default" ? "" : `${componentName}.`;
		for (const [volumeName, volume] of Object.entries(
			component.storage ?? {},
		)) {
			if (volume.content === "operator" && volume.persistent === false) {
				warnings.push(
					`storage "${prefix}${volumeName}": \`persistent: false\` alongside ` +
						"`content: operator` is a contradiction — the operator's directory " +
						"outlives the deployment, and providers ignore `persistent` on an " +
						"operator-supplied volume (D-50)",
				);
			}
		}
	}
}
