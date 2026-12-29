/**
 * Argument-parsing rules (#248): a value-taking flag's value must never be
 * read as a positional, and the `--flag=value` spelling must parse — it is
 * the form the CLI roadmap's UC4 itself uses.
 */

import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
	BOOLEAN_FLAGS,
	flagPresent,
	getFlagValue,
	getFlagValues,
	getPositional,
	hasFlag,
	longFormsOf,
	parseComponentNames,
	parseStoragePairs,
	SHORT_FLAGS,
	selectorRefusal,
	suggestFlag,
	unknownFlags,
	VALUE_FLAGS,
	valuedBooleanFlag,
} from "../cli-args.js";

describe("getPositional (#248)", () => {
	it("skips the value of a value-taking flag", () => {
		const args = ["up", "--name", "foo"];
		expect(getPositional(args, 0)).toBe("up");
		// `foo` is --name's value, not the up target.
		expect(getPositional(args, 1)).toBeUndefined();
	});

	it("still finds a positional placed after a value-taking flag", () => {
		const args = ["up", "--name", "foo", "./app"];
		expect(getPositional(args, 0)).toBe("up");
		expect(getPositional(args, 1)).toBe("./app");
	});

	it("covers --component the same way", () => {
		const args = ["bootstrap", "--component", "web", "ghost"];
		expect(getPositional(args, 1)).toBe("ghost");
	});

	it("treats --flag=value as a single token needing no skip", () => {
		const args = ["up", "--name=foo", "./app"];
		expect(getPositional(args, 1)).toBe("./app");
		expect(getPositional(["up", "--name=foo"], 1)).toBeUndefined();
	});

	it("does not skip the token after a boolean flag", () => {
		const args = ["up", "--dry-run", "ghost"];
		expect(getPositional(args, 1)).toBe("ghost");
	});

	it("skips the --url value so a public URL is never the up target (D-58)", () => {
		const args = ["up", "--url", "https://x.example.com"];
		expect(getPositional(args, 0)).toBe("up");
		expect(getPositional(args, 1)).toBeUndefined();
		expect(getPositional(["up", "--url", "https://x.example.com", "ghost"], 1)).toBe("ghost");
	});

	it("skips --components values so a name is never the up target (D-41)", () => {
		const args = ["up", "--components", "web"];
		expect(getPositional(args, 0)).toBe("up");
		// `web` is the selector's value; the target stays the cwd.
		expect(getPositional(args, 1)).toBeUndefined();
		expect(getPositional(["up", "--components", "web", "ghost"], 1)).toBe("ghost");
	});

	it("skips --storage values so a pair is never the up target (D-50)", () => {
		const args = ["up", "--storage", "music=/srv/music", "--storage", "books=/srv/books"];
		expect(getPositional(args, 0)).toBe("up");
		expect(getPositional(args, 1)).toBeUndefined();
		expect(getPositional(["up", "--storage", "music=/x", "ghost"], 1)).toBe("ghost");
	});
});

describe("getFlagValues (repeatable --storage, D-50)", () => {
	it("collects every occurrence, in order", () => {
		const args = ["up", "--storage", "music=/a", "--storage", "books=/b"];
		expect(getFlagValues(args, "storage")).toEqual(["music=/a", "books=/b"]);
	});

	it("reads the inline --flag=value form too, mixed with the separate form", () => {
		const args = ["up", "--storage=music=/a", "--storage", "books=/b"];
		expect(getFlagValues(args, "storage")).toEqual(["music=/a", "books=/b"]);
	});

	it("returns an empty list when the flag is absent", () => {
		expect(getFlagValues(["up"], "storage")).toEqual([]);
	});
});

describe("parseStoragePairs (D-50)", () => {
	it("splits each pair on the first = only", () => {
		expect(parseStoragePairs(["music=/srv/music", "web.books=/x=y"])).toEqual({
			music: "/srv/music",
			"web.books": "/x=y",
		});
	});

	it("rejects a pair with no =", () => {
		expect(() => parseStoragePairs(["music"])).toThrow('Invalid --storage value "music"');
	});

	it("rejects an empty volume name or an empty path", () => {
		expect(() => parseStoragePairs(["=/srv/music"])).toThrow("Invalid --storage value");
		expect(() => parseStoragePairs(["music="])).toThrow("Invalid --storage value");
	});

	it("rejects a duplicate key instead of silently picking one", () => {
		expect(() => parseStoragePairs(["music=/a", "music=/b"])).toThrow(
			'Duplicate --storage key "music"',
		);
	});
});

describe("getFlagValue", () => {
	it("reads the separate-token form", () => {
		expect(getFlagValue(["up", "--name", "foo"], "name")).toBe("foo");
	});

	it("reads the --flag=value form (UC4's spelling)", () => {
		expect(getFlagValue(["up", "--name=ghost-test"], "name")).toBe("ghost-test");
	});

	it("returns undefined when the flag is absent or has no value", () => {
		expect(getFlagValue(["up"], "name")).toBeUndefined();
		expect(getFlagValue(["up", "--name"], "name")).toBeUndefined();
	});
});

