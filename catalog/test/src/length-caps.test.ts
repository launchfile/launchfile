import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { readLaunch } from "../../../sdk/src/reader.ts";
import { PUBLISHED_SCHEMA_PATH, compilePublishedSchema } from "./validate-catalog.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");
const published = compilePublishedSchema(
	JSON.parse(readFileSync(join(REPO_ROOT, PUBLISHED_SCHEMA_PATH), "utf8")) as object,
);

function sdkAccepts(launch: object): boolean {
	try {
		readLaunch(stringify(launch));
		return true;
	} catch {
		return false;
	}
}

const a = (n: number): string => "a".repeat(n);
const url = (n: number): string => `https://${a(n - 8)}`;

const listener = { protocol: "http", port: 80 };
const certificate = (name: string) => [{ type: "certificate", name }];
const db = (entry: object) => ({ requires: [{ type: "postgres", ...entry }] });

/** Field, its cap, and a Launchfile fragment that puts `n` characters there. */
const FIELDS: Array<[string, number, (n: number) => object]> = [
	["version", 64, (n) => ({ version: a(n) })],
	["generator", 256, (n) => ({ generator: a(n) })],
	["name", 63, (n) => ({ name: a(n) })],
	["description", 4096, (n) => ({ description: a(n) })],
	["repository", 1024, (n) => ({ repository: url(n) })],
	["website", 1024, (n) => ({ website: url(n) })],
	["logo", 1024, (n) => ({ logo: url(n) })],
	["keywords[]", 128, (n) => ({ keywords: [a(n)] })],
	["image", 1024, (n) => ({ image: a(n) })],
	["source", 1024, (n) => ({ source: a(n) })],
	["secrets.*.description", 1024, (n) => ({ secrets: { k: { generator: "secret", description: a(n) } } })],
	["provides[].name", 63, (n) => ({ provides: [{ ...listener, name: a(n) }] })],
	["provides[].tls", 63, (n) => ({ provides: [{ ...listener, tls: a(n) }], supports: certificate(a(n)) })],
	[
		"provides[].tls.certificate",
		63,
		(n) => ({ provides: [{ ...listener, tls: { certificate: a(n) } }], supports: certificate(a(n)) }),
	],
	["requires[].name", 63, (n) => db({ name: a(n) })],
	["requires[].type", 256, (n) => ({ requires: [{ type: a(n) }] })],
	[
		"requires[].endpoint",
		63,
		(n) => ({
			provides: [{ ...listener, name: a(n), exposed: true }],
			requires: [{ type: "https-origin", endpoint: a(n) }],
		}),
	],
	["requires[].version", 256, (n) => db({ version: a(n) })],
	["requires[].uses[] bare token", 63, (n) => db({ uses: [a(n)] })],
	["requires[].uses[] named token", 63, (n) => db({ uses: [{ [a(n)]: "x" }] })],
	["requires[].uses[] name", 63, (n) => ({ requires: [{ type: "redis", uses: [{ db: a(n) }] }] })],
	["supports[].uses[] bare token", 63, (n) => ({ supports: [{ type: "redis", uses: [a(n)] }] })],
	["env.*.description", 1024, (n) => ({ env: { K: { description: a(n) } } })],
	["env.*.label", 256, (n) => ({ env: { K: { label: a(n) } } })],
	["env.*.example", 256, (n) => ({ env: { K: { example: a(n) } } })],
	["build.context", 1024, (n) => ({ build: { context: a(n) } })],
	["build.dockerfile", 1024, (n) => ({ build: { dockerfile: a(n) } })],
	["build.target", 256, (n) => ({ build: { target: a(n) } })],
	["health.path", 1024, (n) => ({ health: { path: `/${a(n - 1)}` } })],
	["health.command", 10240, (n) => ({ health: { command: a(n) } })],
	["commands.* shorthand", 10240, (n) => ({ commands: { start: a(n) } })],
	["commands.*.command", 10240, (n) => ({ commands: { start: { command: a(n) } } })],
	[
		"commands.*.capture.*.pattern",
		1024,
		(n) => ({ commands: { release: { command: "x", capture: { c: { pattern: a(n) } } } } }),
	],
	[
		"commands.*.capture.*.description",
		1024,
		(n) => ({ commands: { release: { command: "x", capture: { c: { pattern: "(x)", description: a(n) } } } } }),
	],
	["storage.*.path", 1024, (n) => ({ storage: { d: { path: `/${a(n - 1)}` } } })],
	["storage.*.size", 256, (n) => ({ storage: { d: { path: "/d", size: a(n) } } })],
	["components.*.image", 1024, (n) => ({ components: { web: { image: a(n) } } })],
	["components.*.source", 1024, (n) => ({ components: { web: { source: a(n) } } })],
	// Durations: leading zeros keep the value inside the duration grammar (D-48).
	["health.interval", 64, (n) => ({ health: { path: "/", interval: `${"0".repeat(n - 2)}5s` } })],
	["health.timeout", 64, (n) => ({ health: { path: "/", timeout: `${"0".repeat(n - 2)}5s` } })],
	["health.start_period", 64, (n) => ({ health: { path: "/", start_period: `${"0".repeat(n - 2)}5s` } })],
	["commands.*.timeout", 64, (n) => ({ commands: { start: { command: "x", timeout: `${"0".repeat(n - 2)}5s` } } })],
	["keywords (entries)", 64, (n) => ({ keywords: Array.from({ length: n }, (_, i) => `k${i}`) })],
];

describe("length caps: the SDK and the published schema agree", () => {
	it.each(FIELDS)("%s stops at %i", (_field, cap, fragment) => {
		const at = { name: "x", ...fragment(cap) };
		const over = { name: "x", ...fragment(cap + 1) };
		expect({ sdk: sdkAccepts(at), published: published(at).valid }).toEqual({ sdk: true, published: true });
		expect({ sdk: sdkAccepts(over), published: published(over).valid }).toEqual({ sdk: false, published: false });
	});

	it("both count an emoji as one character", () => {
		const label = (n: number): object => ({ name: "x", env: { K: { label: "🚀".repeat(n) } } });
		expect({ sdk: sdkAccepts(label(256)), published: published(label(256)).valid }).toEqual({
			sdk: true,
			published: true,
		});
		expect({ sdk: sdkAccepts(label(257)), published: published(label(257)).valid }).toEqual({
			sdk: false,
			published: false,
		});
	});
});
