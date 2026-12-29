/**
 * Expression resolver for the $ syntax in Launchfile set_env values.
 *
 * Syntax:
 *   $prop           — simple property reference
 *   $resource.prop  — cross-resource reference
 *   ${prop}         — explicit form (same as $prop, needed for embedding)
 *   ${prop:-default} — with fallback value
 *   $$              — literal $ (escape)
 *   no $            — literal string
 */

import { effectiveListener } from "./effective-listener.js";
import type { Provides } from "./types.js";
import { formatUseKey } from "./uses.js";

/** Context for resolving expressions */
export interface ResolverContext {
	/** Properties of the enclosing resource (e.g., postgres: { url, host, port }) */
	resource?: Record<string, string | number>;
	/** Named resources (e.g., { postgres: { url, host }, redis: { url } }) */
	resources?: Record<string, Record<string, string | number>>;
	/** Component properties (e.g., { backend: { url, host, port } }) */
	components?: Record<string, Record<string, string | number>>;
	/** App-wide generated secrets (e.g., { "jwt-secret": "abc123" }) */
	secrets?: Record<string, string>;
	/**
	 * Platform-injected app properties (D-33, D-35). Standard set: url, host,
	 * port, name, authority, scheme, tls. Providers may expose additional
	 * properties as platform-specific extensions. The provider populates this
	 * from its routing strategy at deploy time — see {@link deriveAppUrlProperties}
	 * for the authority/scheme/tls trio.
	 */
	app?: Record<string, string | number>;
	/**
	 * Provider-resolved storage properties (D-39) — home #3 of D-36's varying
	 * value litmus. Keyed by the volume name declared in `storage:`. Each volume
	 * exposes `path`: the filesystem path the provider actually provisioned for
	 * that volume — the declared container path under a container provider, a
	 * host directory under a native provider. The provider populates this from
	 * its storage strategy at deploy time. Reserved namespace, checked before
	 * user-named resources; unknown volume/property resolves to undefined (caller
	 * falls back to "" or `:-default`), matching `$app.*` (see {@link ResolverContext.app}).
	 */
	storage?: Record<string, Record<string, string>>;
	/**
	 * Per-endpoint publication context (D-63): the public address of every
	 * named published endpoint, keyed by the `provides` entry's `name` (D-6).
	 * The primary endpoint's entry is the same value as `$app.*`, from the
	 * same derivation. A sibling of {@link ResolverContext.app}, never nested
	 * inside it: the two-segment `$app.<prop>` branch stringifies whatever it
	 * finds, and a map under `app.endpoints` would resolve `$app.endpoints`
	 * to `"[object Object]"`. Reserved namespace, checked before user-named
	 * resources. A provider that publishes no per-endpoint address registers
	 * {@link UNPUBLISHED_APP_ENDPOINT} for each name, or nothing at all —
	 * either way the form resolves `""` (L-4).
	 */
	appEndpoints?: Record<string, AppEndpointProperties>;
	/**
	 * The use keys each resource entry declares — `db` for a bare use,
	 * `db.cache` for the named form `- db: cache` — keyed by the entry's
	 * `name ?? type`, the same key as {@link ResolverContext.resources}. A
	 * resource listed here resolves `$<resource>.<use>.<property>` and
	 * `$<resource>.<use>.<name>.<property>` strictly: the use key must be
	 * declared and the property registered under the dotted key
	 * `<use key>.<property>` in the resource's map, or resolution throws
	 * {@link UnresolvedUseError}, never `""` and never softened by a
	 * `:-default`. A resource absent from this map keeps the general rule: the
	 * path tail is one key in its map, and an unregistered tail resolves
	 * undefined — `requires: postgres` registering `host` answers
	 * `$postgres.host` with `pg-host` and `$postgres.deep.host` with `""`.
	 */
	uses?: Record<string, readonly string[]>;
}

/**
 * A `$<resource>.<use>.<property>` or `$<resource>.<use>.<name>.<property>`
 * reference that the resource's declared uses cannot answer: the use (or the
 * named use) is not declared on the entry, or the property is not one the use
 * registers. Thrown rather than resolved `""`, and not softened by a
 * `:-default` — the path is wrong, not empty. `use` is the use key the path
 * addressed: `db`, or `db.cache` for the named form.
 */
