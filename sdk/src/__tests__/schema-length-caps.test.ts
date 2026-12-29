import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { LaunchSchema } from "../schema.js";

const PUBLISHED_SCHEMA = resolve(
	dirname(fileURLToPath(import.meta.url)),
	"../../../spec/schema/launchfile.schema.json",
);

type JsonNode = Record<string, unknown>;

function isNode(value: unknown): value is JsonNode {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Every `maxLength` and `maxItems` in a JSON Schema, keyed by where it sits in
 * a Launchfile. `$ref` is followed, and `oneOf`/`anyOf` branches share their
 * parent's path, so two schemas that spell the same shape differently compare
 * equal. Neither schema is recursive.
 */
function lengthCaps(root: JsonNode): string[] {
	const caps = new Set<string>();
	const walk = (value: unknown, path: string): void => {
		if (!isNode(value)) return;
		if (typeof value.$ref === "string") {
			let target: unknown = root;
			for (const key of value.$ref.replace(/^#\//, "").split("/")) {
				target = isNode(target) ? target[key] : undefined;
			}
			walk(target, path);
		}
		for (const keyword of ["maxLength", "maxItems"]) {
			if (value[keyword] !== undefined) {
				caps.add(`${path} ${keyword}=${String(value[keyword])}`);
			}
		}
		for (const keyword of ["oneOf", "anyOf", "allOf"]) {
			const branches = value[keyword];
			if (Array.isArray(branches)) for (const b of branches) walk(b, path);
		}
		if (isNode(value.properties)) {
			// `commands` lists its known keys beside an open map of the same shape.
			const open = isNode(value.additionalProperties);
			for (const [key, child] of Object.entries(value.properties)) {
				walk(child, `${path}.${open ? "*" : key}`);
			}
		}
		walk(value.items, `${path}[]`);
		walk(value.additionalProperties, `${path}.*`);
		walk(value.propertyNames, `${path}.<key>`);
	};
	walk(root, "");
	return [...caps].sort();
}

describe("length caps in the published JSON Schema", () => {
	it("are the ones the SDK enforces, on the same fields", () => {
		// `output` because a requirement entry is `z.unknown()` piped into a union:
		// its input side describes nothing. `any` covers the `at:` transform, which
		// has no JSON Schema form and carries no cap.
		const enforced = lengthCaps(
			z.toJSONSchema(LaunchSchema, { io: "output", unrepresentable: "any" }) as JsonNode,
		);
		const published = lengthCaps(
			JSON.parse(readFileSync(PUBLISHED_SCHEMA, "utf8")) as JsonNode,
		);
		expect(enforced).toContain(".env.*.label maxLength=256");
		expect(published).toEqual(enforced);
	});
});
