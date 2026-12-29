/**
 * A command that throws exits 1 through `cli.ts`'s top-level handler (#449).
 * The throw here is `parseStoragePairs` rejecting a malformed `--storage`
 * value, which happens before a provider is chosen, so nothing is launched.
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const CLI = join(resolve(import.meta.dirname, "..", ".."), "dist", "cli.js");

describe("a command that throws (built CLI, #449)", () => {
	it("prints the message without a stack trace and exits 1", () => {
		const { status, stdout, stderr } = spawnSync("node", [CLI, "up", "--storage", "no-path"], {
			encoding: "utf8",
			env: { ...process.env, HOME: mkdtempSync(join(tmpdir(), "lf-exit-code-")) },
		});
		expect(status).toBe(1);
		expect(stderr).toMatch(/^\nError: Invalid --storage value "no-path"\. [^\n]*\n$/);
		expect(stdout).toBe("");
	});
});