export class UnresolvedUseError extends Error {
	readonly resource: string;
	readonly use: string;
	readonly property: string;

	constructor(resource: string, use: string, property: string, declared: readonly string[]) {
		const path = `$${resource}.${use}.${property}`;
		super(
			declared.includes(use)
				? `${path} does not resolve: use "${formatUseKey(use)}" on ${resource} registers no property "${property}"`
				: `${path} does not resolve: ${resource} declares no use "${formatUseKey(use)}" (declared: ${declared.map(formatUseKey).join(", ")})`,
		);
		this.name = "UnresolvedUseError";
		this.resource = resource;
		this.use = use;
		this.property = property;
	}
}

/**
 * The properties `$app.endpoints.<name>.*` addresses (D-63): the standard
 * `$app.*` set (D-33, D-35) less `name`, which names the app rather than an
 * endpoint.
 */
export const APP_ENDPOINT_PROPERTIES = [
	"url",
	"host",
	"port",
	"scheme",
	"authority",
	"tls",
] as const;

export type AppEndpointProperty = (typeof APP_ENDPOINT_PROPERTIES)[number];

/**
 * One named published endpoint's public address (D-63), each field defined
 * per endpoint exactly as the `$app.*` entry defines it for the primary: the
 * published host-side port, never the container port; `scheme`, `tls` and
 * `url` from the effective listener (D-61 rule 2). A `tcp`/`udp` endpoint has
 * no origin, so its `url` and `scheme` are `""` and its `tls` is `"false"`.
 * Every field is `""` when the provider publishes no address for it.
 */
export interface AppEndpointProperties {
	url: string;
	host: string;
	/** Published host-side port; `""` when the provider publishes no address. */
	port: number | string;
	scheme: string;
	authority: string;
	tls: string;
}

/**
 * The answer for an endpoint the provider publishes no address for (D-63
 * rule 4): every property `""`, so the form degrades exactly as an unknown
 * `$app.*` property does (L-4).
 */
export const UNPUBLISHED_APP_ENDPOINT: Readonly<AppEndpointProperties> =
	Object.freeze({ url: "", host: "", port: "", scheme: "", authority: "", tls: "" });

/**
 * The `$app.*` address of a primary whose component is refused (D-72):
 * every field `""` — the answer D-63 rule 4 gives an endpoint the provider
 * publishes no address for — with `tls` reading `false`, as D-63 rule 3 has
 * a listener with no origin read it, so a literal on/off flag
 * (`USE_SSL: $app.tls`) still receives a boolean. One object for every
 * provider, so a refused file resolves the same `$app.*` under each (P-5).
 */
export const REFUSED_PRIMARY_ADDRESS: Readonly<AppEndpointProperties> =
	Object.freeze({ ...UNPUBLISHED_APP_ENDPOINT, tls: "false" });

/**
 * Derive the URL-shaped members of the standard `$app.*` set (D-35) from a
 * resolved public URL: `authority` (WHATWG URL `host` — hostname plus port,
 * port omitted when it's the default for the scheme), `scheme` (`http`/`https`),
 * and `tls` (the string `"true"` when https, else `"false"`).
 *
 * A provider computes `$app.url` for its routing strategy, then spreads this to
 * get the split-field tokens for free, keeping a single definition consistent
 * with the spec. An empty or unparseable URL (e.g. an app with no exposed
 * component) yields empty strings, so the tokens degrade to "" like any other
 * unresolved `$app.*` property.
 */
export function deriveAppUrlProperties(
	url: string,
): { authority: string; scheme: string; tls: string } {
	try {
		const u = new URL(url);
		return {
			authority: u.host,
			scheme: u.protocol.replace(/:$/, ""),
			tls: u.protocol === "https:" ? "true" : "false",
		};
	} catch {
		return { authority: "", scheme: "", tls: "" };
	}
}

/**
 * URL schemes for the `protocol` values that name one. `tcp`, `udp`, and `grpc`
 * describe a wire protocol without fixing a `scheme://host:port` form, so an
 * endpoint declaring one gets no `url` property rather than a guessed scheme.
 */
const ENDPOINT_URL_SCHEMES: Partial<Record<Provides["protocol"], string>> = {
	http: "http",
	https: "https",
	ws: "ws",
};

