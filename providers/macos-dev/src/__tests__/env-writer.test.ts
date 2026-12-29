import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import {
	buildResolverContext,
	computeAppProperties,
	resolveComponentEnv,
	resolveGenerators,
	generateSecrets,
	writeAllEnvFiles,
	writeEnvFile,
} from "../env-writer.js";
import { readLaunch, resolveExpression } from "@launchfile/sdk";
import type { NormalizedComponent, NormalizedLaunch, Secret } from "@launchfile/sdk";
import type { ResourceProperties } from "../resources/types.js";
import { ConfinementRefusal } from "../safe-path.js";
import { storagePaths } from "../storage.js";

const NO_APP: Record<string, string | number> = {};

describe("buildResolverContext", () => {
	it("builds context from resources, ports, secrets, and app properties", () => {
		const resources: Record<string, ResourceProperties> = {
			postgres: {
				url: "postgresql://user:pass@localhost:5432/mydb",
				host: "localhost",
				port: 5432,
				user: "user",
				password: "pass",
				name: "mydb",
			},
		};
		const ports = { backend: 3000, frontend: 3001 };
		const secrets = { "jwt-secret": "abc123" };
		const app = { name: "my-app", host: "localhost", port: 3000, url: "http://localhost:3000" };

		const ctx = buildResolverContext(resources, ports, secrets, app);

		expect(ctx.components?.backend).toEqual({
			url: "http://localhost:3000",
			host: "localhost",
			port: 3000,
		});
		expect(ctx.resources?.postgres?.url).toBe("postgresql://user:pass@localhost:5432/mydb");
		expect(ctx.secrets?.["jwt-secret"]).toBe("abc123");
		expect(ctx.app?.url).toBe("http://localhost:3000");
		expect(ctx.app?.name).toBe("my-app");
	});
});

describe("buildResolverContext — named endpoints (D-6)", () => {
	const component = (provides: NormalizedComponent["provides"]): NormalizedComponent =>
		({ provides }) as NormalizedComponent;

	it("registers every declared named endpoint, exposed or not", () => {
		const ctx = buildResolverContext({}, { api: 3000 }, {}, NO_APP, {}, {}, {
			api: component([
				{ name: "http", protocol: "http", port: 3000, exposed: true },
				{ name: "metrics", protocol: "http", port: 9090, exposed: false },
			]),
		});

		expect(ctx.components?.api).toEqual({
			url: "http://localhost:3000",
			host: "localhost",
			port: 3000,
			"http.host": "localhost",
			"http.port": 3000,
			"http.protocol": "http",
			"http.url": "http://localhost:3000",
			"metrics.host": "localhost",
			"metrics.port": 9090,
			"metrics.protocol": "http",
			"metrics.url": "http://localhost:9090",
		});
		expect(resolveExpression("$components.api.metrics.port", ctx)).toBe("9090");
	});

	it("resolves an unnamed endpoint to empty, not to the primary port", () => {
		const ctx = buildResolverContext({}, { api: 3000 }, {}, NO_APP, {}, {}, {
			api: component([{ name: "http", protocol: "http", port: 3000, exposed: true }]),
		});

		expect(resolveExpression("$components.api.https.port", ctx)).toBe("");
		expect(resolveExpression("$components.api.port", ctx)).toBe("3000");
	});

	it("registers no endpoint properties when the allocator moved the component off its declared ports", () => {
		// This provider allocates one host port per component. When that port is
		// none of the declared ones, it cannot say which endpoint answers there,
		// so it reports the primary keys only rather than a wrong address.
		const ctx = buildResolverContext({}, { api: 49213 }, {}, NO_APP, {}, {}, {
			api: component([
				{ name: "http", protocol: "http", port: 3000, exposed: true },
				{ name: "metrics", protocol: "http", port: 9090 },
			]),
		});

		expect(ctx.components?.api).toEqual({
			url: "http://localhost:49213",
			host: "localhost",
			port: 49213,
		});
		expect(resolveExpression("$components.api.metrics.port", ctx)).toBe("");
	});

	it("keeps the declared listener on a bound endpoint — this provider activates no certificate (D-61 rule 5, D-66 rule 3)", () => {
		// The fixture carries the `supports:` entry the binding names (D-61
		// rule 1), so it is the shape `readLaunch` would accept.
		const api = {
			provides: [{ name: "web", protocol: "http", port: 3000, exposed: true, tls: "server-cert" }],
			supports: [{ name: "server-cert", type: "certificate" }],
		} as NormalizedComponent;
		const ctx = buildResolverContext({}, { api: 3000 }, {}, NO_APP, {}, {}, { api });

		expect(resolveExpression("$components.api.web.url", ctx)).toBe("http://localhost:3000");
		expect(resolveExpression("$components.api.web.protocol", ctx)).toBe("http");
		expect(resolveExpression("$components.api.url", ctx)).toBe("http://localhost:3000");
	});

	it.each([
		["http", "http://localhost:3000"],
		["https", "https://localhost:3000"],
		["ws", "ws://localhost:3000"],
		["tcp", ""],
		["udp", ""],
		["grpc", ""],
	] as const)("builds $components.<name>.url from a %s listener", (protocol, url) => {
		const ctx = buildResolverContext({}, { api: 3000 }, {}, NO_APP, {}, {}, {
			api: component([{ protocol, port: 3000 }]),
		});

		expect(resolveExpression("$components.api.url", ctx)).toBe(url);
		expect(resolveExpression("$components.api.port", ctx)).toBe("3000");
	});

	it("reads the scheme of the endpoint the allocated port belongs to", () => {
		// The allocator anchors on the exposed entry, so the port and the scheme
		// describe one listener, on its declared port or a moved one.
		const api = component([
			{ protocol: "tcp", port: 9000 },
			{ protocol: "ws", port: 8080, exposed: true },
		]);
		const url = (port: number): string =>
			resolveExpression(
				"$components.api.url",
				buildResolverContext({}, { api: port }, {}, NO_APP, {}, {}, { api }),
			);

		expect(url(8080)).toBe("ws://localhost:8080");
		expect(url(49213)).toBe("ws://localhost:49213");
	});

	it("keeps the old shape when no component metadata is supplied", () => {
		const ctx = buildResolverContext({}, { api: 3000 }, {}, NO_APP);
		expect(ctx.components?.api).toEqual({
			url: "http://localhost:3000",
			host: "localhost",
			port: 3000,
		});
	});
});

