/**
 * Paths and keys the operator typed, or the CLI read from saved state, are
 * escaped where this provider builds its stderr text (#695): a newline prints
 * as `\n` and an ANSI escape is removed, so a value cannot forge a line.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { launchBootstrap } from "../bootstrap.js";
import { loadState } from "../state.js";

describe.each([
	["foo\nX", "foo\\nX"],
	["\x1b[2J", ""],
])("a hostile value %j", (bad, shown) => {
	let root: string;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "launchfile-echo-"));
	});

	afterEach(() => {
		vi.restoreAllMocks();
		rmSync(root, { recursive: true, force: true });
	});

	it("prints a bootstrap project directory with no Launchfile escaped", async () => {
		await expect(launchBootstrap({ projectDir: join(root, bad, "gone") })).rejects.toThrow(
			`ENOENT: no such file or directory, open '${root}/${shown ? `${shown}/` : "/"}gone/Launchfile'`,
		);
	});

	it("prints a dropped state field and its file escaped", async () => {
		const warnings: string[] = [];
		vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
			warnings.push(args.join(" "));
		});
		const dir = join(root, `app-${bad}`);
		mkdirSync(join(dir, ".launchfile"), { recursive: true });
		writeFileSync(
			join(dir, ".launchfile", "state.json"),
			JSON.stringify({
				version: 1,
				appName: "app",
				resources: {},
				secrets: {},
				ports: { [`p-${bad}`]: "no" },
			}),
		);
		await loadState(dir);
		expect(warnings).toEqual([
			`  Warning: ${root}/app-${shown}/.launchfile/state.json: ignoring ports.p-${shown} (not an integer in 1-65535)`,
		]);
	});
});