describe("hasFlag", () => {
	it("matches the long form and the one tabled short alias", () => {
		expect(hasFlag(["logs", "--follow"], "follow")).toBe(true);
		expect(hasFlag(["logs", "-f"], "follow")).toBe(true);
		expect(hasFlag(["logs"], "follow")).toBe(false);
		expect(hasFlag(["-h"], "help")).toBe(true);
		expect(hasFlag(["-v"], "version")).toBe(true);
	});

	it("derives no alias from a flag's first letter (#529)", () => {
		// The data-loss path: `down -d` read as --destroy, `up -d` as three flags at once.
		for (const flag of ["docker", "detach", "detached", "destroy", "dry-run"]) {
			expect(hasFlag(["up", "-d"], flag)).toBe(false);
			expect(hasFlag(["down", "-d"], flag)).toBe(false);
		}
		expect(hasFlag(["up", "-n"], "native")).toBe(false);
		expect(hasFlag(["up", "-n"], "no-color")).toBe(false);
		expect(hasFlag(["diagnose", "-j"], "json")).toBe(false);
		expect(hasFlag(["validate", "-q"], "quiet")).toBe(false);
		expect(hasFlag(["bootstrap", "-r"], "reveal")).toBe(false);
	});
});

describe("SHORT_FLAGS (#529)", () => {
	it("holds -f, -h and -v and nothing else", () => {
		expect([...SHORT_FLAGS.entries()]).toEqual([
			["f", "follow"],
			["h", "help"],
			["v", "version"],
		]);
	});

	it("maps every alias onto a declared boolean flag", () => {
		for (const long of SHORT_FLAGS.values()) expect(BOOLEAN_FLAGS.has(long)).toBe(true);
	});

	/**
	 * The help text is the operator's only list of aliases: it must name
	 * every one the table holds and none the table lacks.
	 */
	it("is exactly the set of aliases the help text lists", () => {
		const source = readFileSync(resolve(import.meta.dirname, "..", "cli.ts"), "utf-8");
		const listed = new Map<string, string>();
		for (const [, long, short] of source.matchAll(/^ {2}--([a-z-]+), -([a-z])\b/gm)) {
			if (long && short) listed.set(short, long);
		}
		expect([...listed.entries()].sort()).toEqual([...SHORT_FLAGS.entries()].sort());
	});
});

describe("longFormsOf (#529)", () => {
	it("lists every declared flag that starts with the letters, sorted", () => {
		expect(longFormsOf("d")).toEqual(["destroy", "detach", "detached", "docker", "dry-run"]);
		expect(longFormsOf("n")).toEqual(["name", "native", "no-color"]);
		expect(longFormsOf("r")).toEqual(["reveal"]);
		expect(longFormsOf("x")).toEqual([]);
		expect(longFormsOf("df")).toEqual([]);
	});
});

describe("flagPresent", () => {
	it("matches the bare and inline long forms only", () => {
		expect(flagPresent(["up", "--name"], "name")).toBe(true);
		expect(flagPresent(["up", "--name=a"], "name")).toBe(true);
		expect(flagPresent(["up", "-n"], "name")).toBe(false);
		expect(flagPresent(["up"], "name")).toBe(false);
	});
});

describe("launchfile up --name with no value (built CLI)", () => {
	const CLI = join(resolve(import.meta.dirname, "..", ".."), "dist", "cli.js");

	function run(cliArgs: string[]): { output: string; exitCode: number } {
		try {
			const output = execFileSync("node", [CLI, ...cliArgs], {
				encoding: "utf-8",
				stdio: ["ignore", "pipe", "pipe"],
			});
			return { output, exitCode: 0 };
		} catch (err) {
			const e = err as { stdout?: string; stderr?: string; status?: number };
			return { output: `${e.stdout ?? ""}${e.stderr ?? ""}`, exitCode: e.status ?? 1 };
		}
	}

	it("errors instead of silently launching the unnamed instance", () => {
		for (const argv of [
			["up", "--dry-run", "--name"],
			["up", "--name", "--dry-run"],
			["up", "--name=", "--dry-run"],
		]) {
			const { output, exitCode } = run(argv);
			expect(exitCode).toBe(1);
			expect(output).toContain("--name requires a value");
		}
	});
});

describe("parseComponentNames (--components, D-41)", () => {
	it("splits a comma-separated value", () => {
		expect(parseComponentNames(["web,api"])).toEqual(["web", "api"]);
	});

	it("composes repeated flags with comma lists, in order", () => {
		expect(parseComponentNames(["web,api", "worker"])).toEqual(["web", "api", "worker"]);
	});

	it("trims spacing and drops blanks and duplicates", () => {
		expect(parseComponentNames([" web , ,api", "web"])).toEqual(["web", "api"]);
	});

	it("returns no names for an empty value — D-41's select-nothing means all", () => {
		expect(parseComponentNames([""])).toEqual([]);
		expect(parseComponentNames([])).toEqual([]);
	});
});