describe("computeAppProperties (D-33)", () => {
	const baseLaunch = (overrides: Partial<NormalizedLaunch>): NormalizedLaunch =>
		({
			name: "my-app",
			components: {},
			...overrides,
		}) as NormalizedLaunch;

	it("uses the first exposed component's port for $app.port and $app.url", () => {
		const launch = baseLaunch({
			components: {
				default: {
					provides: [{ protocol: "http", port: 3000, exposed: true }],
				} as NormalizedComponent,
			},
		});
		const app = computeAppProperties(launch, { default: 10042 });
		expect(app.name).toBe("my-app");
		expect(app.host).toBe("localhost");
		expect(app.port).toBe(10042);
		expect(app.url).toBe("http://localhost:10042");
	});

	it("picks the first exposed component in declaration order for multi-component apps", () => {
		const launch = baseLaunch({
			components: {
				api: {
					provides: [{ protocol: "http", port: 4000, exposed: true }],
				} as NormalizedComponent,
				worker: {
					provides: [],
				} as unknown as NormalizedComponent,
				ui: {
					provides: [{ protocol: "http", port: 5000, exposed: true }],
				} as NormalizedComponent,
			},
		});
		const app = computeAppProperties(launch, { api: 10043, ui: 10044 });
		// Picks "api" because it's first in declaration order with exposed: true.
		expect(app.port).toBe(10043);
		expect(app.url).toBe("http://localhost:10043");
	});

	// D-60 rule 3: a declared `https-origin` names the primary, so the
	// positional answer does not run. Declaration fixes it, not fulfillment —
	// a `supports:` entry names it too — and the docker provider must agree
	// (P-5).
	it("prefers the component that declares an https-origin over the first exposed one (D-60 rule 3)", () => {
		const launch = readLaunch(`version: launch/v1
name: my-app
components:
  admin:
    provides:
      - name: panel
        protocol: http
        port: 4000
        exposed: true
    commands:
      start: run-admin
  web:
    provides:
      - name: ui
        protocol: http
        port: 5000
        exposed: true
    supports:
      - type: https-origin
        endpoint: ui
    commands:
      start: run-web
`);
		const app = computeAppProperties(launch, { admin: 10043, web: 10044 });
		expect(app.port).toBe(10044);
		expect(app.url).toBe("http://localhost:10044");
	});

	// D-72: a refused primary keeps its place. The refusal is an execution
	// outcome and the declaration is intent (P-11), so `$app.*` resolves the
	// empty address rather than moving to the surviving sibling — and the
	// docker provider must agree (P-5).
	it("resolves the empty address for a declared primary whose component is refused — never a sibling's (D-72)", () => {
		const launch = readLaunch(`version: launch/v1
name: my-app
components:
  admin:
    provides:
      - name: panel
        protocol: http
        port: 4000
        exposed: true
    commands:
      start: run-admin
  web:
    provides:
      - name: ui
        protocol: http
        port: 5000
        exposed: true
    requires:
      - type: https-origin
        endpoint: ui
    commands:
      start: run-web
`);
		const ports = { admin: 10043, web: 10044 };
		const empty = {
			name: "my-app",
			url: "",
			host: "",
			port: "",
			scheme: "",
			authority: "",
			tls: "false",
		};
		expect(computeAppProperties(launch, ports)).toEqual(empty);
		// The supplied value that failed to satisfy the entry is not the answer either.
		expect(computeAppProperties(launch, ports, "http://app.example.com")).toEqual(empty);
		// Satisfied, the supplied URL answers as it always did (D-58).
		expect(computeAppProperties(launch, ports, "https://app.example.com").url).toBe(
			"https://app.example.com",
		);
	});

	// D-27: `exposed` defaults to false, so an entry that merely omits it is
	// internal and cannot be the app's public address. The supabase shape —
	// an internal Postgres declared before the public gateway — is the case
	// that separates the two rules, and the docker provider must agree (P-5).
	it("skips a component whose provides entry omits exposed (D-27)", () => {
		const launch = baseLaunch({
			components: {
				postgres: {
					provides: [{ protocol: "tcp", port: 5432 }],
				} as unknown as NormalizedComponent,
				kong: {
					provides: [{ protocol: "http", port: 8000, exposed: true }],
				} as NormalizedComponent,
			},
		});
		const app = computeAppProperties(launch, { postgres: 5432, kong: 18000 });
		expect(app.port).toBe(18000);
		expect(app.url).toBe("http://localhost:18000");
	});

	it("treats an explicit exposed: false entry as internal", () => {
		const launch = baseLaunch({
			components: {
				db: {
					provides: [{ protocol: "tcp", port: 5432, exposed: false }],
				} as NormalizedComponent,
			},
		});
		const app = computeAppProperties(launch, { db: 15432 });
		expect(app.port).toBe(0);
		expect(app.url).toBe("");
	});

	it("returns port 0 and empty url when no component is exposed", () => {
		const launch = baseLaunch({
			components: {
				worker: {
					provides: [],
				} as unknown as NormalizedComponent,
			},
		});
		const app = computeAppProperties(launch, {});
		expect(app.port).toBe(0);
		expect(app.url).toBe("");
		expect(app.name).toBe("my-app");
	});

	// End-to-end: a component env var that uses $app.url resolves to the
	// computed app URL. This is the contract that makes Firefly III's
	// `APP_URL: default: $app.url` actually work end-to-end on macos-dev.
	it("$app.url in component env defaults resolves to the computed URL", () => {
		const launch = baseLaunch({
			components: {
				default: {
					provides: [{ protocol: "http", port: 3000, exposed: true }],
					env: { PUBLIC_URL: { default: "$app.url" } },
				} as NormalizedComponent,
			},
		});
		const app = computeAppProperties(launch, { default: 10042 });
		const ctx = buildResolverContext({}, { default: 10042 }, {}, app);
		const { env } = resolveComponentEnv(launch.components.default!, ctx, {});
		expect(env.PUBLIC_URL).toBe("http://localhost:10042");
	});
});

