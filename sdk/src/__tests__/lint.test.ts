import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cmdValidate } from "../commands.js";
import { lintDeprecations, lintLaunch, lintUnknownStorageKeys } from "../lint.js";
import { parseLaunchYaml, readLaunch } from "../reader.js";

describe("lintLaunch — conflicting same-name resources (Q1)", () => {
	it("warns when the same name declares a divergent version", () => {
		const launch = readLaunch(`
name: acme
components:
  api:
    image: api:latest
    requires:
      - { type: postgres, version: ">=15" }
  worker:
    image: worker:latest
    requires:
      - { type: postgres, version: ">=16" }
`);
		const warnings = lintLaunch(launch, { suppressPortabilityWarnings: true });
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain('"postgres"');
		expect(warnings[0]).toContain("version");
	});

	it("warns when the same name declares a divergent config", () => {
		const launch = readLaunch(`
name: acme
components:
  api:
    image: api:latest
    requires:
      - { type: postgres, config: { storage: "10Gi" } }
  worker:
    image: worker:latest
    requires:
      - { type: postgres, config: { storage: "20Gi" } }
`);
		const warnings = lintLaunch(launch, { suppressPortabilityWarnings: true });
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain("config");
	});

	it("warns when a custom name binds divergent types", () => {
		const launch = readLaunch(`
name: acme
components:
  api:
    image: api:latest
    requires:
      - { name: cache, type: redis }
  worker:
    image: worker:latest
    requires:
      - { name: cache, type: memcache }
`);
		const warnings = lintLaunch(launch, { suppressPortabilityWarnings: true });
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain('"cache"');
		expect(warnings[0]).toContain("type");
	});

	it("does NOT warn when the same name has an identical definition", () => {
		const launch = readLaunch(`
name: acme
components:
  api:
    image: api:latest
    requires:
      - { type: postgres, version: ">=15" }
  worker:
    image: worker:latest
    requires:
      - { type: postgres, version: ">=15" }
`);
		expect(lintLaunch(launch, { suppressPortabilityWarnings: true })).toEqual([]);
	});

	it("treats config with reordered keys as identical (no warning)", () => {
		const launch = readLaunch(`
name: acme
components:
  api:
    image: api:latest
    requires:
      - { type: postgres, config: { a: "1", b: "2" } }
  worker:
    image: worker:latest
    requires:
      - { type: postgres, config: { b: "2", a: "1" } }
`);
		expect(lintLaunch(launch, { suppressPortabilityWarnings: true })).toEqual([]);
	});

	it("does NOT warn when different names share a type", () => {
		const launch = readLaunch(`
name: acme
components:
  api:
    image: api:latest
    requires:
      - { name: primary-db, type: postgres, version: ">=15" }
  analytics:
    image: analytics:latest
    requires:
      - { name: analytics-db, type: postgres, version: ">=16" }
`);
		expect(lintLaunch(launch, { suppressPortabilityWarnings: true })).toEqual([]);
	});

	it("reports multiple divergent fields together", () => {
		const launch = readLaunch(`
name: acme
components:
  api:
    image: api:latest
    requires:
      - { type: postgres, version: ">=15", config: { storage: "10Gi" } }
  worker:
    image: worker:latest
    requires:
      - { type: postgres, version: ">=16", config: { storage: "20Gi" } }
`);
		const warnings = lintLaunch(launch, { suppressPortabilityWarnings: true });
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain("config");
		expect(warnings[0]).toContain("version");
	});

	it("detects conflicts that mix requires and supports", () => {
		const launch = readLaunch(`
name: acme
components:
  api:
    image: api:latest
    requires:
      - { type: redis, version: ">=7" }
    supports:
      - { type: redis, version: ">=6" }
`);
		const warnings = lintLaunch(launch, { suppressPortabilityWarnings: true });
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain('"redis"');
	});
});

describe("lintLaunch — same-name resources with divergent uses (D-24)", () => {
	it("warns when two same-name entries declare different uses", () => {
		const warnings = lintLaunch(
			readLaunch(`
name: acme
components:
  web:
    image: acme/web:1
    requires:
      - type: redis
        uses: [db, pubsub]
  worker:
    image: acme/worker:1
    requires:
      - type: redis
        uses: [db]
`),
			{ suppressPortabilityWarnings: true },
		);
		expect(warnings).toEqual([
			'resource "redis" is declared with divergent uses across web, worker; ' +
				"entries sharing a name should share their definition (see D-24)",
		]);
	});

	it("does not count declaration order as a divergence", () => {
		const warnings = lintLaunch(
			readLaunch(`
name: acme
components:
  web:
    image: acme/web:1
    requires:
      - type: redis
        uses: [db, pubsub]
  worker:
    image: acme/worker:1
    requires:
      - type: redis
        uses: [pubsub, db]
`),
			{ suppressPortabilityWarnings: true },
		);
		expect(warnings).toEqual([]);
	});
});

