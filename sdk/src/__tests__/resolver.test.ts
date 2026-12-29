import { describe, it, expect } from "vitest";
import {
	parseExpression,
	resolveCommand,
	resolveExpression,
	parseDotPath,
	isExpression,
	deriveAppUrlProperties,
	UnresolvedUseError,
	endpointProperties,
} from "../resolver.js";

/*---
req: REQ-410
type: unit
status: implemented
area: launch-spec
summary: Detects $-prefixed expression strings in Launchfile values
rationale: |
  Expression detection gates the resolver pipeline — only values containing
  $references need parsing and resolution. Must distinguish real refs ($prop)
  from escaped literals ($$).
acceptance:
  - Returns true for $prop and ${prop} syntax
  - Returns false for plain literals and numbers
  - Returns false for $$ (escaped dollar)
  - Returns true for mixed $$ and $ strings
tags: [launch-spec, resolver]
source:
  type: implementation
  ref: implementation-discovery
changed:
  - date: 2026-03-28
    note: Backfilled by surface backfill
---*/
describe("isExpression", () => {
	it("returns true for $prop", () => {
		expect(isExpression("$url")).toBe(true);
	});

	it("returns true for ${prop}", () => {
		expect(isExpression("${url}")).toBe(true);
	});

	it("returns false for literals", () => {
		expect(isExpression("postgresql")).toBe(false);
		expect(isExpression("1")).toBe(false);
		expect(isExpression("")).toBe(false);
	});

	// UC-17: $$ is not an expression
	it("returns false for $$ (escaped dollar)", () => {
		expect(isExpression("$$HOME")).toBe(false);
	});

	it("returns true for mixed $$ and $", () => {
		expect(isExpression("$$HOME/$path")).toBe(true);
	});
});

/*---
req: REQ-411
type: unit
status: implemented
area: launch-spec
summary: Parses dot-separated property paths for cross-component references
rationale: |
  Dot paths like $components.backend.url let apps reference each other's
  endpoints. The parser must handle simple props, dotted paths, component
  paths, named endpoints, and bracket notation.
acceptance:
  - Parses simple property, dotted path, component path, named endpoint path
  - Parses bracket notation
tags: [launch-spec, resolver]
source:
  type: implementation
  ref: implementation-discovery
changed:
  - date: 2026-03-28
    note: Backfilled by surface backfill
---*/
describe("parseDotPath", () => {
	it("parses simple property", () => {
		expect(parseDotPath("url")).toEqual(["url"]);
	});

	it("parses dotted path", () => {
		expect(parseDotPath("postgres.host")).toEqual(["postgres", "host"]);
	});

	it("parses component path", () => {
		expect(parseDotPath("components.backend.url")).toEqual(["components", "backend", "url"]);
	});

	// UC-10: Named endpoint path
	it("parses named endpoint path", () => {
		expect(parseDotPath("components.backend.metrics.url")).toEqual([
			"components", "backend", "metrics", "url",
		]);
	});

	// Bracket notation for instances
	it("parses bracket notation", () => {
		expect(parseDotPath("components.backend.instances[0].host")).toEqual([
			"components", "backend", "instances", "0", "host",
		]);
	});
});

/*---
req: REQ-412
type: unit
status: implemented
area: launch-spec
summary: Parses $-expressions into typed AST nodes (reference, literal, template)
rationale: |
  Expression parsing is the core of Launchfile's variable system. It turns
  strings like "postgresql://$user:$password@$postgres.host:${port:-5432}/$name"
  into structured ASTs that the resolver can evaluate against a deployment context.
acceptance:
  - Parses $url and $postgres.host as references
  - Parses $components.backend.url as component reference
  - Parses ${port:-5432} with fallback
  - Parses literals (no $) and numbers
  - Parses $$ as literal $
  - Parses composed templates with multiple refs
  - Simplifies single-ref templates to plain references
tags: [launch-spec, resolver, core]
source:
  type: implementation
  ref: implementation-discovery
changed:
  - date: 2026-03-28
    note: Backfilled by surface backfill
---*/
describe("parseExpression", () => {
	// UC-2: Simple property reference
	it("parses $url as reference", () => {
		const result = parseExpression("$url");
		expect(result).toEqual({ kind: "reference", path: ["url"] });
	});

	// UC-9: Cross-resource reference
	it("parses $postgres.host as reference", () => {
		const result = parseExpression("$postgres.host");
		expect(result).toEqual({ kind: "reference", path: ["postgres", "host"] });
	});

	// Cross-component reference
	it("parses $components.backend.url", () => {
		const result = parseExpression("$components.backend.url");
		expect(result).toEqual({
			kind: "reference",
			path: ["components", "backend", "url"],
		});
	});

	// UC-6: Defaults
	it("parses ${port:-5432} with fallback", () => {
		const result = parseExpression("${port:-5432}");
		expect(result).toEqual({
			kind: "reference",
			path: ["port"],
			fallback: "5432",
		});
	});

	// UC-4: Literal values
	it("parses literal string (no $)", () => {
		const result = parseExpression("postgresql");
		expect(result).toEqual({ kind: "literal", value: "postgresql" });
	});

	it("parses literal number string", () => {
		const result = parseExpression("1");
		expect(result).toEqual({ kind: "literal", value: "1" });
	});

	// UC-17: Dollar escape
	it("parses $$ as literal $", () => {
		const result = parseExpression("$$HOME");
		expect(result).toEqual({ kind: "literal", value: "$HOME" });
	});

	// UC-5: Composed template
	it("parses composed template", () => {
		const result = parseExpression("jdbc:postgresql://${host}:${port}/${name}");
		expect(result.kind).toBe("template");
		if (result.kind === "template") {
			expect(result.parts).toEqual([
				{ kind: "text", value: "jdbc:postgresql://" },
				{ kind: "ref", path: ["host"] },
				{ kind: "text", value: ":" },
				{ kind: "ref", path: ["port"] },
				{ kind: "text", value: "/" },
				{ kind: "ref", path: ["name"] },
			]);
		}
	});

	// Template with defaults
	it("parses template with defaults", () => {
		const result = parseExpression("${host:-localhost}:${port:-5432}");
		expect(result.kind).toBe("template");
		if (result.kind === "template") {
			expect(result.parts[0]).toEqual({ kind: "ref", path: ["host"], fallback: "localhost" });
			expect(result.parts[1]).toEqual({ kind: "text", value: ":" });
			expect(result.parts[2]).toEqual({ kind: "ref", path: ["port"], fallback: "5432" });
		}
	});

	// Template with $$ escape
	it("parses template with $$ escape", () => {
		const result = parseExpression("$$HOME/${name}");
		expect(result.kind).toBe("template");
		if (result.kind === "template") {
			expect(result.parts[0]).toEqual({ kind: "text", value: "$HOME/" });
			expect(result.parts[1]).toEqual({ kind: "ref", path: ["name"] });
		}
	});

	// Simple ${prop} without braces needed
	it("simplifies single-ref template to reference", () => {
		const result = parseExpression("${url}");
		expect(result).toEqual({ kind: "reference", path: ["url"] });
	});
});