describe("resolveComponentEnv", () => {
	it("resolves set_env from requires", () => {
		const component: NormalizedComponent = {
			requires: [
				{
					type: "postgres",
					set_env: {
						DATABASE_URL: "$url",
						DB_HOST: "$host",
					},
				},
			],
		};
		const resourceMap: Record<string, ResourceProperties> = {
			postgres: {
				url: "postgresql://user:pass@localhost:5432/mydb",
				host: "localhost",
				port: 5432,
			},
		};
		const context = buildResolverContext(resourceMap, {}, {}, NO_APP);

		const { env } = resolveComponentEnv(component, context, resourceMap);

		expect(env.DATABASE_URL).toBe("postgresql://user:pass@localhost:5432/mydb");
		expect(env.DB_HOST).toBe("localhost");
	});

	it("resolves component-level env defaults", () => {
		const component: NormalizedComponent = {
			env: {
				PORT: { default: "8080" },
				LOG_LEVEL: { default: "info" },
			},
		};
		const context = buildResolverContext({}, {}, {}, NO_APP);

		const { env } = resolveComponentEnv(component, context, {});

		expect(env.PORT).toBe("8080");
		expect(env.LOG_LEVEL).toBe("info");
	});

	it("resolves cross-component references", () => {
		const component: NormalizedComponent = {
			env: {
				BACKEND_URL: { default: "$components.backend.url" },
			},
		};
		const context = buildResolverContext({}, { backend: 3000 }, {}, NO_APP);

		const { env } = resolveComponentEnv(component, context, {});

		expect(env.BACKEND_URL).toBe("http://localhost:3000");
	});

	it("resolves secrets references", () => {
		const component: NormalizedComponent = {
			env: {
				SECRET_KEY: { default: "$secrets.my-key" },
			},
		};
		const context = buildResolverContext({}, {}, { "my-key": "super-secret" }, NO_APP);

		const { env } = resolveComponentEnv(component, context, {});

		expect(env.SECRET_KEY).toBe("super-secret");
	});

	it("set_env takes precedence over component env", () => {
		const component: NormalizedComponent = {
			requires: [
				{
					type: "postgres",
					set_env: { DATABASE_URL: "$url" },
				},
			],
			env: {
				DATABASE_URL: { default: "fallback" },
			},
		};
		const resourceMap: Record<string, ResourceProperties> = {
			postgres: {
				url: "postgresql://real-url",
				host: "localhost",
				port: 5432,
			},
		};
		const context = buildResolverContext(resourceMap, {}, {}, NO_APP);

		const { env } = resolveComponentEnv(component, context, resourceMap);

		expect(env.DATABASE_URL).toBe("postgresql://real-url");
	});

	// D-39: the provider injects each volume's resolved local path as
	// $storage.<name>.path. macos-dev resolves to .launchfile/storage/<comp>/<name>.
	it("injects $storage.<name>.path from the provider storage map", () => {
		const component: NormalizedComponent = {
			env: {
				STORAGE_DIR: { default: "$storage.data.path" },
				MP_DATABASE: { default: "${storage.data.path}/mailpit.db" },
			},
		};
		const context = buildResolverContext({}, {}, {}, NO_APP);
		const storage = { data: { path: "/proj/.launchfile/storage/default/data" } };

		const { env } = resolveComponentEnv(component, context, {}, storage);

		expect(env.STORAGE_DIR).toBe("/proj/.launchfile/storage/default/data");
		expect(env.MP_DATABASE).toBe("/proj/.launchfile/storage/default/data/mailpit.db");
	});

	it("leaves $storage.<name>.path empty when no storage map is passed", () => {
		const component: NormalizedComponent = {
			env: { STORAGE_DIR: { default: "$storage.data.path" } },
		};
		const context = buildResolverContext({}, {}, {}, NO_APP);

		const { env } = resolveComponentEnv(component, context, {});

		expect(env.STORAGE_DIR).toBe("");
	});
});