/**
 * Build the flat `<endpoint>.<property>` keys that make the documented
 * `$components.<component>.<endpoint>.<property>` form (D-6, SPEC.md
 * § Expression Syntax) resolvable, for one component's `provides` entries at
 * `host`.
 *
 * Keys are dotted, not nested: {@link ResolverContext.components} maps a
 * component to `Record<string, string | number>`, and the resolver looks the
 * whole path tail up as one key. Merge the result onto the component's record
 * alongside its primary `url`/`host`/`port`.
 *
 * Every *declared* endpoint is registered, whatever its `exposed` value: D-27
 * governs reachability from outside the host, not visibility between siblings,
 * so an internal-only named endpoint still has an in-network address. Entries
 * without a `name` contribute nothing — a name is the identity the reference
 * form uses (D-6). `url` appears only for a protocol that names a scheme.
 *
 * `protocol` and `url` read the entry's *effective* listener (D-61 rule 2):
 * with a bound certificate in `activeCertificates` they say `https`, exactly
 * as the primary `$components.<name>.url` does. The port is the declared port
 * either way. Omit `activeCertificates` on a provider that activates no
 * binding — declared and effective are then the same values.
 *
 * Providers share this so the same file answers the same way everywhere (P-5);
 * each supplies its own `host` — a compose service name, a private IP, a host
 * loopback address — and the port each endpoint is actually reachable on.
 */
export function endpointProperties(
	provides: Provides[] | undefined,
	host: string,
	activeCertificates?: ReadonlySet<string> | readonly string[],
): Record<string, string | number> {
	const props: Record<string, string | number> = {};
	for (const entry of provides ?? []) {
		if (!entry.name) continue;
		const listener = effectiveListener(entry, activeCertificates);
		props[`${entry.name}.host`] = host;
		props[`${entry.name}.port`] = listener.port;
		props[`${entry.name}.protocol`] = listener.protocol;
		const scheme = ENDPOINT_URL_SCHEMES[listener.protocol];
		if (scheme) props[`${entry.name}.url`] = `${scheme}://${host}:${listener.port}`;
	}
	return props;
}

/** One reference inside an expression, however it is spelled. */
export interface ParsedReference {
	path: string[];
	fallback?: string;
	transforms?: string[];
	/**
	 * The text from the first `|` on, present only when it names something other
	 * than a defined transform (D-32): `|wc`, or the bare `||` of a shell
	 * operator written against the reference. The resolver drops this text.
	 */
	unknownTransform?: string;
}

/** Result of parsing a set_env value */
export type ParsedExpression =
	| { kind: "literal"; value: string }
	| ({ kind: "reference" } & ParsedReference)
	| { kind: "template"; parts: Array<TemplatePart> };

export type TemplatePart =
	| { kind: "text"; value: string }
	| ({ kind: "ref" } & ParsedReference);

/**
 * Determine if a set_env value contains any $ references.
 */
export function isExpression(value: string): boolean {
	for (let i = 0; i < value.length; i++) {
		if (value[i] === "$") {
			if (i + 1 < value.length && value[i + 1] === "$") {
				i++; // skip escaped $$
				continue;
			}
			return true;
		}
	}
	return false;
}

/**
 * The reference body after a leading `$`: a letter, then any mix of letters,
 * digits, `_`, `.`, `[`, `]`, `|` and `-`.
 *
 * One grammar serves all three positions — whole value (`$secrets.api-key`),
 * braced (`${secrets.api-key}`) and embedded mid-string (`cli --key
 * $secrets.api-key`). A name that resolves in one position resolves in every
 * position; a narrower embedded class would truncate a hyphenated name at the
 * hyphen and re-emit the remainder as literal text.
 */
const REF_BODY = "[a-zA-Z][a-zA-Z0-9_.\\[\\]|-]*";
/** Entire value is one bare reference: `$secrets.api-key` */
const WHOLE_VALUE_REF = new RegExp(`^\\$(${REF_BODY})$`);
/** Entire value is one braced reference: `${port:-5432}` */
const WHOLE_VALUE_BRACED_REF = new RegExp(`^\\$\\{(${REF_BODY})(?::([^}]*))?\\}$`);
/** A bare reference at the head of the remaining template text */
const EMBEDDED_REF = new RegExp(`^\\$(${REF_BODY})`);