describe("host-capability marker advisory — product spellings (D-44)", () => {
	const lint = (body: string) =>
		lintLaunch(readLaunch(`version: launch/v1\nname: p\nimage: x\n${body}`), { suppressPortabilityWarnings: true });

	it("flags an unmarked `type: docker` entry", () => {
		expect(lint("requires:\n  - type: docker\n").join()).toContain(
			"looks like a host capability",
		);
	});

	it("suggests the interface name, not the product name", () => {
		// `host: { docker: ... }` would keep the marker but re-break P-1, which
		// is the half of D-44 that matters most.
		const w = lint("requires:\n  - type: docker\n").join();
		expect(w).toContain("container_runtime: docker");
		expect(w).not.toContain("{ docker: ...");
	});

	it("maps podman to the same interface", () => {
		expect(lint("requires:\n  - type: podman\n").join()).toContain(
			"container_runtime: docker",
		);
	});

	it("stays silent for a properly marked capability entry", () => {
		expect(lint("requires:\n  - host: { container_runtime: docker }\n")).toEqual([]);
	});

	it("stays silent for an ordinary backing service", () => {
		expect(lint("requires:\n  - postgres\n")).toEqual([]);
	});
});

describe("lintLaunch — non-standard resource properties (D-46)", () => {
	it("warns on a typo'd property with the type's known property list", () => {
		const launch = readLaunch(`
name: acme
components:
  api:
    image: api:latest
    requires:
      - type: postgres
        set_env:
          DB_HOST: $hoost
`);
		const warnings = lintLaunch(launch, { suppressPortabilityWarnings: true });
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toBe(
			'api: postgres: DB_HOST: "$hoost" is not in the standard vocabulary ' +
				"(known: url, host, port, user, password, name)",
		);
	});

	it("stays silent for known properties, templates, and fallbacks", () => {
		const launch = readLaunch(`
name: acme
components:
  api:
    image: api:latest
    requires:
      - type: postgres
        set_env:
          DATABASE_URL: $url
          DB_ADDR: "\${host}:\${port:-5432}"
      - type: redis
        set_env:
          REDIS_PASSWORD: $password
`);
		expect(lintLaunch(launch, { suppressPortabilityWarnings: true })).toEqual([]);
	});

	it("stays silent for unknown resource types (L-4: types stay open)", () => {
		const launch = readLaunch(`
name: acme
components:
  api:
    image: api:latest
    requires:
      - type: mariadb
        set_env:
          DB_SOCKET: $socket
`);
		expect(lintLaunch(launch, { suppressPortabilityWarnings: true })).toEqual([]);
	});

	it("stays silent for reserved namespaces and cross-resource references", () => {
		const launch = readLaunch(`
name: acme
components:
  api:
    image: api:latest
    requires:
      - type: postgres
        set_env:
          PUBLIC_URL: $app.url
          API_KEY: $secrets.api-key
          CACHE_URL: $redis.url
`);
		expect(lintLaunch(launch, { suppressPortabilityWarnings: true })).toEqual([]);
	});

	it("warns per occurrence across multiple components", () => {
		const launch = readLaunch(`
name: acme
components:
  api:
    image: api:latest
    requires:
      - type: postgres
        set_env:
          DB_HOST: $hoost
  worker:
    image: worker:latest
    requires:
      - type: redis
        set_env:
          REDIS_URL: $uri
`);
		const warnings = lintLaunch(launch, { suppressPortabilityWarnings: true });
		expect(warnings).toHaveLength(2);
		expect(warnings.join("\n")).toContain(
			'api: postgres: DB_HOST: "$hoost" is not in the standard vocabulary',
		);
		expect(warnings.join("\n")).toContain(
			'worker: redis: REDIS_URL: "$uri" is not in the standard vocabulary ' +
				"(known: url, host, port, password)",
		);
	});

	it("names the component, resource and env key so sibling resources stay distinct", () => {
		const launch = readLaunch(`
name: acme
components:
  api:
    image: api:latest
    requires:
      - type: redis
        name: cache
        set_env:
          CACHE_URI: $uri
      - type: redis
        name: sessions
        set_env:
          SESSION_URI: $uri
          SESSION_DSN: $dsn
          SESSION_BOTH: $dsn $dsn
`);
		const warnings = lintLaunch(launch, { suppressPortabilityWarnings: true });
		expect(warnings).toEqual([
			'api: cache (redis): CACHE_URI: "$uri" is not in the standard vocabulary (known: url, host, port, password)',
			'api: sessions (redis): SESSION_URI: "$uri" is not in the standard vocabulary (known: url, host, port, password)',
			'api: sessions (redis): SESSION_DSN: "$dsn" is not in the standard vocabulary (known: url, host, port, password)',
			'api: sessions (redis): SESSION_BOTH: "$dsn" is not in the standard vocabulary (known: url, host, port, password)',
		]);
		expect(new Set(warnings).size).toBe(warnings.length);
	});

	it("labels a top-level requirement as (top-level)", () => {
		const warnings = lintLaunch(
			readLaunch("name: acme\nimage: a:1\nrequires:\n  - type: redis\n    set_env:\n      R: $uri\n"),
			{ suppressPortabilityWarnings: true },
		);
		expect(warnings).toEqual([
			'(top-level): redis: R: "$uri" is not in the standard vocabulary (known: url, host, port, password)',
		]);
	});

	it("warns once when two same-name entries emit the identical warning (D-24)", () => {
		const launch = readLaunch(`
name: acme
components:
  api:
    image: api:latest
    requires:
      - type: redis
        name: cache
        set_env:
          CACHE_URI: $uri
      - type: redis
        name: cache
        set_env:
          CACHE_URI: $uri
`);
		const warnings = lintLaunch(launch, { suppressPortabilityWarnings: true });
		expect(warnings).toEqual([
			'api: cache (redis): CACHE_URI: "$uri" is not in the standard vocabulary (known: url, host, port, password)',
		]);
	});

	it("keeps distinct warnings from same-name entries and the same warning in another component", () => {
		const launch = readLaunch(`
name: acme
components:
  api:
    image: api:latest
    requires:
      - type: redis
        name: cache
        set_env:
          CACHE_URI: $uri
      - type: redis
        name: cache
        set_env:
          CACHE_URI: $uri
          CACHE_DSN: $dsn
  worker:
    image: worker:latest
    requires:
      - type: redis
        name: cache
        set_env:
          CACHE_URI: $uri
`);
		const warnings = lintLaunch(launch, { suppressPortabilityWarnings: true });
		expect(warnings).toEqual([
			'api: cache (redis): CACHE_URI: "$uri" is not in the standard vocabulary (known: url, host, port, password)',
			'api: cache (redis): CACHE_DSN: "$dsn" is not in the standard vocabulary (known: url, host, port, password)',
			'worker: cache (redis): CACHE_URI: "$uri" is not in the standard vocabulary (known: url, host, port, password)',
		]);
	});

	it("warns inside template expressions on a supports entry", () => {
		const launch = readLaunch(`
name: acme
components:
  api:
    image: api:latest
    supports:
      - type: redis
        set_env:
          CACHE_ADDR: "\${hostt}:\${port}"
`);
		const warnings = lintLaunch(launch, { suppressPortabilityWarnings: true });
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain('"$hostt"');
	});
});