describe("storagePaths (D-39)", () => {
	it("maps each volume name to .launchfile/storage/<component>/<name>", () => {
		const paths = storagePaths(
			{
				data: { path: "/usr/src/app/data", persistent: true },
				cache: { path: "/usr/src/app/cache", persistent: false },
			},
			"web",
			"/proj",
		);
		expect(paths.data).toBe("/proj/.launchfile/storage/web/data");
		// non-persistent volumes live under tmp/, not storage/
		expect(paths.cache).toBe("/proj/.launchfile/tmp/web/cache");
	});

	it("returns an empty map when the component declares no storage", () => {
		expect(storagePaths(undefined, "web", "/proj")).toEqual({});
	});
});

describe("generateSecrets", () => {
	it("generates new secrets", async () => {
		const defs: Record<string, Secret> = {
			"jwt-secret": { generator: "secret" },
			"app-uuid": { generator: "uuid" },
		};

		const secrets = await generateSecrets(defs, {});

		expect(secrets["jwt-secret"]).toBeTruthy();
		expect(secrets["app-uuid"]).toMatch(/^[0-9a-f-]+$/);
	});

	it("reuses existing secrets", async () => {
		const defs: Record<string, Secret> = {
			"jwt-secret": { generator: "secret" },
		};
		const existing = { "jwt-secret": "keep-this" };

		const secrets = await generateSecrets(defs, existing);

		expect(secrets["jwt-secret"]).toBe("keep-this");
	});
});