describe("selectorRefusal (D-41, #232)", () => {
	it("refuses both spellings on a verb that acts on the whole deployment", () => {
		for (const argv of [
			["down", "--components", "web"],
			["down", "--components=web"],
			["down", "--component", "web"],
		]) {
			const lines = selectorRefusal(argv, "down", "stops the whole deployment");
			expect(lines).toBeDefined();
			expect(lines?.[0]).toContain("`down` stops the whole deployment");
		}
	});

	it("names the spelling typed and the verb that spelling belongs to", () => {
		const plural = selectorRefusal(["down", "--components", "web"], "down", "x");
		const singular = selectorRefusal(["down", "--component", "web"], "down", "x");
		expect(plural?.[0]).toContain("--components selects which components `up`/`dev` start");
		expect(singular?.[0]).toContain("--component limits `bootstrap` to a single component");
	});

	it("names --components when both spellings appear, whatever the argv order", () => {
		for (const argv of [
			["down", "--components", "web", "--component", "api"],
			["down", "--component", "api", "--components", "web"],
			["status", "--component=api", "--components=web"],
		]) {
			const lines = selectorRefusal(argv, "down", "x");
			expect(lines?.[0]).toMatch(/^--components selects/);
		}
	});

	it("stays out of the way when no selector is given", () => {
		expect(selectorRefusal(["down", "--destroy"], "down", "x")).toBeUndefined();
		expect(selectorRefusal(["status"], "status", "x")).toBeUndefined();
	});
});

describe("down/status refuse a selector rather than swallowing it (built CLI)", () => {
	const CLI = join(resolve(import.meta.dirname, "..", ".."), "dist", "cli.js");

	function run(cliArgs: string[]): { output: string; exitCode: number } {
		try {
			const output = execFileSync("node", [CLI, ...cliArgs], {
				encoding: "utf-8",
				stdio: ["ignore", "pipe", "pipe"],
			});
			return { output, exitCode: 0 };
		} catch (err) {
			const e = err as { stdout?: string; stderr?: string; status?: number };
			return { output: `${e.stdout ?? ""}${e.stderr ?? ""}`, exitCode: e.status ?? 1 };
		}
	}

	// `--components` is in the global VALUE_FLAGS table, so it parses on every
	// verb. Without the refusal, `down --destroy --components web` would drop
	// `web` and destroy the whole app the operator was narrowing.
	it("exits 1 and never reaches the provider", () => {
		for (const argv of [
			["down", "--components", "web"],
			["down", "--destroy", "--components", "web"],
			["down", "--component", "web"],
			["status", "--components", "web"],
			["status", "--components=web"],
		]) {
			const { output, exitCode } = run(argv);
			expect(exitCode).toBe(1);
			expect(output).toMatch(/^--components?\s/);
			// Nothing was resolved, stopped, or reported behind the ignored flag.
			expect(output).not.toContain("No deployment");
		}
	});
});

describe("--reveal on bootstrap (D-62): exact long form, no alias, no value", () => {
	it("is present only as the literal --reveal token", () => {
		expect(flagPresent(["bootstrap", "ghost", "--reveal"], "reveal")).toBe(true);
		expect(flagPresent(["bootstrap", "--reveal", "ghost"], "reveal")).toBe(true);
		expect(flagPresent(["bootstrap", "ghost"], "reveal")).toBe(false);
	});

	it("has no short alias", () => {
		expect(flagPresent(["bootstrap", "ghost", "-r"], "reveal")).toBe(false);
	});

	it("consumes no positional — the target after it is still the target", () => {
		const args = ["bootstrap", "--reveal", "ghost"];
		expect(getPositional(args, 0)).toBe("bootstrap");
		expect(getPositional(args, 1)).toBe("ghost");
	});
});

describe("valuedBooleanFlag (#485)", () => {
	it("accepts the bare form of every boolean flag", () => {
		for (const flag of BOOLEAN_FLAGS) {
			const args = ["up", `--${flag}`];
			expect(valuedBooleanFlag(args)).toBeUndefined();
			expect(hasFlag(args, flag)).toBe(true);
			expect(flagPresent(args, flag)).toBe(true);
		}
	});

	it("names a boolean flag written as --flag=false", () => {
		for (const flag of BOOLEAN_FLAGS) {
			expect(valuedBooleanFlag(["up", `--${flag}=false`])).toBe(flag);
		}
	});

	it("names a boolean flag written as --flag=true", () => {
		for (const flag of BOOLEAN_FLAGS) {
			expect(valuedBooleanFlag(["up", `--${flag}=true`])).toBe(flag);
		}
	});

	it("names a boolean flag written with an empty value", () => {
		expect(valuedBooleanFlag(["bootstrap", "ghost", "--reveal="])).toBe(
			"reveal",
		);
	});

	it("leaves the =-form of a value flag alone", () => {
		for (const flag of VALUE_FLAGS) {
			expect(valuedBooleanFlag(["up", `--${flag}=x`])).toBeUndefined();
		}
		expect(valuedBooleanFlag([])).toBeUndefined();
		expect(
			valuedBooleanFlag(["up", "--storage", "music=/srv/music"]),
		).toBeUndefined();
	});

	it("ignores a positional that happens to contain an =", () => {
		expect(valuedBooleanFlag(["up", "KEY=value"])).toBeUndefined();
		expect(valuedBooleanFlag(["up", "-json=false"])).toBeUndefined();
	});

	it("returns the first offender when several appear", () => {
		expect(valuedBooleanFlag(["up", "--dry-run=true", "--json=false"])).toBe(
			"dry-run",
		);
	});
});