/*---
req: REQ-413
type: unit
status: implemented
area: launch-spec
summary: Resolves parsed expressions against a deployment context
rationale: |
  Resolution is where Launchfile expressions become concrete values —
  $postgres.host becomes "postgres", $components.backend.url becomes
  "http://backend:3000". This powers the env var wiring that connects
  apps to their services and each other.
acceptance:
  - Resolves $url, $host, $port from enclosing resource
  - Resolves $postgres.host and $redis.url from services
  - Resolves $components.backend.url and named endpoints
  - Resolves composed templates with multiple refs
  - Uses fallback when property missing, ignores fallback when present
  - Resolves $$ to literal $
  - Resolves $secrets references
  - Returns empty string for missing properties
tags: [launch-spec, resolver, core]
source:
  type: implementation
  ref: implementation-discovery
changed:
  - date: 2026-03-28
    note: Backfilled by surface backfill
---*/
describe("resolveExpression", () => {
	const context = {
		resource: {
			url: "postgresql://user:pass@db:5432/myapp",
			host: "db",
			port: 5432,
			user: "myuser",
			password: "secret",
			name: "myapp",
		},
		resources: {
			postgres: {
				url: "postgresql://user:pass@db:5432/myapp",
				host: "db",
				port: 5432,
			},
			redis: {
				url: "redis://redis:6379/0",
				host: "redis",
				port: 6379,
			},
		},
		components: {
			backend: {
				url: "http://backend:3000",
				host: "backend",
				port: 3000,
				"metrics.url": "http://backend:9090",
			},
		},
	};

	// UC-2: Simple property
	it("resolves $url from enclosing resource", () => {
		expect(resolveExpression("$url", context)).toBe("postgresql://user:pass@db:5432/myapp");
	});

	// UC-3: Individual properties
	it("resolves $host from enclosing resource", () => {
		expect(resolveExpression("$host", context)).toBe("db");
	});

	it("resolves $port from enclosing resource (stringified)", () => {
		expect(resolveExpression("$port", context)).toBe("5432");
	});

	// UC-4: Literal
	it("returns literal string as-is", () => {
		expect(resolveExpression("postgresql", context)).toBe("postgresql");
	});

	// Cross-resource
	it("resolves $postgres.host", () => {
		expect(resolveExpression("$postgres.host", context)).toBe("db");
	});

	it("resolves $redis.url", () => {
		expect(resolveExpression("$redis.url", context)).toBe("redis://redis:6379/0");
	});

	// UC-9: Cross-component
	it("resolves $components.backend.url", () => {
		expect(resolveExpression("$components.backend.url", context)).toBe("http://backend:3000");
	});

	// UC-10: Named endpoint
	it("resolves $components.backend.metrics.url", () => {
		expect(resolveExpression("$components.backend.metrics.url", context)).toBe("http://backend:9090");
	});

	// UC-5: Composition
	it("resolves composed template", () => {
		expect(resolveExpression("jdbc:postgresql://${host}:${port}/${name}", context))
			.toBe("jdbc:postgresql://db:5432/myapp");
	});

	// UC-6: Default fallback
	it("uses fallback when property missing", () => {
		const emptyCtx = { resource: {} };
		expect(resolveExpression("${port:-5432}", emptyCtx)).toBe("5432");
	});

	it("uses property when available (ignores fallback)", () => {
		expect(resolveExpression("${port:-5432}", context)).toBe("5432");
	});

	// UC-17: Dollar escape
	it("resolves $$ to literal $", () => {
		expect(resolveExpression("$$HOME/bin", context)).toBe("$HOME/bin");
	});

	// Secrets namespace
	it("resolves $secrets.name from context", () => {
		const ctx = { secrets: { "jwt-secret": "abc123", "api-key": "xyz789" } };
		expect(resolveExpression("$secrets.jwt-secret", ctx)).toBe("abc123");
		expect(resolveExpression("$secrets.api-key", ctx)).toBe("xyz789");
	});

	it("resolves secrets in templates", () => {
		const ctx = { secrets: { token: "mytoken" } };
		expect(resolveExpression("Bearer ${secrets.token}", ctx)).toBe("Bearer mytoken");
	});

	it("returns empty for missing secret", () => {
		const ctx = { secrets: { token: "mytoken" } };
		expect(resolveExpression("$secrets.missing", ctx)).toBe("");
	});

	// D-32: Pipe transforms
	it("resolves $secrets.key|hex as the raw hex value", () => {
		const ctx = { secrets: { key: "deadbeef" } };
		expect(resolveExpression("$secrets.key|hex", ctx)).toBe("deadbeef");
	});

	it("resolves $secrets.key|base64 as base64-encoded bytes", () => {
		// "deadbeef" hex = bytes [0xde, 0xad, 0xbe, 0xef] = base64 "3q2+7w=="
		const ctx = { secrets: { key: "deadbeef" } };
		expect(resolveExpression("$secrets.key|base64", ctx)).toBe("3q2+7w==");
	});

	it("composes base64 with literal prefix (Laravel APP_KEY pattern)", () => {
		const ctx = { secrets: { "app-key": "deadbeef" } };
		expect(resolveExpression("base64:${secrets.app-key|base64}", ctx)).toBe("base64:3q2+7w==");
	});

	it("returns raw value for unknown transform", () => {
		const ctx = { secrets: { key: "deadbeef" } };
		expect(resolveExpression("$secrets.key|unknown", ctx)).toBe("deadbeef");
	});

	it("applies transforms to non-secret references", () => {
		const ctx = { resource: { host: "db.example.com" } };
		expect(resolveExpression("$host|base64", ctx)).toBe(btoa("db.example.com"));
	});

	it("parses pipe transforms in braced expressions", () => {
		const result = parseExpression("${secrets.key|base64}");
		expect(result).toEqual({
			kind: "reference",
			path: ["secrets", "key"],
			transforms: ["base64"],
		});
	});

	// Missing property with no fallback
	it("returns empty string for missing property", () => {
		const emptyCtx = { resource: {} };
		expect(resolveExpression("$url", emptyCtx)).toBe("");
	});
});

