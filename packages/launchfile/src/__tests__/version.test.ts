/**
 * `VERSION` is a source constant so a compiled binary can print it, and
 * `package.json` is what gets published. The two must name one version.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { VERSION } from "../version.js";

describe("VERSION", () => {
	it("equals the version in package.json", () => {
		const manifest = JSON.parse(
			readFileSync(resolve(import.meta.dirname, "..", "..", "package.json"), "utf-8"),
		) as { version: string };
		expect(
			VERSION,
			"src/version.ts is stale: run `bun packages/launchfile/scripts/sync-version.ts`",
		).toBe(manifest.version);
	});
});