/**
 * Parse a set_env value into a structured expression.
 *
 * Examples:
 *   "$url"                    → reference ["url"]
 *   "$postgres.host"          → reference ["postgres", "host"]
 *   "$components.backend.url" → reference ["components", "backend", "url"]
 *   "${host}:${port}"         → template with two refs
 *   "${port:-5432}"           → reference ["port"] with fallback "5432"
 *   "postgresql"              → literal "postgresql"
 *   "$$HOME"                  → literal "$HOME"
 */
export function parseExpression(value: string): ParsedExpression {
	if (!isExpression(value)) {
		// No $ references — treat as literal (but unescape $$)
		return { kind: "literal", value: value.replace(/\$\$/g, "$") };
	}

	// Check if this is a simple $prop (entire value is one reference)
	// Allows pipe transforms: $prop|base64
	const simpleMatch = WHOLE_VALUE_REF.exec(value);
	if (simpleMatch) {
		return { kind: "reference", ...splitTransforms(simpleMatch[1]!) };
	}

	// Check if entire string is a single ${prop} or ${prop:-default}
	// Allows pipe transforms: ${prop|base64:-fallback}
	const bracedSimple = WHOLE_VALUE_BRACED_REF.exec(value);
	if (bracedSimple) {
		// The default separator is ":-" so strip the leading "-"
		const rawDefault = bracedSimple[2];
		const fallback = rawDefault !== undefined && rawDefault.startsWith("-")
			? rawDefault.slice(1)
			: rawDefault;
		return { kind: "reference", ...splitTransforms(bracedSimple[1]!), fallback };
	}

	// Complex template — contains ${...} or $prop embedded in a string
	return parseTemplate(value);
}

/**
 * Parse a complex template string with mixed text and expressions. Each
 * reference is also appended to `references` with its source text.
 */
function parseTemplate(
	value: string,
	references: WrittenReference[] = [],
): ParsedExpression {
	const parts: TemplatePart[] = [];
	const addReference = (written: string, ref: ParsedReference): void => {
		parts.push({ kind: "ref", ...ref });
		references.push({ ...ref, written });
	};
	let remaining = value;
	let textBuffer = "";

	while (remaining.length > 0) {
		// Check for $$ escape
		if (remaining.startsWith("$$")) {
			textBuffer += "$";
			remaining = remaining.slice(2);
			continue;
		}

		// Check for ${...} braced expression
		if (remaining.startsWith("${")) {
			if (textBuffer) {
				parts.push({ kind: "text", value: textBuffer });
				textBuffer = "";
			}

			const closeIdx = remaining.indexOf("}", 2);
			if (closeIdx === -1) {
				textBuffer += remaining;
				remaining = "";
				continue;
			}

			const inner = remaining.slice(2, closeIdx);
			const defaultSep = inner.indexOf(":-");
			addReference(
				remaining.slice(0, closeIdx + 1),
				defaultSep === -1
					? splitTransforms(inner)
					: {
							...splitTransforms(inner.slice(0, defaultSep)),
							fallback: inner.slice(defaultSep + 2),
						},
			);
			remaining = remaining.slice(closeIdx + 1);
			continue;
		}

		// Check for bare $prop in a template context
		if (remaining.startsWith("$") && remaining.length > 1 && /[a-zA-Z]/.test(remaining[1]!)) {
			if (textBuffer) {
				parts.push({ kind: "text", value: textBuffer });
				textBuffer = "";
			}
			const bareMatch = EMBEDDED_REF.exec(remaining);
			if (bareMatch) {
				addReference(bareMatch[0], splitTransforms(bareMatch[1]!));
				remaining = remaining.slice(bareMatch[0].length);
				continue;
			}
		}

		textBuffer += remaining[0];
		remaining = remaining.slice(1);
	}

	if (textBuffer) {
		parts.push({ kind: "text", value: textBuffer });
	}

	// Simplify: single ref part → reference
	if (parts.length === 1 && parts[0]!.kind === "ref") {
		return { ...parts[0]!, kind: "reference" };
	}

	return { kind: "template", parts };
}

/** The transforms D-32 defines. Any other name after `|` leaves the value unchanged. */
export const TRANSFORMS: ReadonlySet<string> = new Set(["base64", "hex"]);

