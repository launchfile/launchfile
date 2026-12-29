/**
 * The `[<component>]` log prefixes carry ANSI colour only when `useColor` says
 * so (#710). The prefixes go to stdout, so stdout's own terminal state decides.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProcessManager, useColor } from "../process-manager.js";

describe("useColor", () => {
	it.each([
		{ noColor: false, env: {}, isTTY: true, expected: true },
		{ noColor: true, env: {}, isTTY: true, expected: false },
		{ noColor: false, env: { NO_COLOR: "1" }, isTTY: true, expected: false },
		{ noColor: false, env: { NO_COLOR: "" }, isTTY: true, expected: false },
		{ noColor: false, env: {}, isTTY: false, expected: false },
		{ noColor: true, env: { NO_COLOR: "1" }, isTTY: false, expected: false },
	])("$noColor / $env / isTTY $isTTY -> $expected", ({ expected, ...input }) => {
		expect(useColor(input)).toBe(expected);
	});
});

describe("ProcessManager log prefixes", () => {
	const stdoutTTY = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
	let projectDir: string;
	let printed: string[];
	let pm: ProcessManager;

	beforeEach(() => {
		projectDir = mkdtempSync(join(tmpdir(), "launchfile-color-"));
		printed = [];
		vi.stubEnv("NO_COLOR", undefined);
		Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
		vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
			printed.push(String(chunk));
			return true;
		});
		vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
			printed.push(`${args.join(" ")}\n`);
		});
	});

	afterEach(async () => {
		await pm.stopAll();
		vi.restoreAllMocks();
		vi.unstubAllEnvs();
		if (stdoutTTY) Object.defineProperty(process.stdout, "isTTY", stdoutTTY);
		else Reflect.deleteProperty(process.stdout, "isTTY");
		rmSync(projectDir, { recursive: true, force: true });
	});

	async function runBoth(noColor: boolean): Promise<string> {
		pm = new ProcessManager(projectDir, { noColor });
		pm.register("web", { command: "echo hello", env: {}, cwd: projectDir });
		pm.register("worker", { command: "echo hello", env: {}, cwd: projectDir });
		await pm.startAll();
		return printed.join("");
	}

	it("writes no escape codes with noColor, and keeps the padding", async () => {
		const out = await runBoth(true);
		expect(out).not.toContain("\x1b");
		expect(out).toContain("[web   ] hello\n");
		expect(out).toContain("[worker] hello\n");
		expect(out).toContain("[web   ] Process exited (exit code 0)\n");
	});

	it("colours the prefix on a terminal otherwise", async () => {
		const out = await runBoth(false);
		expect(out).toContain("\x1b[36m[web   ]\x1b[0m hello\n");
		expect(out).toContain("\x1b[36m[web   ]\x1b[0m Process exited (exit code 0)\n");
	});
});