/*---
req: REQ-414
type: unit
status: implemented
area: launch-spec
summary: Resolves $app.* platform-injected app property references (D-33)
rationale: |
  $app.* is a reserved namespace for platform-injected properties of the
  deployed app itself: $app.url, $app.host, $app.port, $app.name. The
  provider's routing strategy populates these at deploy time so a Launchfile
  can reference its own public URL without hardcoding environment-specific
  values. The reserved 'app' prefix is checked first in resolution order so
  it cannot be shadowed by a user-named resource.
acceptance:
  - Resolves $app.url, $app.host, $app.port, $app.name from context.app
  - Stringifies numeric values like $app.port
  - Handles braced form ${app.url} and composed templates
  - Honors :- fallback when context.app is missing the property
  - Returns empty string when context.app is absent entirely
  - Reserved 'app' prefix wins over a user-named resource of the same name
  - Pipe transforms (e.g. |base64) compose with $app.* references
tags: [launch-spec, resolver, app-prefix]
---*/
describe("resolveExpression — $app.* prefix (D-33)", () => {
	const appContext = {
		app: {
			url: "https://my-app.example.com",
			host: "my-app.example.com",
			port: 10001,
			name: "my-app",
		},
	};

	it("resolves $app.url", () => {
		expect(resolveExpression("$app.url", appContext)).toBe("https://my-app.example.com");
	});

	it("resolves $app.host", () => {
		expect(resolveExpression("$app.host", appContext)).toBe("my-app.example.com");
	});

	it("resolves $app.port (stringified)", () => {
		expect(resolveExpression("$app.port", appContext)).toBe("10001");
	});

	it("resolves $app.name", () => {
		expect(resolveExpression("$app.name", appContext)).toBe("my-app");
	});

	it("resolves braced ${app.url}", () => {
		expect(resolveExpression("${app.url}", appContext)).toBe("https://my-app.example.com");
	});

	it("composes $app.url in templates with literal text", () => {
		expect(resolveExpression("${app.url}/oauth/callback", appContext))
			.toBe("https://my-app.example.com/oauth/callback");
	});

	it("uses fallback when context.app lacks the property", () => {
		const ctx = { app: { url: "https://my-app.example.com" } };
		expect(resolveExpression("${app.region:-us-east-1}", ctx)).toBe("us-east-1");
	});

	it("returns empty string when context.app is absent", () => {
		expect(resolveExpression("$app.url", {})).toBe("");
	});

	it("returns empty string for unknown $app.* property", () => {
		expect(resolveExpression("$app.region", appContext)).toBe("");
	});

	// Reserved-namespace check: a user-named resource called "app" must not
	// shadow $app.* — the reserved prefix wins because it is checked first.
	it("reserved $app.* is not shadowed by a user-named resource called 'app'", () => {
		const ctx = {
			app: { url: "https://my-app.example.com" },
			resources: {
				app: { url: "postgresql://user@db:5432/app" },
			},
		};
		expect(resolveExpression("$app.url", ctx)).toBe("https://my-app.example.com");
	});

	// D-32 + D-33: pipe transforms compose with $app.* references
	it("supports pipe transforms on $app.* references", () => {
		expect(resolveExpression("$app.host|base64", appContext)).toBe(btoa("my-app.example.com"));
	});

	// AppContext alongside other context types — verify no cross-talk
	it("resolves $app.* without disturbing other context lookups", () => {
		const ctx = {
			app: { url: "https://my-app.example.com" },
			resource: { host: "db", port: 5432 },
			secrets: { token: "abc123" },
		};
		expect(resolveExpression("$app.url", ctx)).toBe("https://my-app.example.com");
		expect(resolveExpression("$host", ctx)).toBe("db");
		expect(resolveExpression("$secrets.token", ctx)).toBe("abc123");
	});
});