describe("lintLaunch — uses outside the standard use vocabulary", () => {
	/** Only this check's lines; the fixtures are minimal and draw the D-40 note too. */
	const useWarnings = (yaml: string) =>
		lintLaunch(readLaunch(yaml), { suppressPortabilityWarnings: true }).filter((w) =>
			w.includes("use vocabulary"),
		);

	it("warns on a requires token outside the type's use vocabulary and says it will be refused", () => {
		const warnings = useWarnings(`
name: app
image: app:1
requires:
  - type: redis
    uses: [db, streams]
`);
		expect(warnings).toEqual([
			'(top-level): use "streams" is not in the standard use vocabulary for redis ' +
				"(known: db, pubsub, server) — a provider refuses the component rather than " +
				"cover a use it does not recognise",
		]);
	});

	it("warns once when two same-name entries in one component carry the same bad use", () => {
		const warnings = useWarnings(`
name: app
image: app:1
requires:
  - type: redis
    name: cache
    uses: [streams]
  - type: redis
    name: cache
    uses: [streams]
`);
		expect(warnings).toHaveLength(1);
	});

	it("still warns once per component when the same bad use appears in two components", () => {
		const warnings = useWarnings(`
name: app
components:
  web:
    image: app:1
    requires:
      - type: redis
        uses: [streams]
  worker:
    image: app:1
    requires:
      - type: redis
        uses: [streams]
`);
		expect(warnings).toHaveLength(2);
	});

	it("says a supports token leaves the entry unfulfilled instead", () => {
		const warnings = useWarnings(`
name: app
components:
  web:
    image: app:1
    supports:
      - type: postgres
        uses: [replica]
`);
		expect(warnings).toEqual([
			'web: use "replica" is not in the standard use vocabulary for postgres ' +
				"(known: database, server) — a provider leaves the entry unfulfilled rather " +
				"than cover a use it does not recognise",
		]);
	});

	it("is silent for every standard token", () => {
		const warnings = useWarnings(`
name: app
image: app:1
requires:
  - type: redis
    uses: [db, pubsub, server]
  - type: postgres
    uses: [database, server]
  - type: mysql
    uses: [database]
`);
		expect(warnings).toEqual([]);
	});

	it("is silent for a type with no use vocabulary (L-4)", () => {
		const warnings = useWarnings(`
name: app
image: app:1
requires:
  - type: kafka
    uses: [topics]
  - type: snowflake
    uses: [warehouse]
`);
		expect(warnings).toEqual([]);
	});

	it("does not resolve Object.prototype keys as a use vocabulary", () => {
		const warnings = useWarnings(`
name: app
image: app:1
requires:
  - type: constructor
    uses: [db]
`);
		expect(warnings).toEqual([]);
	});

	it("checks the token of a named use, not its name", () => {
		const warnings = useWarnings(`
name: app
image: app:1
requires:
  - type: redis
    uses: [{db: cache}, {db: sessions}, {streams: orders}]
`);
		expect(warnings).toEqual([
			'(top-level): use "streams" is not in the standard use vocabulary for redis ' +
				"(known: db, pubsub, server) — a provider refuses the component rather than " +
				"cover a use it does not recognise",
		]);
	});
});