describe("the flag tables cover cli.ts exactly (#485)", () => {
	it("declares no flag in both tables", () => {
		const both = [...BOOLEAN_FLAGS].filter((flag) => VALUE_FLAGS.has(flag));
		expect(both).toEqual([]);
	});

	/**
	 * A flag cli.ts reads but neither table names inherits #485's bug: an
	 * unlisted boolean silently accepts an ignored value. Reading the source is
	 * what makes the next flag added fail here rather than in an operator's CI log.
	 */
	it("names every long flag cli.ts reads in exactly one table", () => {
		const source = readFileSync(
			resolve(import.meta.dirname, "..", "cli.ts"),
			"utf-8",
		);
		const calls =
			/\b(?:args)?(?:[hH]asFlag|[fF]lagPresent|[gG]etFlagValues?)\(\s*(?:args,\s*)?"([^"]+)"/g;
		const read = new Set<string>();
		for (const [, flag] of source.matchAll(calls)) if (flag) read.add(flag);

		expect(read.size).toBeGreaterThan(0);
		const unlisted = [...read].filter(
			(flag) => !BOOLEAN_FLAGS.has(flag) && !VALUE_FLAGS.has(flag),
		);
		expect(unlisted).toEqual([]);
	});
});

describe("launchfile --flag=value on a boolean flag (built CLI, #485)", () => {
	const CLI = join(resolve(import.meta.dirname, "..", ".."), "dist", "cli.js");

	function run(cliArgs: string[]): { output: string; exitCode: number } {
		try {
			const output = execFileSync("node", [CLI, ...cliArgs], {
				encoding: "utf-8",
				stdio: ["ignore", "pipe", "pipe"],
			});
			return { output, exitCode: 0 };
		} catch (err) {
			const e = err as { stdout?: string; stderr?: string; status?: number };
			return {
				output: `${e.stdout ?? ""}${e.stderr ?? ""}`,
				exitCode: e.status ?? 1,
			};
		}
	}

	it.each([...BOOLEAN_FLAGS])("refuses a value on --%s", (flag) => {
		for (const value of ["false", "true"]) {
			const { output, exitCode } = run(["up", `--${flag}=${value}`]);
			expect(exitCode).toBe(1);
			expect(output).toContain(`--${flag} takes no value, e.g. --${flag}`);
		}
	});

	it("refuses before dispatch, so bootstrap never prints the sensitive capture (D-62)", () => {
		const { output, exitCode } = run(["bootstrap", "ghost", "--reveal=false"]);
		expect(exitCode).toBe(1);
		expect(output).toContain("--reveal takes no value, e.g. --reveal");
	});

	it("still accepts the =-form of a value flag", () => {
		const { output } = run(["schema", "--schema-path=/nope/schema.json"]);
		expect(output).not.toContain("takes no value");
	});
});

describe("unknownFlags (#510)", () => {
	it("reports an unknown flag in the --flag value form", () => {
		expect(unknownFlags(["up", ".", "--docker", "--totally-bogus-flag", "xyz"])).toEqual([
			"--totally-bogus-flag",
		]);
	});

	it("reports an unknown flag in the --flag=value form", () => {
		expect(unknownFlags(["up", ".", "--totally-bogus-flag=xyz"])).toEqual([
			"--totally-bogus-flag",
		]);
	});

	it("accepts every name in both tables, in every spelling cli.ts reads", () => {
		for (const flag of VALUE_FLAGS) {
			expect(unknownFlags(["up", `--${flag}`, "value"])).toEqual([]);
			expect(unknownFlags(["up", `--${flag}=value`])).toEqual([]);
		}
		for (const flag of BOOLEAN_FLAGS) {
			expect(unknownFlags(["up", `--${flag}`])).toEqual([]);
		}
	});

	it("does not report a value-flag's value that starts with --", () => {
		// `--name`'s own refusal owns this case: the token is its value, not a flag.
		expect(unknownFlags(["up", "--name", "--bogus"])).toEqual([]);
		expect(unknownFlags(["up", "--url", "--dry-run"])).toEqual([]);
	});

	it("judges flags only — positionals and tabled short aliases pass", () => {
		expect(unknownFlags(["up", "ghost", "KEY=value", "-f", "-h", "-v"])).toEqual([]);
		expect(unknownFlags([])).toEqual([]);
	});

	it("reports a single-dash token outside SHORT_FLAGS, as typed (#529)", () => {
		expect(unknownFlags(["up", "-d", "."])).toEqual(["-d"]);
		expect(unknownFlags(["down", "-d"])).toEqual(["-d"]);
		expect(unknownFlags(["up", "-n"])).toEqual(["-n"]);
		expect(unknownFlags(["up", "-x"])).toEqual(["-x"]);
		expect(unknownFlags(["up", "-df"])).toEqual(["-df"]);
		expect(unknownFlags(["bootstrap", "-r"])).toEqual(["-r"]);
	});

	it("leaves a bare - alone and skips a value-position single-dash token (#529)", () => {
		expect(unknownFlags(["validate", "-"])).toEqual([]);
		for (const flag of VALUE_FLAGS) {
			// `--flag`'s own missing-value check owns the token; it is not judged here.
			expect(unknownFlags(["up", `--${flag}`, "-x"])).toEqual([]);
		}
		expect(unknownFlags(["up", "--name=-x"])).toEqual([]);
	});

	it("is one allowlist for every verb — a declared flag a verb does not read is not unknown", () => {
		expect(unknownFlags(["up", "--url", "https://x.example.com"])).toEqual([]);
		expect(unknownFlags(["down", "--url", "https://x.example.com"])).toEqual([]);
		expect(unknownFlags(["schema", "--url=https://x.example.com"])).toEqual([]);
		expect(unknownFlags(["inspect", "--jsonn"])).toEqual(["--jsonn"]);
	});

	it("names the flag that would otherwise make xyz the up target", () => {
		const args = ["up", "--totally-bogus-flag", "xyz", "."];
		// Without the refusal, getPositional reads the unknown flag's value as the target.
		expect(getPositional(args, 1)).toBe("xyz");
		expect(unknownFlags(args)).toEqual(["--totally-bogus-flag"]);
	});

	it("returns every unknown flag in argv order", () => {
		expect(unknownFlags(["up", "--storagex", "a=b", "--env", "FOO=bar"])).toEqual([
			"--storagex",
			"--env",
		]);
	});
});