/** Split pipe transforms from a reference string: "secrets.key|base64" → { path, transforms: ["base64"] } */
function splitTransforms(ref: string): ParsedReference {
	const pipeIdx = ref.indexOf("|");
	if (pipeIdx === -1) return { path: parseDotPath(ref) };
	const names = ref.slice(pipeIdx + 1).split("|");
	const transforms = names.filter(Boolean);
	return {
		path: parseDotPath(ref.slice(0, pipeIdx)),
		...(transforms.length > 0 && { transforms }),
		...(names.some((name) => !TRANSFORMS.has(name)) && {
			unknownTransform: ref.slice(pipeIdx),
		}),
	};
}

/** A parsed reference with the text it was written as: `$app.url|wc`, `${port:-5432}`. */
export interface WrittenReference extends ParsedReference {
	written: string;
}

/** Every reference in a value, in order, whatever the value's shape. */
export function parseReferences(value: string): WrittenReference[] {
	const references: WrittenReference[] = [];
	parseTemplate(value, references);
	return references;
}

/**
 * Parse a dot-separated path into segments.
 * Handles bracket notation: "components.backend.instances[0].host"
 */
export function parseDotPath(path: string): string[] {
	const segments: string[] = [];
	let current = "";

	for (let i = 0; i < path.length; i++) {
		const ch = path[i]!;
		if (ch === ".") {
			if (current) segments.push(current);
			current = "";
		} else if (ch === "[") {
			if (current) segments.push(current);
			current = "";
			const closeIdx = path.indexOf("]", i);
			if (closeIdx !== -1) {
				segments.push(path.slice(i + 1, closeIdx));
				i = closeIdx;
			}
		} else {
			current += ch;
		}
	}
	if (current) segments.push(current);

	// Security: cap path depth to prevent abuse via deeply nested expressions
	if (segments.length > 10) {
		throw new Error(`Expression path exceeds maximum of 10 segments: "${path}"`);
	}

	return segments;
}

/**
 * Resolve an expression against a context, returning the final string value.
 *
 * Resolution order for a path:
 * 1. Starts with "app" → platform-injected app property (reserved namespace, D-33);
 *    "app.endpoints.<name>.<prop>" → per-endpoint publication context (D-63)
 * 2. Starts with "secrets" → app-wide secret lookup
 * 3. Starts with "components" → component lookup
 * 4. Starts with "storage" → provider-resolved storage property (reserved namespace, D-39)
 * 5. Single segment → enclosing resource property
 * 6. Multi-segment → first segment is resource name, rest is property. For a
 *    resource whose entry declares `uses`, a three-or-more-segment path is
 *    `<resource>.<use>.<property>` — or `<resource>.<use>.<name>.<property>`
 *    where the entry names the use — and resolves from the use's registered
 *    properties or throws — no fallback (see {@link ResolverContext.uses}).
 */
export function resolveExpression(
	value: string,
	context: ResolverContext,
): string {
	const parsed = parseExpression(value);

	if (parsed.kind === "literal") {
		return parsed.value;
	}

	if (parsed.kind === "reference") {
		const resolved = resolvePath(parsed.path, context) ?? parsed.fallback ?? "";
		return applyTransforms(resolved, parsed.transforms);
	}

	return parsed.parts
		.map((part) => {
			if (part.kind === "text") return part.value;
			const resolved = resolvePath(part.path, context) ?? part.fallback ?? "";
			return applyTransforms(resolved, part.transforms);
		})
		.join("");
}

/** One thing a provider reports about a command it resolved (PROVIDERS.md §10 item 8). */
export interface CommandReferenceIssue {
	/**
	 * `unresolved`: the reference names no value in the context, so its fallback
	 * or `""` took its place. `unknown-transform`: the text after `|` names no
	 * defined transform and was dropped, which is what a shell pipe written
	 * against a bare reference looks like.
	 */
	kind: "unresolved" | "unknown-transform";
	/** The reference as written: `$HOME`, `${PORT:-8080}`, `$app.url|wc`. */
	reference: string;
	/** The dropped text, from its `|`. Present on `unknown-transform` only. */
	dropped?: string;
}

/** A command string ready for the shell, and what to report about it. */
export interface ResolvedCommand {
	command: string;
	issues: CommandReferenceIssue[];
}