describe("lintLaunch — same-name resources: a bare and a named use diverge (D-24)", () => {
	it("warns when one entry declares `db` and another `db: cache` under one name", () => {
		const warnings = lintLaunch(
			readLaunch(`
name: app
components:
  web:
    image: app:1
    requires:
      - type: redis
        uses: [{db: cache}]
  worker:
    image: app:1
    requires:
      - type: redis
        uses: [db]
`),
			{ suppressPortabilityWarnings: true },
		).filter((w) => w.includes("divergent"));
		expect(warnings).toEqual([
			'resource "redis" is declared with divergent uses across web, worker; ' +
				"entries sharing a name should share their definition (see D-24)",
		]);
	});

	it("is silent when both entries name the same uses in a different order", () => {
		const warnings = lintLaunch(
			readLaunch(`
name: app
components:
  web:
    image: app:1
    requires:
      - type: redis
        uses: [{db: cache}, {db: sessions}]
  worker:
    image: app:1
    requires:
      - type: redis
        uses: [{db: sessions}, {db: cache}]
`),
			{ suppressPortabilityWarnings: true },
		).filter((w) => w.includes("divergent"));
		expect(warnings).toEqual([]);
	});
});

describe("lintLaunch — env: values reference no resource (#184)", () => {
	it("warns on a bare reference in a literal env: value", () => {
		const launch = readLaunch(`
name: acme
components:
  api:
    image: api:latest
    env:
      DB_HOST: $host
`);
		const warnings = lintLaunch(launch, { suppressPortabilityWarnings: true });
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toBe(
			'components.api.env.DB_HOST: "$host" has no resource to resolve against — ' +
				"env values are not evaluated in a resource's context, so it always resolves to an empty string",
		);
	});

	it("warns on a bare reference in the expanded default: form", () => {
		const launch = readLaunch(`
name: acme
components:
  api:
    image: api:latest
    env:
      DB_HOST:
        default: $host
        required: true
`);
		const warnings = lintLaunch(launch, { suppressPortabilityWarnings: true });
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain("components.api.env.DB_HOST:");
	});

	it("names the fallback instead of empty string when the reference carries one", () => {
		const launch = readLaunch(`
name: acme
components:
  api:
    image: api:latest
    env:
      PORT: "\${port:-5432}"
`);
		const warnings = lintLaunch(launch, { suppressPortabilityWarnings: true });
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toBe(
			'components.api.env.PORT: "$port" has no resource to resolve against — ' +
				"env values are not evaluated in a resource's context, so the fallback " +
				'"5432" is always used instead',
		);
	});

	it("stays silent for reserved namespaces and cross-resource references", () => {
		const launch = readLaunch(`
name: acme
components:
  api:
    image: api:latest
    env:
      PUBLIC_URL: $app.url
      API_KEY: $secrets.api-key
      CACHE_URL: $redis.url
      DATA_DIR: $storage.data.path
`);
		expect(lintLaunch(launch, { suppressPortabilityWarnings: true })).toEqual([]);
	});

	it("stays silent for non-string defaults and plain literals", () => {
		const launch = readLaunch(`
name: acme
components:
  api:
    image: api:latest
    env:
      DEBUG: false
      RETRIES: 3
      NAME: acme-api
`);
		expect(lintLaunch(launch, { suppressPortabilityWarnings: true })).toEqual([]);
	});

	it("names the top-level single-component as components.default", () => {
		const launch = readLaunch(`
name: acme
image: api:latest
env:
  DB_HOST: $host
`);
		const warnings = lintLaunch(launch, { suppressPortabilityWarnings: true });
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain("components.default.env.DB_HOST:");
	});

});