/*--- test-spec
title: $storage.<name>.path resolves the provider-supplied volume path (D-39)
covers:
  - $storage.<name>.path resolves against the provider storage map
  - braced and templated (append-suffix) forms compose
  - unknown volume / property and absent storage map degrade to ""
  - reserved namespace is not shadowed by a user-named resource called "storage"
tags: [launch-spec, resolver, storage-prefix, d-39]
---*/
describe("resolveExpression — $storage.* prefix (D-39)", () => {
	const storageContext = {
		storage: {
			cache: { path: "/data/cache" },
			data: { path: "/srv/app/data" },
		},
	};

	it("resolves $storage.<name>.path", () => {
		expect(resolveExpression("$storage.cache.path", storageContext)).toBe("/data/cache");
	});

	it("resolves braced ${storage.<name>.path}", () => {
		expect(resolveExpression("${storage.cache.path}", storageContext)).toBe("/data/cache");
	});

	it("composes ${storage.<name>.path} with an appended suffix (the mailpit case)", () => {
		expect(resolveExpression("${storage.data.path}/mailpit.db", storageContext))
			.toBe("/srv/app/data/mailpit.db");
	});

	it("returns empty string when context.storage is absent", () => {
		expect(resolveExpression("$storage.cache.path", {})).toBe("");
	});

	it("returns empty string for an unknown volume name", () => {
		expect(resolveExpression("$storage.nope.path", storageContext)).toBe("");
	});

	it("returns empty string for an unknown property on a known volume", () => {
		expect(resolveExpression("$storage.cache.size", storageContext)).toBe("");
	});

	it("uses fallback when the volume is unknown", () => {
		expect(resolveExpression("${storage.nope.path:-/tmp/fallback}", storageContext))
			.toBe("/tmp/fallback");
	});

	// Reserved-namespace check: a user-named resource called "storage" must not
	// shadow $storage.* — the reserved prefix wins because it is checked first.
	it("reserved $storage.* is not shadowed by a user-named resource called 'storage'", () => {
		const ctx = {
			storage: { cache: { path: "/data/cache" } },
			resources: {
				storage: { path: "postgresql://user@db:5432/storage" },
			},
		};
		expect(resolveExpression("$storage.cache.path", ctx)).toBe("/data/cache");
	});

	it("resolves $storage.* without disturbing other context lookups", () => {
		const ctx = {
			storage: { cache: { path: "/data/cache" } },
			app: { url: "https://my-app.example.com" },
			resource: { host: "db", port: 5432 },
		};
		expect(resolveExpression("$storage.cache.path", ctx)).toBe("/data/cache");
		expect(resolveExpression("$app.url", ctx)).toBe("https://my-app.example.com");
		expect(resolveExpression("$host", ctx)).toBe("db");
	});
});

/*--- test-spec
title: deriveAppUrlProperties derives the authority/scheme/tls trio (D-35)
covers:
  - $app.authority is the WHATWG URL host (includes non-default port)
  - default port is omitted from authority
  - $app.scheme and $app.tls track the URL scheme
  - empty / invalid URL degrades to empty strings
tags: [launch-spec, resolver, app-prefix, d-35]
---*/
describe("deriveAppUrlProperties (D-35)", () => {
	it("derives authority with a non-default port (WHATWG URL.host)", () => {
		expect(deriveAppUrlProperties("http://localhost:49200")).toEqual({
			authority: "localhost:49200",
			scheme: "http",
			tls: "false",
		});
	});

	it("omits the port from authority when it is the scheme default", () => {
		expect(deriveAppUrlProperties("https://my-app.example.com")).toEqual({
			authority: "my-app.example.com",
			scheme: "https",
			tls: "true",
		});
	});

	it("reports tls=false for an explicit http URL", () => {
		expect(deriveAppUrlProperties("http://my-app.example.com").tls).toBe("false");
	});

	it("degrades to empty strings for an empty URL (no exposed component)", () => {
		expect(deriveAppUrlProperties("")).toEqual({ authority: "", scheme: "", tls: "" });
	});

	it("degrades to empty strings for an unparseable URL", () => {
		expect(deriveAppUrlProperties("not a url")).toEqual({ authority: "", scheme: "", tls: "" });
	});

	// The derived trio plugs straight into the resolver as $app.* values.
	it("feeds the resolver so $app.authority / $app.tls resolve end-to-end", () => {
		const ctx = { app: { url: "http://localhost:49200", ...deriveAppUrlProperties("http://localhost:49200") } };
		expect(resolveExpression("$app.authority", ctx)).toBe("localhost:49200");
		expect(resolveExpression("$app.tls", ctx)).toBe("false");
		expect(resolveExpression("$app.scheme", ctx)).toBe("http");
	});
});

/*--- test-spec
title: One reference grammar in every position — whole-value, braced and embedded
covers:
  - a hyphenated name resolves identically whole-value, braced and embedded
  - an embedded hyphenated name is never truncated at the hyphen
  - underscores and digits behave the same in all three positions
  - bracket index notation parses to the same path in all three positions
  - a pipe transform applies the same in all three positions
tags: [launch-spec, resolver, expression-parity, d-11]
---*/
describe("reference grammar parity across positions", () => {
	const ctx = {
		secrets: {
			"api-key": "SEK",
			"api_key": "SEK_UNDERSCORE",
			api2key: "SEK_DIGIT",
			"a-b-c-d": "SEK_MULTI",
		},
		app: { url: "http://localhost:49200", "custom-prop": "CUSTOM" },
	};

	// The three positions must agree, because a command string is always the
	// embedded case: a name that works as a whole env value has to work there too.
	const positions = (ref: string) => ({
		whole: resolveExpression(`$${ref}`, ctx),
		braced: resolveExpression(`\${${ref}}`, ctx),
		embedded: resolveExpression(`cli --key $${ref} --flag`, ctx),
	});

	it("resolves a hyphenated secret name in all three positions", () => {
		const { whole, braced, embedded } = positions("secrets.api-key");
		expect(whole).toBe("SEK");
		expect(braced).toBe("SEK");
		expect(embedded).toBe("cli --key SEK --flag");
	});

	it("does not truncate an embedded hyphenated name at the hyphen", () => {
		// Regression: the embedded class once excluded "-", so this produced
		// "x -key" — the path truncated and the remainder re-emitted as text.
		expect(resolveExpression("x $secrets.api-key", ctx)).toBe("x SEK");
		expect(resolveExpression("x $secrets.a-b-c-d", ctx)).toBe("x SEK_MULTI");
		expect(resolveExpression("x $app.custom-prop y", ctx)).toBe("x CUSTOM y");
	});

	it("resolves an underscored name in all three positions", () => {
		const { whole, braced, embedded } = positions("secrets.api_key");
		expect(whole).toBe("SEK_UNDERSCORE");
		expect(braced).toBe("SEK_UNDERSCORE");
		expect(embedded).toBe("cli --key SEK_UNDERSCORE --flag");
	});

	it("resolves a name containing digits in all three positions", () => {
		const { whole, braced, embedded } = positions("secrets.api2key");
		expect(whole).toBe("SEK_DIGIT");
		expect(braced).toBe("SEK_DIGIT");
		expect(embedded).toBe("cli --key SEK_DIGIT --flag");
	});

	it("parses bracket index notation to the same path in every position", () => {
		const ref = "components.backend.instances[0].host";
		const path = ["components", "backend", "instances", "0", "host"];
		expect(parseExpression(`$${ref}`)).toMatchObject({ kind: "reference", path });
		expect(parseExpression(`\${${ref}}`)).toMatchObject({ kind: "reference", path });
		expect(parseExpression(`cli $${ref} x`)).toMatchObject({
			kind: "template",
			parts: [
				{ kind: "text", value: "cli " },
				{ kind: "ref", path },
				{ kind: "text", value: " x" },
			],
		});
	});

	it("applies a pipe transform the same way in every position", () => {
		expect(resolveExpression("$secrets.api-key|base64", ctx)).toBe(btoa("SEK"));
		expect(resolveExpression("${secrets.api-key|base64}", ctx)).toBe(btoa("SEK"));
		expect(resolveExpression("x $secrets.api-key|base64 y", ctx)).toBe(`x ${btoa("SEK")} y`);
	});

	it("still ends a bare reference at a character outside the grammar", () => {
		// Whitespace, "/", ":" and "$" are not part of a name in any position.
		expect(resolveExpression("$app.url/health", ctx)).toBe("http://localhost:49200/health");
		expect(resolveExpression("a $secrets.api-key:b", ctx)).toBe("a SEK:b");
		expect(resolveExpression("$secrets.api-key $secrets.api_key", ctx)).toBe(
			"SEK SEK_UNDERSCORE",
		);
	});

	it("keeps $$ an escape in every position", () => {
		expect(resolveExpression("$$secrets.api-key", ctx)).toBe("$secrets.api-key");
		expect(resolveExpression("x $$secrets.api-key", ctx)).toBe("x $secrets.api-key");
	});
});