/**
 * Resolve a command slot: any `commands.*` value, or `health.command` (D-next).
 *
 * The string resolves as {@link resolveExpression} resolves it, so a provider
 * that uses this for every slot gives the shell the same text on each. A
 * command has no enclosing resource, so `context.resource` is ignored and a
 * single-segment `$NAME` never resolves; a shell variable is written `$$NAME`.
 *
 * A reference that falls back to its `:-default` is still an issue: in a
 * command, `${PORT:-8080}` is almost always a shell default that needed `$$`.
 *
 * `command` carries live credentials wherever the string names a secret. A
 * provider redacts it before it leaves the process (D-71).
 */
export function resolveCommand(
	command: string,
	context: ResolverContext,
): ResolvedCommand {
	const slotContext: ResolverContext = { ...context, resource: undefined };
	const issues: CommandReferenceIssue[] = [];
	for (const ref of parseReferences(command)) {
		const reference = ref.written;
		if (resolvePath(ref.path, slotContext) === undefined) {
			issues.push({ kind: "unresolved", reference });
		}
		if (ref.unknownTransform !== undefined) {
			issues.push({
				kind: "unknown-transform",
				reference,
				dropped: ref.unknownTransform,
			});
		}
	}
	return { command: resolveExpression(command, slotContext), issues };
}

/**
 * Read one own property of a context record.
 *
 * Every record in a {@link ResolverContext} is a plain object built by a caller
 * (a provider, the CLI, a downstream consumer), so it inherits
 * `Object.prototype`. A bare index would hand back `constructor`, `toString`,
 * `valueOf` and friends as if the app had declared them, instead of degrading
 * to undefined and letting the caller's empty-string fallback fire (D-33,
 * D-39, L-4). The guard has to live at the read site: the contexts are not
 * ours to give a null prototype.
 *
 * A key that is present with an `undefined` value still yields `undefined`, so
 * the `??` fallbacks below behave exactly as a bare index did.
 */
function own<T>(record: Record<string, T>, key: string): T | undefined {
	return Object.hasOwn(record, key) ? record[key] : undefined;
}