describe("lintLaunch — command slots (D-next, #227)", () => {
	const lintStart = (command: string): string[] =>
		lintLaunch(
			readLaunch(`
name: acme
image: api:latest
requires: [postgres]
commands:
  start: ${JSON.stringify(command)}
`),
			{ suppressPortabilityWarnings: true },
		);

	it("warns on a bare shell variable and names the escaped form", () => {
		expect(lintStart("test -f $CFG")).toEqual([
			'(top-level): commands.start: "$CFG" names no value a command can read, so ' +
				'the shell receives an empty string — did you mean the shell\'s own "$$CFG"?',
		]);
	});

	it("names the fallback on a shell-style default", () => {
		expect(lintStart("serve ${PORT:-8080}")).toEqual([
			'(top-level): commands.start: "${PORT:-8080}" names no value a command can read, so ' +
				'the shell always receives the fallback "8080" — did you mean the shell\'s own "$${PORT:-8080}"?',
		]);
	});

	it.each(["$FILE.txt", "${VAR%.*}", "${#X}", "${1}", "$postgres", "$app"])(
		"warns on %s, which no namespace or declared resource answers",
		(reference) => {
			const warnings = lintStart(`echo ${reference}`);
			expect(warnings).toHaveLength(1);
			expect(warnings[0]).toContain(`"$${reference}"`);
		},
	);

	it.each([
		"$$HOME",
		"$${PORT:-8080}",
		"echo $1 $? $(date) $$$$",
		"psql $postgres.url",
		"cli --url $app.url --key ${secrets.k|base64}",
		"ls $storage.data.path $components.db.url",
	])("stays silent for %s", (command) => {
		expect(lintStart(command)).toEqual([]);
	});

	it("covers object-form commands and health.command, and names the component", () => {
		const warnings = lintLaunch(
			readLaunch(`
name: acme
components:
  api:
    image: api:latest
    commands:
      release: { command: "migrate $A" }
    health: { command: "check $B" }
`),
			{ suppressPortabilityWarnings: true },
		);
		expect(warnings).toHaveLength(2);
		expect(warnings[0]).toContain('api: commands.release: "$A"');
		expect(warnings[1]).toContain('api: health.command: "$B"');
	});

	it("reads resources declared by any component", () => {
		const launch = readLaunch(`
name: acme
components:
  api: { image: "api:1", requires: [postgres] }
  worker: { image: "api:1", commands: { start: "work $postgres.url" } }
`);
		expect(lintLaunch(launch, { suppressPortabilityWarnings: true })).toEqual([]);
	});
});

describe("lintLaunch — unknown transforms (D-32, D-next)", () => {
	const lintEnv = (value: string): string[] =>
		lintLaunch(
			readLaunch(`
name: acme
image: api:latest
env:
  X: ${JSON.stringify(value)}
`),
			{ suppressPortabilityWarnings: true },
		);

	it.each([
		["$app.url|wc -c", "|wc", "${app.url}|wc"],
		["curl $app.url||true", "||true", "${app.url}||true"],
		["curl $app.url|| exit 1", "||", "${app.url}||"],
		["${app.url|wc}", "|wc", "${app.url}|wc"],
		["${app.url|wc:-x}", "|wc", "${app.url:-x}|wc"],
		["$app.url|base64|wc", "|base64|wc", "${app.url}|base64|wc"],
	])("warns on %s and shows the spelling that keeps the text", (value, dropped, kept) => {
		const warnings = lintEnv(value);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain(`(top-level): env.X: "${dropped}" in "`);
		expect(warnings[0]).toContain(`write "${kept}"`);
	});

	it.each([
		"${app.url}|wc -c",
		"$app.url | wc -c",
		"${secrets.k|base64}",
		"$secrets.k|hex",
	])("stays silent for %s", (value) => {
		expect(lintEnv(value)).toEqual([]);
	});

	it("covers command slots and set_env", () => {
		const warnings = lintLaunch(
			readLaunch(`
name: acme
image: api:latest
requires:
  - type: postgres
    set_env: { DB: "$url|wc" }
commands:
  start: "echo $app.url|wc -c"
`),
			{ suppressPortabilityWarnings: true },
		);
		expect(warnings).toHaveLength(2);
		expect(warnings[0]).toContain("requires[postgres].set_env.DB:");
		expect(warnings[1]).toContain("commands.start:");
	});
});

describe("lintLaunch — resource types that name Object.prototype keys", () => {
	const PROTOTYPE_KEYS = [
		"constructor",
		"__proto__",
		"toString",
		"valueOf",
		"hasOwnProperty",
		"isPrototypeOf",
		"propertyIsEnumerable",
	];

	// Both vocabulary tables are indexed by a user-supplied `type` string, which
	// L-4 leaves fully open. Without an own-property guard the lookup inherits
	// from Object.prototype: `RESOURCE_PROPERTY_VOCABULARY[type]` returns a
	// truthy non-array and `.includes` throws (turning a spec-valid file into
	// exit 1, which D-46's warn-only rule forbids), and `PRODUCT_SPELLINGS[type]`
	// renders the inherited function into the D-44 advisory text.
	for (const type of PROTOTYPE_KEYS) {
		it(`stays silent and does not throw for type: ${type}`, () => {
			const launch = readLaunch(`
name: acme
components:
  api:
    image: api:latest
    requires:
      - type: ${type === "__proto__" ? '"__proto__"' : type}
        set_env:
          X: $host
`);
			expect(lintLaunch(launch, { suppressPortabilityWarnings: true })).toEqual([]);
		});
	}
});