describe("suggestFlag (#510)", () => {
	it("suggests the one declared flag within edit distance 2", () => {
		expect(suggestFlag("compnent")).toBe("component");
		expect(suggestFlag("storagex")).toBe("storage");
		expect(suggestFlag("jsonn")).toBe("json");
		expect(suggestFlag("detac")).toBe("detach");
	});

	it("suggests on a prefix match in either direction", () => {
		expect(suggestFlag("stor")).toBe("storage");
		expect(suggestFlag("storage-dir")).toBe("storage");
	});

	it("suggests nothing when no declared flag is near", () => {
		expect(suggestFlag("env")).toBeUndefined();
		expect(suggestFlag("totally-bogus-flag")).toBeUndefined();
	});

	it("suggests nothing when several declared flags fit equally", () => {
		// `d` is a prefix of five flags; docker and detach are equally near.
		expect(suggestFlag("d")).toBeUndefined();
		expect(suggestFlag("detache")).toBeUndefined(); // detach vs detached, both 1 away
	});

	it("picks the nearest of several prefix matches when one is nearer", () => {
		// `n` is a prefix of name, native and no-color; name is nearest.
		expect(suggestFlag("n")).toBe("name");
	});
});

describe("launchfile with an unknown long flag (built CLI, #510)", () => {
	const CLI = join(resolve(import.meta.dirname, "..", ".."), "dist", "cli.js");

	function run(cliArgs: string[]): { stdout: string; stderr: string; exitCode: number } {
		try {
			const stdout = execFileSync("node", [CLI, ...cliArgs], {
				encoding: "utf-8",
				stdio: ["ignore", "pipe", "pipe"],
			});
			return { stdout, stderr: "", exitCode: 0 };
		} catch (err) {
			const e = err as { stdout?: string; stderr?: string; status?: number };
			return { stdout: e.stdout ?? "", stderr: e.stderr ?? "", exitCode: e.status ?? 1 };
		}
	}

	it("refuses up . --docker --totally-bogus-flag xyz on stderr with exit 1, no suggestion", () => {
		const { stdout, stderr, exitCode } = run([
			"up",
			".",
			"--docker",
			"--totally-bogus-flag",
			"xyz",
		]);
		expect(exitCode).toBe(1);
		expect(stderr).toContain("no such flag --totally-bogus-flag\n");
		expect(stderr).not.toContain("did you mean");
		expect(stderr).toContain("Run `launchfile --help` for usage.");
		expect(stdout).toBe("");
	});

	it("names the nearest declared flag for a typo", () => {
		const { stderr, exitCode } = run(["up", ".", "--docker", "--storagex", "vol=/tmp"]);
		expect(exitCode).toBe(1);
		expect(stderr).toContain("no such flag --storagex — did you mean --storage?");
	});

	it("refuses on every verb, not only the deploying ones", () => {
		const { stderr, exitCode } = run(["inspect", "--jsonn"]);
		expect(exitCode).toBe(1);
		expect(stderr).toContain("no such flag --jsonn — did you mean --json?");
	});

	it("refuses before --version and --help are honoured", () => {
		for (const argv of [["--bogus", "--version"], ["up", "--bogus", "--help"]]) {
			const { stdout, stderr, exitCode } = run(argv);
			expect(exitCode).toBe(1);
			expect(stderr).toContain("no such flag --bogus");
			expect(stdout).toBe("");
		}
	});

	it("passes a declared flag on a verb that does not read it (one allowlist)", () => {
		const { stderr } = run(["schema", "--url", "https://x.example.com", "--schema-path", "/nope"]);
		expect(stderr).not.toContain("no such flag");
	});

	it("prints a flag name containing a newline as one escaped stderr line (#545)", () => {
		const { stderr, exitCode } = run(["up", ".", "--evil\n✓ deployed"]);
		expect(exitCode).toBe(1);
		const [first, second] = stderr.split("\n");
		expect(first).toBe("no such flag --evil\\n✓ deployed");
		expect(second).toBe("Run `launchfile --help` for usage.");
	});
});