/*--- test-spec
title: inherited Object.prototype keys degrade to empty string (D-33, D-39, L-4)
covers:
  - the seven Object.prototype keys resolve to "" in every namespace
  - a prototype key used as a resource/volume/component NAME degrades too
  - $secrets.* never returns a non-string
  - a real property legitimately spelled like a prototype key still resolves
  - $__proto__ is unreachable — the grammar needs a letter after $
tags: [launch-spec, resolver, prototype-keys, d-33, d-39, l-4]
---*/
describe("resolveExpression — inherited prototype keys (D-33, D-39, L-4)", () => {
	// Every Object.prototype own key reachable through the reference grammar.
	// `__proto__` is an accessor on Object.prototype, the other six are methods
	// or the constructor.
	const PROTO_KEYS = [
		"constructor",
		"__proto__",
		"toString",
		"valueOf",
		"hasOwnProperty",
		"isPrototypeOf",
		"propertyIsEnumerable",
	] as const;

	const ctx = {
		app: { url: "https://my-app.example.com" },
		secrets: { token: "abc123" },
		components: { web: { host: "web", port: 8080 } },
		storage: { data: { path: "/srv/app/data" } },
		resource: { host: "db", port: 5432 },
		resources: { postgres: { host: "db" } },
	};

	for (const key of PROTO_KEYS) {
		it(`resolves inherited "${key}" to empty string in every namespace`, () => {
			// Property position — the key names a property on a known object.
			expect(resolveExpression(`$app.${key}`, ctx)).toBe("");
			expect(resolveExpression(`$secrets.${key}`, ctx)).toBe("");
			expect(resolveExpression(`$components.web.${key}`, ctx)).toBe("");
			expect(resolveExpression(`$storage.data.${key}`, ctx)).toBe("");
			expect(resolveExpression(`$postgres.${key}`, ctx)).toBe("");

			// Name position — the key names the resource / component / volume
			// itself. An unguarded lookup here passes the truthiness check and
			// then finds real own properties on the inherited value.
			expect(resolveExpression(`$components.${key}.host`, ctx)).toBe("");
			expect(resolveExpression(`$storage.${key}.path`, ctx)).toBe("");
			// `$__proto__...` is not a reference at all — the grammar needs a letter
			// after `$`, so it stays literal text (asserted separately below).
			if (key !== "__proto__") {
				expect(resolveExpression(`$${key}.host`, ctx)).toBe("");
			}
		});
	}

	it("resolves a bare single-segment prototype key to empty string", () => {
		for (const key of PROTO_KEYS) {
			if (key === "__proto__") continue; // not reachable — see below
			expect(resolveExpression(`$${key}`, ctx)).toBe("");
		}
	});

	// The four cases a guard on the property lookups alone would still fail:
	// `constructor` is truthy, and `name`/`length` are own properties of every
	// function, so the inner check succeeds on the inherited value.
	it("does not leak Function.name through an unguarded volume name", () => {
		expect(resolveExpression("$storage.constructor.name", ctx)).toBe("");
	});

	it("does not leak Function.length through an unguarded volume name", () => {
		expect(resolveExpression("$storage.constructor.length", ctx)).toBe("");
	});

	it("does not leak the prototype object through $app.__proto__", () => {
		expect(resolveExpression("$app.__proto__", ctx)).toBe("");
	});

	it("never returns a non-string from the $secrets branch", () => {
		for (const key of PROTO_KEYS) {
			expect(typeof resolveExpression(`$secrets.${key}`, ctx)).toBe("string");
		}
	});

	it("applies the :-default fallback to an inherited key", () => {
		expect(resolveExpression("${app.constructor:-none}", ctx)).toBe("none");
		expect(resolveExpression("${storage.constructor.name:-none}", ctx)).toBe("none");
	});

	// The guard must not break real data. A resource, component, volume, secret
	// or app property genuinely spelled like a prototype key is an own property,
	// so it resolves normally (L-4: the vocabulary is open).
	it("still resolves a real own property spelled like a prototype key", () => {
		const shadowed = {
			app: { toString: "app-to-string" },
			secrets: { constructor: "secret-value" },
			components: { valueOf: { host: "vo-host" } },
			storage: { constructor: { path: "/srv/ctor" } },
			resource: { hasOwnProperty: "own-prop" },
			resources: { toString: { host: "ts-host" } },
		};
		expect(resolveExpression("$app.toString", shadowed)).toBe("app-to-string");
		expect(resolveExpression("$secrets.constructor", shadowed)).toBe("secret-value");
		expect(resolveExpression("$components.valueOf.host", shadowed)).toBe("vo-host");
		expect(resolveExpression("$storage.constructor.path", shadowed)).toBe("/srv/ctor");
		expect(resolveExpression("$hasOwnProperty", shadowed)).toBe("own-prop");
		expect(resolveExpression("$toString.host", shadowed)).toBe("ts-host");
	});

	// The guarded component and resource lookups read the path tail as one
	// key, with no retry on its last segment (D-66 for components, L-1 for
	// resources): `host` is registered, `deep.host` is not.
	it("resolves an unregistered multi-segment tail empty on guarded lookups — no last-segment fallback", () => {
		const nested = {
			components: { web: { host: "web-host" } },
			resources: { postgres: { host: "pg-host" } },
		};
		expect(resolveExpression("$components.web.deep.host", nested)).toBe("");
		expect(resolveExpression("$postgres.deep.host", nested)).toBe("");
	});

	// The reference grammar requires a letter after `$`, so `$__proto__` never
	// becomes a reference at all — it stays literal text.
	it("treats a bare $__proto__ as a literal, not a reference", () => {
		expect(parseExpression("$__proto__")).toEqual({
			kind: "template",
			parts: [{ kind: "text", value: "$__proto__" }],
		});
		expect(resolveExpression("$__proto__", ctx)).toBe("$__proto__");
	});
});