describe("lintLaunch — reduced-portability diagnostics (D-40, D-43)", () => {
	describe("D-40 — no portable build path", () => {
		it("fires for a prebuilt image: with no runtime/commands.build/commands.install", () => {
			const launch = readLaunch(`
name: acme
image: acme:1
commands:
  start: acme serve
`);
			const warnings = lintLaunch(launch);
			expect(warnings).toHaveLength(1);
			expect(warnings[0]).toContain("(top-level)");
			expect(warnings[0]).toContain("image:");
			expect(warnings[0]).toContain("D-40");
		});

		it("fires for an in-repo build recipe with no runtime/commands.build/commands.install", () => {
			const launch = readLaunch(`
name: acme
build:
  dockerfile: Dockerfile
commands:
  start: acme serve
`);
			const warnings = lintLaunch(launch);
			expect(warnings).toHaveLength(1);
			expect(warnings[0]).toContain("in-repo build recipe");
			expect(warnings[0]).toContain("D-40");
		});

		it("does not fire for a runtime with no build step (interpreted app)", () => {
			const launch = readLaunch(`
name: acme
runtime: node
commands:
  start: node index.js
`);
			expect(lintLaunch(launch)).toEqual([]);
		});

		it("does not fire for a component with commands.build", () => {
			const launch = readLaunch(`
name: acme
image: acme:1
commands:
  build: make build
  start: acme serve
`);
			expect(lintLaunch(launch)).toEqual([]);
		});

		it("does not fire for a component with commands.install", () => {
			const launch = readLaunch(`
name: acme
image: acme:1
commands:
  install: npm install
  start: acme serve
`);
			expect(lintLaunch(launch)).toEqual([]);
		});

		it("resolves per component: warns only for the non-portable one, by name", () => {
			const launch = readLaunch(`
name: acme
components:
  api:
    runtime: node
    commands:
      start: node index.js
  worker:
    image: worker:1
    commands:
      start: worker run
`);
			const warnings = lintLaunch(launch);
			expect(warnings).toHaveLength(1);
			expect(warnings[0]).toMatch(/^worker:/);
		});
	});

	describe("D-43 — source-needing with no repository:, evaluated detached", () => {
		it("fires for a source-needing component with no repository:, evaluated detached", () => {
			const launch = readLaunch(`
name: acme
build:
  dockerfile: Dockerfile
commands:
  start: acme serve
`);
			const warnings = lintLaunch(launch, { detached: true });
			expect(warnings).toHaveLength(2); // D-40 also fires: no runtime/commands.build/install
			expect(warnings.some((w) => w.includes("D-43"))).toBe(true);
			expect(warnings.some((w) => w.includes("repository:"))).toBe(true);
		});

		it("stays silent when the same file is evaluated attached (default)", () => {
			const launch = readLaunch(`
name: acme
build:
  dockerfile: Dockerfile
commands:
  start: acme serve
`);
			const warnings = lintLaunch(launch, { detached: false });
			expect(warnings.some((w) => w.includes("D-43"))).toBe(false);
		});

		it("stays silent when the app declares repository:, even detached", () => {
			const launch = readLaunch(`
name: acme
repository: https://github.com/acme/acme
build:
  dockerfile: Dockerfile
commands:
  start: acme serve
`);
			const warnings = lintLaunch(launch, { detached: true });
			expect(warnings.some((w) => w.includes("D-43"))).toBe(false);
		});

		it("stays silent when the component declares image:, even detached", () => {
			const launch = readLaunch(`
name: acme
image: acme:1
commands:
  start: acme serve
`);
			const warnings = lintLaunch(launch, { detached: true });
			expect(warnings.some((w) => w.includes("D-43"))).toBe(false);
		});
	});

	describe("suppression (LAUNCHFILE_NO_PORTABILITY_WARNINGS)", () => {
		it("silences D-40 and D-43 but not other checks", () => {
			const launch = readLaunch(`
name: acme
components:
  api:
    build:
      dockerfile: Dockerfile
    commands:
      start: acme serve
    requires:
      - type: postgres
        set_env:
          DB_HOST: $hoost
`);
			const warnings = lintLaunch(launch, {
				detached: true,
				suppressPortabilityWarnings: true,
			});
			expect(warnings.some((w) => w.includes("D-40"))).toBe(false);
			expect(warnings.some((w) => w.includes("D-43"))).toBe(false);
			expect(warnings.some((w) => w.includes("not in the standard vocabulary"))).toBe(true);
		});
	});
});