describe("provenance precedence — generator outranks default (D-49)", () => {
	const ctx = () => buildResolverContext({}, {}, {}, {});
	const comp = (envYaml: string) =>
		readLaunch(`version: launch/v1\nname: p\ncommands:\n  start: run\nenv:\n${envYaml}`)
			.components.default!;

	it("mints when both a generator and a default are declared", async () => {
		// docker and aws both resolve generator first. Resolving the default here
		// would give the same file two different values across providers (P-5).
		const c = comp("  FOO:\n    default: author-literal\n    generator: secret\n");
		const { env } = resolveComponentEnv(c, ctx(), {});
		await resolveGenerators(c, env, "default", {});
		expect(env.FOO).not.toBe("author-literal");
		expect(env.FOO).toMatch(/^[0-9a-f]{64}$/);
	});

	it("still uses the default when no generator is declared", async () => {
		const c = comp("  FOO:\n    default: author-literal\n");
		const { env } = resolveComponentEnv(c, ctx(), {});
		await resolveGenerators(c, env, "default", {});
		expect(env.FOO).toBe("author-literal");
	});

	it("leaves a bare required declaration unset for the operator", async () => {
		const c = comp("  FOO:\n    required: true\n");
		const { env } = resolveComponentEnv(c, ctx(), {});
		await resolveGenerators(c, env, "default", {});
		expect(env.FOO).toBeUndefined();
	});
});

describe("env-level generator preservation (D-49, #186)", () => {
	const comp = (envYaml: string) =>
		readLaunch(`version: launch/v1\nname: p\ncommands:\n  start: run\nenv:\n${envYaml}`)
			.components.default!;

	it("reuses the persisted value instead of re-minting when state holds one", async () => {
		const c = comp("  APP_KEY:\n    generator: secret\n");
		const store = { "default.APP_KEY": "a".repeat(64) };
		const env: Record<string, string> = {};

		const minted = await resolveGenerators(c, env, "default", store);

		expect(env.APP_KEY).toBe("a".repeat(64));
		expect(minted).toBe(false);
	});

	it("mints and writes the value back to the store when state holds none", async () => {
		const c = comp("  APP_KEY:\n    generator: secret\n");
		const store: Record<string, string> = {};
		const env: Record<string, string> = {};

		const minted = await resolveGenerators(c, env, "default", store);

		expect(env.APP_KEY).toMatch(/^[0-9a-f]{64}$/);
		// The write-back is the invariant: a minted value the caller cannot
		// persist would re-mint on the next run.
		expect(store["default.APP_KEY"]).toBe(env.APP_KEY);
		expect(minted).toBe(true);
	});

	it("does not persist `generator: port` and does not read a stale port from the store", async () => {
		const c = comp("  APP_PORT:\n    generator: port\n");
		// Even a (never-written-by-us) port entry in the store is ignored —
		// the port branch re-allocates unconditionally.
		const store: Record<string, string> = { "default.APP_PORT": "1" };
		const env: Record<string, string> = {};

		const minted = await resolveGenerators(c, env, "default", store);

		expect(env.APP_PORT).toMatch(/^\d+$/);
		expect(env.APP_PORT).not.toBe("1");
		expect(store["default.APP_PORT"]).toBe("1"); // untouched, never re-written
		expect(minted).toBe(false);
	});

	it("preserves `generator: uuid` values", async () => {
		const c = comp("  INSTANCE_ID:\n    generator: uuid\n");
		const store: Record<string, string> = {};
		const env1: Record<string, string> = {};
		await resolveGenerators(c, env1, "default", store);
		expect(env1.INSTANCE_ID).toMatch(/^[0-9a-f-]{36}$/);

		const env2: Record<string, string> = {};
		await resolveGenerators(c, env2, "default", store);
		expect(env2.INSTANCE_ID).toBe(env1.INSTANCE_ID);
	});

	it("does not leak env-level values into $secrets.*", async () => {
		const c = comp("  APP_KEY:\n    generator: secret\n");
		const store: Record<string, string> = {};
		const env: Record<string, string> = {};
		await resolveGenerators(c, env, "default", store);

		// The resolver context is built from state.secrets, which the env
		// store is disjoint from — a name declared only under env: must not
		// resolve as a $secrets reference.
		const context = buildResolverContext({}, {}, {}, NO_APP);
		expect(resolveExpression("$secrets.APP_KEY", context)).toBe("");
	});

	it("keys per component: same variable name on two components stays independent and stable", async () => {
		const launch = readLaunch(
			`version: launch/v1\nname: p\ncomponents:\n  web:\n    commands:\n      start: run\n    env:\n      SHARED_KEY:\n        generator: secret\n  worker:\n    commands:\n      start: run\n    env:\n      SHARED_KEY:\n        generator: secret\n`,
		);
		const store: Record<string, string> = {};

		const run = async (): Promise<Record<string, string>> => {
			const values: Record<string, string> = {};
			for (const [name, component] of Object.entries(launch.components)) {
				const env: Record<string, string> = {};
				await resolveGenerators(component, env, name, store);
				values[name] = env.SHARED_KEY!;
			}
			return values;
		};

		const first = await run();
		expect(first.web).not.toBe(first.worker); // two declarations, two mintings (D-25)
		expect(store["web.SHARED_KEY"]).toBe(first.web);
		expect(store["worker.SHARED_KEY"]).toBe(first.worker);

		const second = await run();
		expect(second).toEqual(first); // both stable across runs
	});
});