describe("launchfile echoes argv to stderr escaped (built CLI, #545)", () => {
	const CLI = join(resolve(import.meta.dirname, "..", ".."), "dist", "cli.js");

	function run(cliArgs: string[]): { stdout: string; stderr: string; exitCode: number } {
		try {
			const stdout = execFileSync("node", [CLI, ...cliArgs], {
				encoding: "utf-8",
				stdio: ["ignore", "pipe", "pipe"],
			});
			return { stdout, stderr: "", exitCode: 0 };
		} catch (err) {
			const e = err as { stdout?: string; stderr?: string; status?: number };
			return { stdout: e.stdout ?? "", stderr: e.stderr ?? "", exitCode: e.status ?? 1 };
		}
	}

	it("strips an ANSI escape from an unknown flag name", () => {
		const { stdout, stderr, exitCode } = run(["inspect", "--\x1b[2Jbogus\x1b[31m"]);
		expect(exitCode).toBe(1);
		expect(stderr).not.toContain("\x1b");
		expect(stderr).toContain("no such flag --");
		expect(stderr).toContain("bogus");
		expect(stdout).toBe("");
	});

	it("refuses a bare -- and names the empty flag name", () => {
		const { stdout, stderr, exitCode } = run(["up", ".", "--"]);
		expect(exitCode).toBe(1);
		expect(stderr).toBe(
			"no such flag: `--` has an empty flag name\nRun `launchfile --help` for usage.\n",
		);
		expect(stdout).toBe("");
	});

	it("prints an unknown command containing a newline as one escaped stderr line", () => {
		const { stdout, stderr, exitCode } = run(["evil\n✓ deployed"]);
		expect(exitCode).toBe(1);
		expect(stderr).toBe(
			"Unknown command: evil\\n✓ deployed\nRun `launchfile --help` for usage.\n",
		);
		expect(stdout).toBe("");
	});

	it("strips an ANSI escape from an unknown command", () => {
		const { stderr, exitCode } = run(["\x1b[2Jbogus"]);
		expect(exitCode).toBe(1);
		expect(stderr).not.toContain("\x1b");
		expect(stderr).toContain("Unknown command: ");
		expect(stderr).toContain("bogus");
	});
});

describe("launchfile with a single-dash token (built CLI, #529)", () => {
	const CLI = join(resolve(import.meta.dirname, "..", ".."), "dist", "cli.js");

	function run(cliArgs: string[]): { stdout: string; stderr: string; exitCode: number } {
		try {
			const stdout = execFileSync("node", [CLI, ...cliArgs], {
				encoding: "utf-8",
				stdio: ["ignore", "pipe", "pipe"],
			});
			return { stdout, stderr: "", exitCode: 0 };
		} catch (err) {
			const e = err as { stdout?: string; stderr?: string; status?: number };
			return { stdout: e.stdout ?? "", stderr: e.stderr ?? "", exitCode: e.status ?? 1 };
		}
	}

	it("refuses up -d and down -d, spelling out every d flag, exit 1", () => {
		for (const argv of [["up", "-d", "."], ["down", "-d"], ["dev", "-d"]]) {
			const { stdout, stderr, exitCode } = run(argv);
			expect(exitCode).toBe(1);
			expect(stderr).toContain(
				"no such flag -d — spell the flag out: --destroy, --detach, --detached, --docker, --dry-run\n",
			);
			expect(stderr).toContain("Run `launchfile --help` for usage.");
			expect(stdout).toBe("");
		}
	});

	it("names the one long form when only one fits", () => {
		const { stderr, exitCode } = run(["bootstrap", "-r"]);
		expect(exitCode).toBe(1);
		expect(stderr).toContain("no such flag -r — did you mean --reveal?\n");
	});

	it("refuses an unknown -x with no hint, before --help is honoured", () => {
		const { stdout, stderr, exitCode } = run(["up", "-x", "--help"]);
		expect(exitCode).toBe(1);
		expect(stderr).toContain("no such flag -x\n");
		expect(stderr).not.toContain("did you mean");
		expect(stderr).not.toContain("spell the flag out");
		expect(stdout).toBe("");
	});

	it("prints the refused token with control characters stripped", () => {
		const { stderr, exitCode } = run(["up", "-x\u001b[31m\nfake line"]);
		expect(exitCode).toBe(1);
		expect(stderr).toContain("no such flag -x\\nfake line\n");
		expect(stderr).not.toContain("\u001b");
	});

	it("honours -h and -v", () => {
		const help = run(["-h"]);
		expect(help.exitCode).toBe(0);
		expect(help.stdout).toContain("--help, -h");
		expect(help.stdout).toContain("--version, -v");
		expect(help.stdout).toContain("--follow, -f");
		const version = run(["-v"]);
		expect(version.exitCode).toBe(0);
		expect(version.stdout).toMatch(/^launchfile \d+\.\d+\.\d+/);
	});

	it("passes -f through the refusal", () => {
		const { stdout, stderr, exitCode } = run(["logs", "-f", "--help"]);
		expect(exitCode).toBe(0);
		expect(stderr).not.toContain("no such flag");
		expect(stdout).toContain("Usage:");
	});
});