describe("$<resource>.<use>.<property> on an entry that declares uses", () => {
	const ctx = {
		resources: {
			redis: {
				url: "redis://app-redis:6379",
				host: "app-redis",
				port: "6379",
				password: "",
				"db.url": "redis://app-redis:6379/0",
				"db.index": "0",
			},
			postgres: { url: "postgres://pg/app", host: "pg-host" },
		},
		uses: { redis: ["db", "pubsub"] },
	};

	it("resolves a declared use's registered property from the dotted key", () => {
		expect(resolveExpression("$redis.db.url", ctx)).toBe("redis://app-redis:6379/0");
		expect(resolveExpression("$redis.db.index", ctx)).toBe("0");
	});

	it("keeps the two-segment instance properties as they were", () => {
		expect(resolveExpression("$redis.url", ctx)).toBe("redis://app-redis:6379");
		expect(resolveExpression("$redis.host", ctx)).toBe("app-redis");
	});

	it("throws on a use the entry does not declare instead of falling back to the instance url", () => {
		expect(() => resolveExpression("$redis.cache.url", ctx)).toThrow(UnresolvedUseError);
		expect(() => resolveExpression("$redis.cache.url", ctx)).toThrow(
			'$redis.cache.url does not resolve: redis declares no use "cache" (declared: db, pubsub)',
		);
	});

	it("throws on a property the use does not register", () => {
		expect(() => resolveExpression("$redis.db.host", ctx)).toThrow(
			'$redis.db.host does not resolve: use "db" on redis registers no property "host"',
		);
	});

	it("throws on a declared use that registers nothing", () => {
		// `pubsub` is declared but registers no property: the instance
		// vocabulary addresses it, so the three-segment form has no answer.
		expect(() => resolveExpression("$redis.pubsub.url", ctx)).toThrow(UnresolvedUseError);
	});

	it("is not softened by a :-default — the path is wrong, not empty", () => {
		expect(() => resolveExpression("${redis.cache.url:-none}", ctx)).toThrow(UnresolvedUseError);
	});

	it("throws inside a template too", () => {
		expect(() => resolveExpression("redis://x/${redis.nope.index}", ctx)).toThrow(UnresolvedUseError);
	});

	it("leaves a resource that declares no uses on the general rule — a miss resolves empty", () => {
		expect(resolveExpression("$postgres.host", ctx)).toBe("pg-host");
		expect(resolveExpression("$postgres.deep.host", ctx)).toBe("");
	});

	it("carries the resource, use and property on the error", () => {
		try {
			resolveExpression("$redis.cache.url", ctx);
		} catch (err) {
			expect(err).toBeInstanceOf(UnresolvedUseError);
			const e = err as UnresolvedUseError;
			expect([e.resource, e.use, e.property]).toEqual(["redis", "cache", "url"]);
			return;
		}
		throw new Error("did not throw");
	});

	it("throws when the resource declares uses but has no property map at all", () => {
		expect(() => resolveExpression("$redis.db.url", { uses: { redis: ["db"] } })).toThrow(
			UnresolvedUseError,
		);
	});

	it("does not treat an inherited key as a declared resource", () => {
		expect(resolveExpression("$constructor.db.url", ctx)).toBe("");
	});
});