describe("lintDeprecations — the legacy host block (D-54/D-42)", () => {
	const LEGACY = `
name: legacy
image: app:1
host:
  docker: required
  network: host
  filesystem: read-write
`;

	const ENTRY_FORM = `
name: modern
image: app:1
requires:
  - host: { container_runtime: docker }
  - host: { network: host }
  - host: { filesystem: read-write }
`;

	it("emits a finding per deprecated key present, with all four D-42 parts", () => {
		const found = lintDeprecations(readLaunch(LEGACY));
		const byPath = new Map(found.map((d) => [d.path, d]));
		expect([...byPath.keys()]).toContain("components.default.host.docker");
		expect([...byPath.keys()]).toContain("components.default.host.network");
		expect([...byPath.keys()]).toContain("components.default.host.filesystem");
		const docker = byPath.get("components.default.host.docker")!;
		expect(docker.deprecated_in).toBe("launch/v1");
		expect(docker.removed_in).toBe("launch/v2");
		expect(docker.replacement).toBe("requires[].host.container_runtime");
		expect(docker.hint).toContain("container_runtime: docker");
	});

	it("produces zero deprecations for a file using only the entry form", () => {
		expect(lintDeprecations(readLaunch(ENTRY_FORM))).toEqual([]);
	});

	it("keeps deprecations out of the prose warnings channel (D-42 is machine-readable)", () => {
		const warnings = lintLaunch(readLaunch(LEGACY));
		for (const w of warnings) {
			expect(w.toLowerCase()).not.toContain("deprecat");
		}
	});
});

describe("lintUnknownStorageKeys — unrecognized keys in storage entries (#239)", () => {
	it("warns per offending entry, naming the entry, its keys, and the known set", () => {
		const raw = parseLaunchYaml(`
name: acme
components:
  caddy:
    image: caddy:2
    storage:
      caddyfile:
        path: /etc/caddy
        source: ./caddy
        readonly: true
      data:
        path: /data
        persistent: true
`);
		const warnings = lintUnknownStorageKeys(raw);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toBe(
			'storage "caddy.caddyfile": unrecognized keys "source", "readonly" ' +
				"(known: path, size, persistent, content) — unknown keys are ignored and " +
				"will not affect deployment",
		);
	});

	it("covers the top-level single-component storage spelling", () => {
		const raw = parseLaunchYaml(`
name: acme
image: app:1
storage:
  data:
    path: /data
    mode: "0700"
`);
		const warnings = lintUnknownStorageKeys(raw);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain('storage "data"');
		expect(warnings[0]).toContain('"mode"');
		expect(warnings[0]).toContain("known: path, size, persistent, content");
	});

	it("emits one warning per offending entry across components", () => {
		const raw = parseLaunchYaml(`
name: acme
components:
  api:
    image: api:1
    storage:
      uploads:
        path: /uploads
        readonly: true
  worker:
    image: worker:1
    storage:
      cache:
        path: /cache
        source: ./cache
`);
		const warnings = lintUnknownStorageKeys(raw);
		expect(warnings).toHaveLength(2);
		expect(warnings.join(" ")).toContain('storage "api.uploads"');
		expect(warnings.join(" ")).toContain('storage "worker.cache"');
	});

	it("stays silent for entries that only use recognized keys", () => {
		const raw = parseLaunchYaml(`
name: acme
components:
  api:
    image: api:1
    storage:
      data:
        path: /data
        size: 10Gi
        persistent: true
`);
		expect(lintUnknownStorageKeys(raw)).toEqual([]);
	});

	it("stays silent for files with no storage at all", () => {
		expect(lintUnknownStorageKeys(parseLaunchYaml("name: acme\nimage: app:1\n"))).toEqual([]);
	});

	it("tolerates non-object documents and malformed storage shapes", () => {
		expect(lintUnknownStorageKeys(null)).toEqual([]);
		expect(lintUnknownStorageKeys("just a string")).toEqual([]);
		expect(lintUnknownStorageKeys(parseLaunchYaml("name: acme\nstorage: not-a-map\n"))).toEqual([]);
	});
});

describe("lintLaunch — persistent: false beside content: operator (D-50)", () => {
	it("warns that the pair is a contradiction, naming the volume", () => {
		const warnings = lintLaunch(
			readLaunch(`
name: media-server
image: navidrome:latest
storage:
  music:
    path: /music
    content: operator
    persistent: false
`),
			{ suppressPortabilityWarnings: true },
		);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toBe(
			'storage "music": `persistent: false` alongside `content: operator` ' +
				"is a contradiction — the operator's directory outlives the " +
				"deployment, and providers ignore `persistent` on an " +
				"operator-supplied volume (D-50)",
		);
	});

	it("prefixes the component name outside the default component", () => {
		const warnings = lintLaunch(
			readLaunch(`
name: media-server
components:
  web:
    image: navidrome:latest
    storage:
      music:
        path: /music
        content: operator
        persistent: false
`),
			{ suppressPortabilityWarnings: true },
		);
		expect(warnings.join(" ")).toContain('storage "web.music"');
	});

	it("stays silent for content: operator alone, with persistent: true, or persistent: false alone", () => {
		const clean = lintLaunch(
			readLaunch(`
name: media-server
image: navidrome:latest
storage:
  music:
    path: /music
    content: operator
    persistent: true
  library:
    path: /library
    content: operator
  cache:
    path: /cache
    persistent: false
`),
			{ suppressPortabilityWarnings: true },
		);
		expect(clean).toEqual([]);
	});
});