describe("launchfile escapes argv and saved state in every stderr echo (built CLI, #695)", () => {
	const CLI = join(resolve(import.meta.dirname, "..", ".."), "dist", "cli.js");
	const MACOS_DIST = resolve(
		import.meta.dirname, "..", "..", "..", "..", "providers", "macos-dev", "dist", "index.js",
	);
	const HOSTILE = ["foo\nX", "\x1b[2J"] as const;
	const root = mkdtempSync(join(tmpdir(), "lf-695-"));
	afterAll(() => rmSync(root, { recursive: true, force: true }));

	/** A HOME with a deployment index in it, so state-file echoes are reachable. */
	function homeWith(deployments: Record<string, Record<string, unknown>>): string {
		const home = mkdtempSync(join(root, "home-"));
		const dir = join(home, ".launchfile", "deployments");
		mkdirSync(dir, { recursive: true });
		const entries = Object.fromEntries(
			Object.entries(deployments).map(([id, entry]) => [
				id,
				{
					appName: "app",
					provider: "docker",
					source: "/srv/app",
					sourceType: "local",
					name: null,
					port: null,
					status: "up",
					createdAt: "2026-10-05T00:00:00.000Z",
					updatedAt: "2026-10-05T00:00:00.000Z",
					...entry,
				},
			]),
		);
		writeFileSync(join(dir, "index.json"), JSON.stringify({ version: 1, deployments: entries }));
		return home;
	}

	/** Run with an isolated HOME; return the non-empty stderr lines. */
	function stderrLines(cliArgs: string[], home: string): { lines: string[]; exitCode: number } {
		try {
			execFileSync("node", [CLI, ...cliArgs], {
				encoding: "utf-8",
				stdio: ["ignore", "pipe", "pipe"],
				env: { ...process.env, HOME: home },
			});
			return { lines: [], exitCode: 0 };
		} catch (err) {
			const e = err as { stderr?: string; status?: number };
			return {
				lines: (e.stderr ?? "").split("\n").filter((line) => line !== ""),
				exitCode: e.status ?? 1,
			};
		}
	}

	interface Site {
		site: string;
		/** argv and HOME for one hostile value. */
		run: (bad: string) => { argv: string[]; home: string };
		/** The stderr line that carries the echo. */
		echo: (shown: string) => string;
		/** Every stderr line the refusal prints. */
		lineCount: number;
		/** The site is reachable only on this host. */
		skip?: boolean;
	}

	const empty = (): string => homeWith({});

	/** A file with the hostile text in its name, holding no valid Launchfile. */
	function fileNamed(bad: string): string {
		const path = join(root, `file-${bad}`);
		writeFileSync(path, "name: 1\n");
		return path;
	}

	/** A one-component app the `--components` selector can be checked against. */
	const app = join(root, "app");
	mkdirSync(app);
	writeFileSync(join(app, "Launchfile"), "version: launch/v1\nname: app\nimage: alpine:3.20\n");

	/** An app whose one component carries the hostile text in its name. */
	function appWithComponent(bad: string): string {
		const dir = mkdtempSync(join(root, "named-"));
		const launch = {
			version: "launch/v1",
			name: "app",
			components: { [`c-${bad}`]: { image: "alpine:3.20" } },
		};
		writeFileSync(join(dir, "Launchfile"), JSON.stringify(launch));
		return dir;
	}

	const sites: Site[] = [
		{
			site: "resolve-target.ts: up target",
			run: (bad) => ({ argv: ["up", bad], home: empty() }),
			echo: (s) => `Cannot resolve "${s}".`,
			lineCount: 2,
		},
		{
			site: "resolve-target.ts: down/status target",
			run: (bad) => ({ argv: ["status", bad], home: empty() }),
			echo: (s) => `No deployment found for "${s}".`,
			lineCount: 2,
		},
		{
			site: "resolve-target.ts: ambiguous query and --name",
			run: (bad) => ({
				argv: ["status", bad],
				home: homeWith({ a1: { name: bad }, b2: { name: bad } }),
			}),
			echo: (s) => `Multiple deployments match "${s}":`,
			lineCount: 4,
		},
		{
			site: "resolve-target.ts: ambiguous rows from the index",
			run: (bad) => ({
				argv: ["status", "dup"],
				home: homeWith({ [`id-${bad}`]: { appName: "dup", source: `/srv/${bad}` }, b2: { appName: "dup" } }),
			}),
			echo: (s) => `  id-${s}  (unnamed)  /srv/${s}  `,
			lineCount: 4,
		},
		{
			site: "diagnose.ts: target",
			run: (bad) => ({ argv: ["diagnose", bad], home: empty() }),
			echo: (s) => `No captured launch failure for "${s}".`,
			lineCount: 2,
		},
		{
			site: "cli-args.ts: --storage value",
			run: (bad) => ({ argv: ["up", "--storage", bad], home: empty() }),
			echo: (s) => `Error: Invalid --storage value "${s}". Expected --storage <volume>=<host-path>, or --storage <component>.<volume>=<host-path> where the volume name is ambiguous.`,
			lineCount: 1,
		},
		{
			site: "cli-args.ts: duplicate --storage key",
			run: (bad) => ({ argv: ["up", "--storage", `${bad}=/a`, "--storage", `${bad}=/b`], home: empty() }),
			echo: (s) => `Error: Duplicate --storage key "${s}". Each volume takes one path; repeat the flag for different volumes.`,
			lineCount: 1,
		},
		{
			site: "bootstrap.ts: provider from the index",
			run: (bad) => ({ argv: ["bootstrap", "a1"], home: homeWith({ a1: { provider: bad } }) }),
			echo: (s) => `Unsupported provider: ${s}`,
			lineCount: 1,
		},
		{
			site: "bootstrap.ts: Launchfile path and fs error from the index",
			run: (bad) => ({
				argv: ["bootstrap", "a1"],
				home: homeWith({ a1: { slug: "gov695", source: `/nonexistent/${bad}` } }),
			}),
			echo: (s) => `  Underlying error: ENOENT: no such file or directory, open '/nonexistent/${s}/Launchfile'`,
			lineCount: 2,
		},
		{
			site: "resolve-target.ts: up path that does not exist",
			run: (bad) => ({ argv: ["up", `/nonexistent/${bad}`], home: empty() }),
			echo: (s) => `No such file or directory: /nonexistent/${s}`,
			lineCount: 1,
		},
		{
			site: "resolve-target.ts: up path that is not a Launchfile",
			run: (bad) => ({ argv: ["up", fileNamed(bad)], home: empty() }),
			echo: (s) => `Not a directory or a file named Launchfile: ${root}/file-${s}`,
			lineCount: 1,
		},
		{
			site: "up.ts: URL target on the native provider",
			run: (bad) => ({ argv: ["up", `https://x.example.com/${bad}`, "--native"], home: empty() }),
			echo: (s) => `The native provider launches a directory; "https://x.example.com/${s}" is a URL.`,
			lineCount: 2,
		},
		{
			site: "sdk commands.ts: validate path",
			run: (bad) => ({ argv: ["validate", `/nonexistent/${bad}`, "--no-color"], home: empty() }),
			echo: (s) => `error: File not found: /nonexistent/${s}`,
			lineCount: 1,
		},
		{
			site: "sdk commands.ts: --schema-path",
			run: (bad) => ({ argv: ["schema", "--schema-path", `/nonexistent/${bad}`, "--no-color"], home: empty() }),
			echo: (s) => `error: File not found: /nonexistent/${s}`,
			lineCount: 1,
		},
		{
			site: "sdk commands.ts: validate failure",
			run: (bad) => ({ argv: ["validate", fileNamed(bad), "--no-color"], home: empty() }),
			echo: (s) => `✗ Validation failed: ${root}/file-${s}`,
			lineCount: 2,
		},
		{
			site: "sdk commands.ts: inspect failure",
			run: (bad) => ({ argv: ["inspect", fileNamed(bad), "--no-color"], home: empty() }),
			echo: (s) => `error: Failed to parse ${root}/file-${s}`,
			lineCount: 2,
		},
		{
			site: "docker provider.ts: down with a slug from the index",
			run: (bad) => ({ argv: ["down", "d1"], home: homeWith({ d1: { slug: bad } }) }),
			echo: (s) => `No state found for "${s}".`,
			lineCount: 1,
		},
		{
			site: "docker provider.ts: logs with an app name from the index",
			run: (bad) => ({ argv: ["logs", "d1"], home: homeWith({ d1: { appName: bad } }) }),
			echo: (s) => `No state found for "${s}".`,
			lineCount: 1,
		},
		{
			site: "docker provider.ts: --components",
			run: (bad) => ({ argv: ["up", "--dry-run", "--docker", "--components", bad, app], home: empty() }),
			echo: (s) => `  - "${s}" matches no component. Available: default`,
			lineCount: 2,
		},
		{
			site: "macos-dev provider.ts: --components",
			run: (bad) => ({ argv: ["up", "--dry-run", "--native", "--components", bad, app], home: empty() }),
			echo: (s) => `  - "${s}" matches no component. Available: default`,
			lineCount: 2,
			// The macOS provider refuses to run without Homebrew before it reads
			// the selector, and the CLI loads its built `dist/`.
			skip: process.platform !== "darwin" || !existsSync(MACOS_DIST),
		},
		{
			site: "docker provider.ts: component names from the Launchfile",
			run: (bad) => ({
				argv: ["up", "--dry-run", "--docker", "--components", "nope", appWithComponent(bad)],
				home: empty(),
			}),
			echo: (s) => `  - "nope" matches no component. Available: c-${s}`,
			lineCount: 2,
		},
		{
			site: "macos-dev provider.ts: component names from the Launchfile",
			run: (bad) => ({
				argv: ["up", "--dry-run", "--native", "--components", "nope", appWithComponent(bad)],
				home: empty(),
			}),
			echo: (s) => `  - "nope" matches no component. Available: c-${s}`,
			lineCount: 2,
			skip: process.platform !== "darwin" || !existsSync(MACOS_DIST),
		},
	];

	const escaped: Record<(typeof HOSTILE)[number], string> = { "foo\nX": "foo\\nX", "\x1b[2J": "" };

	for (const { site, run, echo, lineCount, skip } of sites) {
		it.skipIf(skip ?? false).each(HOSTILE.map((bad) => [JSON.stringify(bad), bad] as const))(
			`${site}: %s prints escaped, one line per message`,
			(_label, bad) => {
				const { argv, home } = run(bad);
				const { lines, exitCode } = stderrLines(argv, home);
				expect(exitCode).toBe(1);
				expect(lines, JSON.stringify(lines)).toHaveLength(lineCount);
				expect(lines).toContain(echo(escaped[bad]));
				expect(lines.join("\n")).not.toContain("\x1b");
				if (bad.includes("\n")) expect(lines.join("\n")).toContain("\\n");
			},
		);
	}
});
