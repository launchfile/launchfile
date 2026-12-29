/**
 * `--no-color` and `NO_COLOR` reach the native provider from the built CLI
 * (#710). A module hook replaces `@launchfile/macos-dev` with a stub that
 * prints the options it receives, so nothing is launched.
 */

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

const CLI = join(resolve(import.meta.dirname, "..", ".."), "dist", "cli.js");

let root: string;

beforeAll(() => {
	root = mkdtempSync(join(tmpdir(), "lf-no-color-"));
	mkdirSync(join(root, "app"));
	writeFileSync(join(root, "app", "Launchfile"), "name: colors\n");
	writeFileSync(
		join(root, "provider.mjs"),
		'export const launchUp = async (opts) => { console.log("OPTS " + JSON.stringify(opts)); };\n',
	);
	writeFileSync(
		join(root, "hooks.mjs"),
		`export const resolve = (specifier, context, next) =>
	specifier === "@launchfile/macos-dev"
		? { url: ${JSON.stringify(pathToFileURL(join(root, "provider.mjs")).href)}, shortCircuit: true }
		: next(specifier, context);
`,
	);
	writeFileSync(
		join(root, "register.mjs"),
		'import { register } from "node:module";\nregister("./hooks.mjs", import.meta.url);\n',
	);
});

/** The `noColor` option the provider receives; stdout and stderr are pipes. */
function noColorFor(argv: string[], env: Record<string, string> = {}): unknown {
	const { NO_COLOR: _, ...inherited } = process.env;
	const stdout = execFileSync(
		"node",
		["--import", pathToFileURL(join(root, "register.mjs")).href, CLI, ...argv],
		{ encoding: "utf8", env: { ...inherited, HOME: root, ...env }, stdio: "pipe" },
	);
	const line = stdout.split("\n").find((l) => l.startsWith("OPTS "));
	return (JSON.parse(line!.slice("OPTS ".length)) as { noColor?: unknown }).noColor;
}

describe("--no-color reaches the native provider (built CLI, #710)", () => {
	it.each([["up", "--native"], ["dev"]])("passes noColor: true for %s with --no-color", (verb, ...flags) => {
		const argv = [verb, join(root, "app"), ...flags, "--dry-run", "--no-color"];
		expect(noColorFor(argv)).toBe(true);
	});

	it("passes noColor: true when NO_COLOR is set", () => {
		expect(
			noColorFor(["up", join(root, "app"), "--native", "--dry-run"], { NO_COLOR: "1" }),
		).toBe(true);
	});

	it("passes false for a piped stderr alone: the provider checks its own stdout", () => {
		expect(noColorFor(["up", join(root, "app"), "--native", "--dry-run"])).toBe(false);
	});
});