describe("lintLaunch — env var minted by a generator in 2+ components (D-49)", () => {
	const lint = (yaml: string): string[] =>
		lintLaunch(readLaunch(yaml), { suppressPortabilityWarnings: true }).filter(
			(w) => w.includes("minted by a generator"),
		);

	it("warns on the chatwoot shape: generator: secret in web and sidekiq", () => {
		const warnings = lint(`
name: chatwoot
components:
  web:
    image: chatwoot/chatwoot:latest
    env:
      SECRET_KEY_BASE: { generator: secret, sensitive: true }
  sidekiq:
    image: chatwoot/chatwoot:latest
    env:
      SECRET_KEY_BASE: { generator: secret, sensitive: true }
`);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain('"SECRET_KEY_BASE"');
		expect(warnings[0]).toContain("(sidekiq, web)");
		expect(warnings[0]).toContain("`secrets:`");
		expect(warnings[0]).toContain("`$secrets.<name>`");
	});

	it("warns on the dify shape even when the descriptions differ", () => {
		const warnings = lint(`
name: dify
components:
  api:
    image: langgenius/dify-api:latest
    env:
      SECRET_KEY: { generator: secret, description: "Application secret key" }
  worker:
    image: langgenius/dify-api:latest
    env:
      SECRET_KEY: { generator: secret, description: "Application secret key (must match api)" }
  web:
    image: langgenius/dify-web:latest
`);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain('"SECRET_KEY"');
		expect(warnings[0]).toContain("(api, worker)");
	});

	it("warns on generator: uuid, and on a secret/uuid mix, naming every component", () => {
		const warnings = lint(`
name: acme
components:
  a:
    image: a:1
    env:
      INSTANCE_ID: { generator: uuid }
  b:
    image: b:1
    env:
      INSTANCE_ID: { generator: secret }
  c:
    image: c:1
    env:
      INSTANCE_ID: { generator: uuid }
`);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain("in 3 components (a, b, c)");
	});

	it("does not warn on the $secrets shape", () => {
		const warnings = lint(`
name: chatwoot
secrets:
  secret-key-base: { generator: secret }
components:
  web:
    image: chatwoot/chatwoot:latest
    env:
      SECRET_KEY_BASE: { default: "$secrets.secret-key-base", sensitive: true }
  sidekiq:
    image: chatwoot/chatwoot:latest
    env:
      SECRET_KEY_BASE: { default: "$secrets.secret-key-base", sensitive: true }
`);
		expect(warnings).toEqual([]);
	});

	it("does not warn on a name repeated with generator: port", () => {
		const warnings = lint(`
name: acme
components:
  api:
    image: api:1
    env:
      PORT: { generator: port }
  worker:
    image: worker:1
    env:
      PORT: { generator: port }
`);
		expect(warnings).toEqual([]);
	});

	it("does not warn when only one component mints the name", () => {
		const warnings = lint(`
name: acme
components:
  api:
    image: api:1
    env:
      SECRET_KEY: { generator: secret }
  worker:
    image: worker:1
    env:
      SECRET_KEY: { default: "fixed" }
`);
		expect(warnings).toEqual([]);
	});

	it("does not warn on a single-component app", () => {
		const warnings = lint(`
name: acme
image: app:1
env:
  SECRET_KEY: { generator: secret }
  SESSION_ID: { generator: uuid }
`);
		expect(warnings).toEqual([]);
	});

	it("keeps valid true when the warning fires", () => {
		const dir = mkdtempSync(join(tmpdir(), "sdk-lint-mint-"));
		const path = join(dir, "Launchfile");
		writeFileSync(
			path,
			`version: launch/v1
name: dify
components:
  api:
    image: langgenius/dify-api:latest
    env:
      SECRET_KEY: { generator: secret }
  worker:
    image: langgenius/dify-api:latest
    env:
      SECRET_KEY: { generator: secret }
`,
			"utf-8",
		);
		const result = cmdValidate(path, { quiet: true, noColor: true });
		expect(result.valid).toBe(true);
		expect(result.errors ?? []).toEqual([]);
		expect(
			result.warnings?.some((w) => w.includes('env "SECRET_KEY" is minted')),
		).toBe(true);
	});
});