describe("env file modes (#683, CWE-276)", () => {
	async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
		const dir = await mkdtemp(join(tmpdir(), "launchfile-env-writer-"));
		try {
			return await fn(dir);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	}
	const mode = async (path: string) => (await stat(path)).mode & 0o777;

	const TWO_COMPONENTS = readLaunch(`version: launch/v1
name: app
components:
  web:
    env:
      WEB_SECRET: { default: hunter2 }
    commands: { start: run-web }
  worker:
    env:
      WORKER_SECRET: { default: hunter3 }
    commands: { start: run-worker }
`);

	it("writeEnvFile tightens a pre-existing .env.local left at 0o644 to 0o600", async () => {
		await withTempDir(async (dir) => {
			const file = join(dir, ".env.local");
			await writeFile(file, "OLD=value\n");
			// Loosen with an explicit chmod — never via a `mode` option, which
			// the runner's umask can mask so the setup proves nothing (#410).
			await chmod(file, 0o644);
			expect(await mode(file)).toBe(0o644);

			await writeEnvFile(dir, [".env.local"], { TOKEN: "s3cret" });

			expect(await mode(file)).toBe(0o600);
			const content = await readFile(file, "utf8");
			expect(content).toContain("TOKEN=s3cret");
			expect(content).not.toContain("OLD=value");
		});
	});

	it("writeEnvFile refuses when the project directory is missing and leaves nothing behind", async () => {
		await withTempDir(async (dir) => {
			const missing = join(dir, "missing");
			await expect(writeEnvFile(missing, [".env.local"], { A: "b" })).rejects.toThrow(
				ConfinementRefusal,
			);
			await expect(stat(missing)).rejects.toThrow();
		});
	});

	it("writeAllEnvFiles tightens a pre-existing .launchfile/env left at 0o755 and its files at 0o644", async () => {
		await withTempDir(async (dir) => {
			const envDir = join(dir, ".launchfile", "env");
			await mkdir(envDir, { recursive: true });
			await chmod(envDir, 0o755);
			await writeFile(join(envDir, "web.env"), "OLD=1\n");
			await chmod(join(envDir, "web.env"), 0o644);
			expect(await mode(envDir)).toBe(0o755);
			expect(await mode(join(envDir, "web.env"))).toBe(0o644);

			const context = buildResolverContext({}, { web: 3000, worker: 3001 }, {}, NO_APP);
			await writeAllEnvFiles(TWO_COMPONENTS, context, {}, { web: 3000, worker: 3001 }, dir, {});

			expect(await mode(envDir)).toBe(0o700);
			expect(await mode(join(envDir, "web.env"))).toBe(0o600);
			expect(await mode(join(envDir, "worker.env"))).toBe(0o600);
			expect(await readFile(join(envDir, "web.env"), "utf8")).toContain("WEB_SECRET=hunter2");
		});
	});

	it("writeAllEnvFiles creates .launchfile/env at 0o700 without ensureDirs having run", async () => {
		await withTempDir(async (dir) => {
			const context = buildResolverContext({}, { web: 3000, worker: 3001 }, {}, NO_APP);
			await writeAllEnvFiles(TWO_COMPONENTS, context, {}, { web: 3000, worker: 3001 }, dir, {});

			const envDir = join(dir, ".launchfile", "env");
			expect(await mode(envDir)).toBe(0o700);
			expect(await mode(join(envDir, "worker.env"))).toBe(0o600);
		});
	});
});
