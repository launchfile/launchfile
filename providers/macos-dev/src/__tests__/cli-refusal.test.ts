/**
 * The standalone `launch up` prints the D-52 refusal the way the unified CLI
 * does: the provider's own message, exit 1, no stack trace (#663).
 *
 * This runs the real `src/cli.ts` as a subprocess. The refusal fires before
 * directories, resources, ports, runtimes or processes exist, so the only
 * collaborator the run reaches is the prerequisite check — and that is a
 * `which brew` the CI runner cannot pass, so a `brew` shim leads PATH. Nothing
 * else is stubbed: a stack frame in stderr here is a stack frame an operator
 * would see.
 */

import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "cli.ts");

const SENSITIVE = `
name: app
runtime: node
env:
  ADMIN_TOKEN:
    required: true
    sensitive: true
commands:
  start: "node server.js"
`;

let root: string;
let projectDir: string;
let shimDir: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "lf-macos-cli-refusal-"));
	projectDir = join(root, "project");
	shimDir = join(root, "bin");
	mkdirSync(projectDir);
	mkdirSync(shimDir);
	writeFileSync(join(projectDir, "Launchfile"), SENSITIVE);
	writeFileSync(join(shimDir, "brew"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

describe("launch up — unsupplied required env (D-52)", () => {
	it("prints the refusal and exits 1 with no stack trace", () => {
		const env: Record<string, string> = {};
		for (const [k, v] of Object.entries(process.env))
			if (v !== undefined) env[k] = v;
		delete env.ADMIN_TOKEN;
		env.PATH = `${shimDir}:${env.PATH ?? ""}`;

		const run = spawnSync("bun", ["run", CLI, "up"], {
			cwd: projectDir,
			env,
			encoding: "utf8",
			timeout: 60_000,
		});

		expect(run.status).toBe(1);
		expect(run.stderr).toContain(
			"Cannot launch: 1 required environment variable had no value.",
		);
		expect(run.stderr).toContain("  - default: ADMIN_TOKEN (sensitive)");
		expect(run.stderr).toContain("  ADMIN_TOKEN=<value> launch up");
		expect(run.stderr).not.toMatch(/^\s+at /m);
		expect(run.stderr).not.toContain("UnsuppliedRequiredEnvError");
		// Refused before anything was provisioned or written.
		expect(existsSync(join(projectDir, ".launchfile"))).toBe(false);
	});
});