describe("$<resource>.<use>.<name>.<property> on an entry that names a repeatable use", () => {
	const ctx = {
		resources: {
			redis: {
				url: "redis://app-redis:6379",
				host: "app-redis",
				"db.cache.url": "redis://app-redis:6379/0",
				"db.cache.index": "0",
				"db.sessions.url": "redis://app-redis:6379/1",
				"db.sessions.index": "1",
			},
			postgres: {
				url: "postgres://pg:5432/app",
				name: "app",
				"database.url": "postgres://pg:5432/app",
				"database.name": "app",
			},
		},
		uses: { redis: ["db.cache", "db.sessions", "pubsub"], postgres: ["database"] },
	};

	it("resolves each named use's registered property from the four-segment form", () => {
		expect(resolveExpression("$redis.db.cache.url", ctx)).toBe("redis://app-redis:6379/0");
		expect(resolveExpression("$redis.db.sessions.url", ctx)).toBe("redis://app-redis:6379/1");
		expect(resolveExpression("$redis.db.sessions.index", ctx)).toBe("1");
	});

	it("throws on the bare three-segment form when every `db` on the entry is named — never the instance url", () => {
		expect(() => resolveExpression("$redis.db.url", ctx)).toThrow(UnresolvedUseError);
		expect(() => resolveExpression("$redis.db.url", ctx)).toThrow(
			'$redis.db.url does not resolve: redis declares no use "db" (declared: db: cache, db: sessions, pubsub)',
		);
	});

	it("throws on a name the entry does not declare", () => {
		expect(() => resolveExpression("$redis.db.nosuch.url", ctx)).toThrow(
			'$redis.db.nosuch.url does not resolve: redis declares no use "db: nosuch" (declared: db: cache, db: sessions, pubsub)',
		);
	});

	it("throws on a property a named use does not register", () => {
		expect(() => resolveExpression("$redis.db.cache.host", ctx)).toThrow(
			'$redis.db.cache.host does not resolve: use "db: cache" on redis registers no property "host"',
		);
	});

	it("reads a fourth segment as a property path on an entry whose use is bare", () => {
		// `database` is unnamed on postgres, so `.name` after `.database` is a
		// property, not a use name; and `.main.url` is an unregistered property.
		expect(resolveExpression("$postgres.database.name", ctx)).toBe("app");
		expect(() => resolveExpression("$postgres.database.main.url", ctx)).toThrow(
			'$postgres.database.main.url does not resolve: use "database" on postgres registers no property "main.url"',
		);
	});

	it("carries the use key on the error for the named form", () => {
		try {
			resolveExpression("$redis.db.cache.host", ctx);
		} catch (err) {
			expect(err).toBeInstanceOf(UnresolvedUseError);
			const e = err as UnresolvedUseError;
			expect([e.resource, e.use, e.property]).toEqual(["redis", "db.cache", "host"]);
			return;
		}
		throw new Error("did not throw");
	});

	it("is not softened by a :-default in the named form either", () => {
		expect(() => resolveExpression("${redis.db.nosuch.url:-none}", ctx)).toThrow(UnresolvedUseError);
	});
});

/*---
req: REQ-423
type: unit
status: implemented
area: launch-spec
summary: A multi-segment named-resource reference resolves its whole tail as one key
rationale: |
  The resolver reads `$<resource>.<a>.<b>` as the key `a.b` in the resource's
  map. A tail the map does not register resolves empty (L-4), so a
  `:-default` applies, instead of answering with whatever property the path
  happens to end in. A requirement that declares `uses` keeps its strict
  branch and still throws (D-65 rule 2).
acceptance:
  - An unregistered multi-segment tail resolves empty on a resource and a component
  - Two-segment resource and three-segment component references are unchanged
  - A registered dotted key resolves
  - A :-default applies to the unregistered tail
  - A uses-declaring entry still throws UnresolvedUseError
  - The enclosing-resource whole-path literal key still resolves
tags: [launch-spec, resolver, L-1, L-4]
source:
  type: implementation
  ref: issue-514
changed:
  - date: 2026-10-03
    note: Added with the removal of the named-resource last-segment fallback (#514)
---*/
describe("multi-segment named-resource lookup", () => {
	const context = {
		components: { web: { url: "http://web:3000", host: "web-host" } },
		resources: {
			postgres: { url: "postgres://pg-host:5432/app", host: "pg-host" },
			pg: { host: "pg-host" },
			redis: { url: "redis://app-redis:6379", "db.url": "redis://app-redis:6379/0" },
		},
		uses: { redis: ["db"] },
	};

	it("resolves an unregistered tail empty instead of its last segment", () => {
		expect(resolveExpression("$postgres.deep.host", context)).toBe("");
		expect(resolveExpression("$postgres.typo.url", context)).toBe("");
	});

	it("resolves an unregistered component tail empty", () => {
		expect(resolveExpression("$components.web.deep.host", context)).toBe("");
	});

	it("leaves registered two- and three-segment references unchanged", () => {
		expect(resolveExpression("$pg.host", context)).toBe("pg-host");
		expect(resolveExpression("$postgres.host", context)).toBe("pg-host");
		expect(resolveExpression("$components.web.url", context)).toBe("http://web:3000");
	});

	it("resolves a registered dotted key", () => {
		const dotted = { resources: { postgres: { host: "pg-host", "deep.host": "deep-host" } } };
		expect(resolveExpression("$postgres.deep.host", dotted)).toBe("deep-host");
	});

	it("applies a :-default to the unregistered tail", () => {
		expect(resolveExpression("${postgres.deep.host:-fallback}", context)).toBe("fallback");
	});

	it("still throws on a uses-declaring entry", () => {
		expect(resolveExpression("$redis.db.url", context)).toBe("redis://app-redis:6379/0");
		expect(() => resolveExpression("$redis.deep.url", context)).toThrow(UnresolvedUseError);
	});

	it("still matches the whole path as a literal key on the enclosing resource", () => {
		const scoped = { resource: { host: "pg-host", "deep.host": "scoped-deep" } };
		expect(resolveExpression("$deep.host", scoped)).toBe("scoped-deep");
		expect(resolveExpression("$deep.port", scoped)).toBe("");
	});
});