/** Look up a property path in the resolver context */
function resolvePath(
	path: string[],
	context: ResolverContext,
): string | undefined {
	if (path.length === 0) return undefined;

	const first = path[0]!;

	// app.prop → platform-injected app property (reserved namespace, D-33).
	// Checked first so a user-named resource cannot shadow it. Unknown
	// properties resolve to undefined (caller falls back to "" or `:-default`).
	if (first === "app" && path.length === 2 && context.app) {
		const propName = path[1]!;
		const val = own(context.app, propName);
		if (val !== undefined) return String(val);
		return undefined;
	}

	// app.endpoints.<name>.<prop> → per-endpoint publication context (D-63).
	// Reserved with the rest of `$app.*`, so it is checked before any
	// user-named resource. Only the four-segment form addresses a value: the
	// two-segment `$app.endpoints` falls to the branch above (no `endpoints`
	// key lives in `context.app`), and every other length, an unknown name,
	// and an unknown property resolve to undefined — "" or `:-default` at the
	// caller (L-4). `validate` warns on those forms; the resolver stays silent.
	if (first === "app" && path[1] === "endpoints") {
		if (path.length !== 4 || !context.appEndpoints) return undefined;
		const name = path[2]!;
		if (!Object.hasOwn(context.appEndpoints, name)) return undefined;
		const prop = path[3]!;
		if (!(APP_ENDPOINT_PROPERTIES as readonly string[]).includes(prop)) {
			return undefined;
		}
		return String(context.appEndpoints[name]![prop as AppEndpointProperty]);
	}

	// secrets.name → app-wide generated secret
	if (first === "secrets" && path.length === 2 && context.secrets) {
		const secretName = path[1]!;
		const val = own(context.secrets, secretName);
		if (val !== undefined) return String(val);
	}

	// components.name.prop and components.name.endpoint.prop (D-6). The provider
	// registers one flat record per component whose keys are either a bare
	// property (`url`) or a dotted `<endpoint>.<property>` pair, so the whole
	// tail of the path is a single key. An unnamed key resolves to undefined —
	// the caller degrades to "" or a `:-default` (L-4). There is deliberately no
	// last-segment fallback: it made an unregistered endpoint answer with the
	// primary endpoint's value, so a sibling wired itself to a live, plausible,
	// wrong port with nothing reported.
	if (first === "components" && path.length >= 3 && context.components) {
		const componentName = path[1]!;
		const component = own(context.components, componentName);
		if (!component) return undefined;
		const propKey = path.slice(2).join(".");
		const val = own(component, propKey);
		return val !== undefined ? String(val) : undefined;
	}

	// storage.name.prop → provider-resolved storage property (reserved namespace,
	// D-39). Checked before user-named resources so a volume (or resource) named
	// "storage" cannot shadow it. Unknown volume or property resolves to undefined
	// (caller falls back to "" or `:-default`), matching $app.* and L-4.
	if (first === "storage" && path.length === 3 && context.storage) {
		const volume = own(context.storage, path[1]!);
		if (!volume) return undefined;
		const val = own(volume, path[2]!);
		return val !== undefined ? String(val) : undefined;
	}

	// Single segment → enclosing resource
	if (path.length === 1 && context.resource) {
		const val = own(context.resource, first);
		if (val !== undefined) return String(val);
	}

	// <resource>.<use>.<property> on an entry that declares `uses`: strict.
	// Each covered use registers its properties under the dotted key
	// `<use key>.<property>` — `db.url`, or `db.cache.url` for a named use —
	// nothing else answers, and a miss throws rather than falling through to
	// the general lookup below, where a wrong use path resolves "" and a
	// `:-default` would hide it (D-65 rule 2). The named form is recognised by its
	// declared key (`db.cache`), so on an entry that names its `db` uses the
	// bare `$redis.db.url` is a miss — there is no unnamed database to mean —
	// and on an entry with a bare `db` the fourth segment is a property path.
	if (path.length >= 3 && context.uses) {
		const declared = own(context.uses, first);
		if (declared) {
			const token = path[1]!;
			const namedKey = path.length >= 4 ? `${token}.${path[2]!}` : undefined;
			const tokenIsNamed = declared.some((key) => key.startsWith(`${token}.`));
			const use =
				namedKey !== undefined && (declared.includes(namedKey) || tokenIsNamed)
					? namedKey
					: token;
			const property = path.slice(use === namedKey ? 3 : 2).join(".");
			const resource = context.resources
				? own(context.resources, first)
				: undefined;
			const val =
				declared.includes(use) && resource
					? own(resource, `${use}.${property}`)
					: undefined;
			if (val === undefined) {
				throw new UnresolvedUseError(first, use, property, declared);
			}
			return String(val);
		}
	}

	// Multi-segment → named resource. The tail of the path is one key in the
	// resource's map: `$postgres.host` reads `host`, `$redis.db.url` reads the
	// registered dotted key `db.url`. There is no last-segment fallback (L-1):
	// an unregistered tail such as `$postgres.deep.host` is not answered here
	// with the `host` it happens to end in; unless the branch below matches it
	// literally it resolves undefined — "" or a `:-default` at the caller (L-4).
	if (path.length >= 2 && context.resources) {
		const resource = own(context.resources, first);
		if (resource) {
			const val = own(resource, path.slice(1).join("."));
			if (val !== undefined) return String(val);
		}
	}

	// Enclosing resource with the whole path as one dotted key (L-1 step 8).
	// A literal-key match only — it never substitutes a different property for
	// a path the resource does not register.
	if (context.resource) {
		const fullKey = path.join(".");
		const val = own(context.resource, fullKey);
		if (val !== undefined) return String(val);
	}

	return undefined;
}

/** Apply pipe transforms to a resolved value */
function applyTransforms(value: string, transforms?: string[]): string {
	if (!transforms || transforms.length === 0) return value;
	let result = value;
	for (const transform of transforms) {
		result = applyTransform(result, transform);
	}
	return result;
}

/** Apply a single named transform to a string value */
function applyTransform(value: string, transform: string): string {
	switch (transform) {
		case "base64": {
			// If value looks like hex (even-length, all hex chars), decode as hex bytes first
			if (/^[0-9a-fA-F]+$/.test(value) && value.length % 2 === 0) {
				const bytes = new Uint8Array(
					value.match(/.{1,2}/g)?.map((byte) => parseInt(byte, 16)) ?? [],
				);
				return btoa(String.fromCharCode(...bytes));
			}
			// Otherwise base64-encode the raw string
			return btoa(value);
		}
		case "hex":
			return value;
		default:
			return value;
	}
}