/*---
req: REQ-422
type: unit
status: implemented
area: launch-spec
summary: Named-endpoint component references resolve by their own key only
rationale: |
  SPEC.md documents $components.<component>.<endpoint>.<property>. Providers
  register those as dotted keys on the component's flat record. A reference to
  an endpoint nobody registered must degrade to empty (L-4) — never to the
  primary endpoint's value, which wires a sibling to a live but wrong port
  with nothing reported.
acceptance:
  - Registered named endpoint resolves to its own value
  - Unregistered endpoint name resolves to empty, not the primary property
  - endpointProperties builds dotted keys for every named declared endpoint
tags: [launch-spec, resolver, D-6]
source:
  type: implementation
  ref: issue-276
changed:
  - date: 2026-09-09
    note: Added with the per-endpoint $components registration fix (#276)
---*/
describe("$components named endpoints", () => {
	const context = {
		components: {
			web: {
				url: "http://web:3000",
				host: "web",
				port: 3000,
				"api.host": "web",
				"api.port": 3000,
				"api.protocol": "http",
				"api.url": "http://web:3000",
				"metrics.host": "web",
				"metrics.port": 9090,
				"metrics.protocol": "http",
				"metrics.url": "http://web:9090",
			},
		},
	};

	it("resolves a registered named endpoint", () => {
		expect(resolveExpression("$components.web.metrics.port", context)).toBe("9090");
		expect(resolveExpression("$components.web.metrics.url", context)).toBe("http://web:9090");
	});

	it("resolves an unknown endpoint name to empty, not the primary port", () => {
		expect(resolveExpression("$components.web.https.port", context)).toBe("");
		expect(resolveExpression("$components.web.https.url", context)).toBe("");
	});

	it("still resolves the flat three-segment form", () => {
		expect(resolveExpression("$components.web.port", context)).toBe("3000");
	});

	it("takes a :-default when the endpoint is unknown", () => {
		expect(resolveExpression("${components.web.https.port:-8443}", context)).toBe("8443");
	});

	it("resolves an unknown component to empty", () => {
		expect(resolveExpression("$components.absent.api.port", context)).toBe("");
	});
});

describe("endpointProperties", () => {
	it("builds dotted keys for every named endpoint, exposed or not", () => {
		expect(
			endpointProperties(
				[
					{ name: "api", protocol: "http", port: 3000, exposed: true },
					{ name: "metrics", protocol: "http", port: 9090, exposed: false },
				],
				"web",
			),
		).toEqual({
			"api.host": "web",
			"api.port": 3000,
			"api.protocol": "http",
			"api.url": "http://web:3000",
			"metrics.host": "web",
			"metrics.port": 9090,
			"metrics.protocol": "http",
			"metrics.url": "http://web:9090",
		});
	});

	it("omits url for a protocol that names no scheme", () => {
		expect(endpointProperties([{ name: "pg", protocol: "tcp", port: 5432 }], "db")).toEqual({
			"pg.host": "db",
			"pg.port": 5432,
			"pg.protocol": "tcp",
		});
	});

	it("writes the scheme the protocol names", () => {
		expect(
			endpointProperties([{ name: "web", protocol: "https", port: 443 }], "edge")["web.url"],
		).toBe("https://edge:443");
	});

	it("ignores unnamed entries and an absent provides", () => {
		expect(endpointProperties([{ protocol: "http", port: 3000 }], "web")).toEqual({});
		expect(endpointProperties(undefined, "web")).toEqual({});
	});

	it("reads the effective listener under an active certificate binding (D-61 rule 2)", () => {
		const provides = [
			{ name: "web", protocol: "http" as const, port: 3000, tls: "server-cert" },
			{ name: "ssh", protocol: "tcp" as const, port: 22 },
		];
		expect(endpointProperties(provides, "gitea", ["server-cert"])).toEqual({
			"web.host": "gitea",
			"web.port": 3000,
			"web.protocol": "https",
			"web.url": "https://gitea:3000",
			"ssh.host": "gitea",
			"ssh.port": 22,
			"ssh.protocol": "tcp",
		});
		// Inactive — or never told about the binding — the declared values stand.
		expect(endpointProperties(provides, "gitea", [])["web.url"]).toBe("http://gitea:3000");
		expect(endpointProperties(provides, "gitea")["web.protocol"]).toBe("http");
	});
});

describe("resolveCommand (D-next)", () => {
	const context = {
		app: { url: "http://x" },
		secrets: { k: "s3cret" },
		components: { db: { url: "http://db:1" } },
		storage: { data: { path: "/data" } },
		resources: { postgres: { url: "postgres://p" } },
	};

	it.each([
		["$app.url", "http://x"],
		["${secrets.k}", "s3cret"],
		["$components.db.url", "http://db:1"],
		["$storage.data.path", "/data"],
		["$postgres.url", "postgres://p"],
		["$$HOME", "$HOME"],
		["$${PORT:-8080}", "${PORT:-8080}"],
		["$$$$", "$$"],
		["$1 $? $(date)", "$1 $? $(date)"],
		["${app.url}|wc -c", "http://x|wc -c"],
		["$app.url | wc -c", "http://x | wc -c"],
	])("resolves %s with nothing to report", (command, expected) => {
		expect(resolveCommand(`echo ${command}`, context)).toEqual({
			command: `echo ${expected}`,
			issues: [],
		});
	});

	it.each(["$HOME", "$secrets.a.b", "$secrets.missing", "$mysql.url", "${1}", "${#X}", "${X%.*}", "${X:?e}", "${X:=v}", "${X-v}"])(
		"resolves %s to an empty string and reports it",
		(reference) => {
			expect(resolveCommand(`echo ${reference} end`, context)).toEqual({
				command: "echo  end",
				issues: [{ kind: "unresolved", reference }],
			});
		},
	);

	it("reports a reference whose fallback applies", () => {
		expect(resolveCommand("serve ${PORT:-8080}", context)).toEqual({
			command: "serve 8080",
			issues: [{ kind: "unresolved", reference: "${PORT:-8080}" }],
		});
	});

	it("does not read an enclosing resource", () => {
		expect(resolveCommand("echo $url", { ...context, resource: { url: "leak" } })).toEqual({
			command: "echo ",
			issues: [{ kind: "unresolved", reference: "$url" }],
		});
	});

	it("reports the text dropped after a reference", () => {
		expect(resolveCommand("echo $app.url|wc -c", context)).toEqual({
			command: "echo http://x -c",
			issues: [{ kind: "unknown-transform", reference: "$app.url|wc", dropped: "|wc" }],
		});
		expect(resolveCommand("curl $app.url|| exit 1", context).issues).toEqual([
			{ kind: "unknown-transform", reference: "$app.url||", dropped: "||" },
		]);
	});

	it("reports nothing for a value that is known to be empty", () => {
		expect(resolveCommand("echo $app.url", { app: { url: "" } }).issues).toEqual([]);
	});
});
