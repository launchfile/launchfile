/**
 * The `up` and `env` branches of PROVIDERS.md §10 rule 8 in this provider (D-52).
 *
 * `up` must fail by name before it provisions anything, and its operator channel
 * — the launching environment — is read EXPLICITLY, so the value reaches
 * `release` as well as `start` and shows up in `env`; the `...process.env`
 * spread on the pm2 registration is incidental inheritance that `release`
 * never sees and `env` cannot print.
 *
 * The refusal is a `LaunchError` (#663): it carries a `resolve`-phase record
 * with `unsupplied[]` — names only — under the same key the health-phase record
 * uses, so the CLI persists it for `diagnose` instead of leaving an older,
 * unrelated failure on disk. Every value the operator channel supplies is
 * registered with the redactor as it arrives, `sensitive: true` or not, before
 * the refusal (or anything after it) can capture a string (D-18).
 *
 * `env` must report an unsupplied var without emitting a bare `KEY=` line: its
 * output is designed to be `eval`'d, and an empty export re-creates the exact
 * failure the rule exists to stop.
 *
 * Only `shell.js` and `process-manager.js` are mocked — real subprocess exec
 * and a real pm2 registration have no place in a unit test. Every other
 * collaborator (`state.js`, `resources/index.js`, `port-allocator.js`,
 * `lockfile-detect.js`, `storage.js`) runs for real against a real temp
 * project directory: they're also driven for real by their own dedicated
 * test files (state.test.ts, dry-run.test.ts, ...), and `provider.js` is a
 * process-wide singleton — a module mocked here for this file's `launchUp`
 * call is mocked for every other file's calls into that same module too.
 * `resources/index.js`'s Postgres provisioner takes its shell dependency by
 * injection (see postgres.ts's `ShellRunner`), defaulting to the already-
 * mocked `./shell.js` — so running it for real never touches a live
 * Homebrew/Postgres install.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isLaunchError } from "@launchfile/sdk";

const shellCalls: string[] = [];
const releaseEnvs: (Record<string, string> | undefined)[] = [];
const startRegistrations: { name: string; env: Record<string, string> }[] = [];
const consoleLogs: string[] = [];
const consoleErrors: string[] = [];

/** The env files `up` wrote, read back off disk: `.env.local` and `.launchfile/env/*.env`. */
function writtenEnvFiles(projectDir: string): { path: string; content: string }[] {
	const files: { path: string; content: string }[] = [];
	const local = join(projectDir, ".env.local");
	if (existsSync(local)) files.push({ path: local, content: readFileSync(local, "utf8") });
	const envDir = join(projectDir, ".launchfile", "env");
	if (existsSync(envDir)) {
		for (const name of readdirSync(envDir)) {
			const path = join(envDir, name);
			files.push({ path, content: readFileSync(path, "utf8") });
		}
	}
	return files;
}

vi.mock("../prereqs.js", () => ({
	checkPrereqs: async () => ({ ok: true, missing: [] }),
}));

vi.mock("../runtimes/index.js", () => ({
	getRuntimeInstaller: () => undefined,
}));

vi.mock("../shell.js", () => ({
	shell: async (cmd: string, _args: string[], opts?: { env?: Record<string, string> }) => {
		shellCalls.push(cmd);
		releaseEnvs.push(opts?.env);
		return { exitCode: 0, stdout: "", stderr: "" };
	},
	shellOk: async () => true,
	shellScript: async (command: string, opts?: { env?: Record<string, string> }) => {
		shellCalls.push(command);
		releaseEnvs.push(opts?.env);
		return { exitCode: 0, stdout: "", stderr: "" };
	},
}));

vi.mock("../process-manager.js", () => ({
	ProcessManager: class {
		register(name: string, opts: { env: Record<string, string> }) {
			startRegistrations.push({ name, env: opts.env });
		}
		async startAll() {}
		async stopAll() {}
		getRecordedProcesses() {
			return {};
		}
	},
}));

const { launchUp, launchEnv } = await import("../provider.js");
const { macosErrorKey, UnsuppliedRequiredEnvError } = await import("../errors.js");
const { clearRegisteredSecrets, REDACTED, redactSecrets } = await import("../redact.js");

const RELEASE_AND_START = `
name: app
runtime: node
requires:
  - type: postgres
    set_env:
      DATABASE_URL: $url
env:
  SITE_URL:
    required: true
commands:
  release: "node migrate.js"
  start: "node server.js"
`;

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

/** One component supplied, one not: the refusal fires with a value already in hand. */
const SUPPLIED_AND_MISSING = `
name: app
runtime: node
env:
  SITE_URL:
    required: true
  ADMIN_TOKEN:
    required: true
    sensitive: true
commands:
  start: "node server.js"
`;

/** Two components, each missing its own variable, so a selector can leave one out. */
const TWO_COMPONENTS = `
name: app
components:
  web:
    runtime: node
    commands: { start: "node web.js" }
    env:
      SITE_URL:
        required: true
  worker:
    runtime: node
    commands: { start: "node worker.js" }
    env:
      QUEUE_URL:
        required: true
`;

let projectDir: string;

function writeLaunchfile(yaml: string): void {
	writeFileSync(join(projectDir, "Launchfile"), yaml);
}

describe("macos-dev up/env — unsupplied required env (rule 8, D-52)", () => {
	let exitCode: number | undefined;

	beforeEach(() => {
		shellCalls.length = 0;
		releaseEnvs.length = 0;
		startRegistrations.length = 0;
		consoleLogs.length = 0;
		consoleErrors.length = 0;
		exitCode = undefined;
		projectDir = mkdtempSync(join(tmpdir(), "lf-macos-required-env-"));
		delete process.env.SITE_URL;
		delete process.env.ADMIN_TOKEN;
		delete process.env.QUEUE_URL;
		vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
			consoleLogs.push(args.map(String).join(" "));
		});
		vi.spyOn(console, "warn").mockImplementation(() => {});
		vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
			consoleErrors.push(args.map(String).join(" "));
		});
		vi.spyOn(process.stdout, "write").mockImplementation(() => true);
		vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
			exitCode = code;
			throw new Error(`__exit__${code}`);
		}) as never);
	});

	afterEach(() => {
		vi.restoreAllMocks();
		clearRegisteredSecrets();
		rmSync(projectDir, { recursive: true, force: true });
		delete process.env.SITE_URL;
		delete process.env.ADMIN_TOKEN;
		delete process.env.QUEUE_URL;
	});

	const stderr = () => consoleErrors.join("\n");
	const stdout = () => consoleLogs.join("\n");

	/** Run `up` against the written Launchfile and return the refusal it throws. */
	async function refusal(
		opts: { components?: string[] } = {},
	): Promise<InstanceType<typeof UnsuppliedRequiredEnvError>> {
		const err = await launchUp({ projectDir, ...opts }).catch((e: unknown) => e);
		expect(err).toBeInstanceOf(UnsuppliedRequiredEnvError);
		return err as InstanceType<typeof UnsuppliedRequiredEnvError>;
	}

	// 14
	it("up throws the refusal naming the component and the variable, and does not exit itself", async () => {
		writeLaunchfile(RELEASE_AND_START);
		const err = await refusal();
		expect(err.message).toContain("Cannot launch: 1 required environment variable had no value.");
		expect(err.message).toContain("  - default: SITE_URL");
		expect(err.message).toContain("  SITE_URL=<value> launch up");
		// The entry points print the message and exit; the provider only throws.
		expect(exitCode).toBeUndefined();
		expect(stderr()).toBe("");
	});

	it("up marks a sensitive variable without printing any value", async () => {
		writeLaunchfile(SENSITIVE);
		const err = await refusal();
		expect(err.message).toContain("  - default: ADMIN_TOKEN (sensitive)");
	});

	it("up fails before provisioning or starting anything", async () => {
		writeLaunchfile(RELEASE_AND_START);
		await refusal();
		// No provisioning shell call (pg_isready, psql, createdb, ...) ran.
		expect(shellCalls).toEqual([]);
		expect(startRegistrations).toEqual([]);
		expect(writtenEnvFiles(projectDir)).toEqual([]);
	});

	it("is a LaunchError carrying a resolve-phase record with unsupplied[] — names only (#663)", async () => {
		writeLaunchfile(SENSITIVE);
		const err = await refusal();
		expect(isLaunchError(err)).toBe(true);
		expect(err.expectedRefusal).toBe(true);
		// The key the health-phase record is filed under, so the two supersede
		// each other and `diagnose` shows whichever happened last.
		expect(err.context.key).toBe(macosErrorKey(projectDir));
		expect(err.context.app).toBe("app");
		expect(err.context.provider).toBe("macos-dev");
		expect(err.context.phase).toBe("resolve");
		expect(err.context.unsupplied).toEqual([{ component: "default", variable: "ADMIN_TOKEN" }]);
		expect(err.context.message).toBe(err.message);
		// The `sensitive` flag stays on the message; the record holds names only.
		expect(JSON.stringify(err.context.unsupplied)).not.toContain("sensitive");
	});

	it("registers every operator value it reads before the refusal can capture anything (D-18)", async () => {
		writeLaunchfile(SUPPLIED_AND_MISSING);
		// SITE_URL is not `sensitive: true`; it registers all the same.
		process.env.SITE_URL = "https://wiki.example.com";
		const err = await refusal();
		expect(err.context.unsupplied).toEqual([{ component: "default", variable: "ADMIN_TOKEN" }]);
		expect(JSON.stringify(err.context)).not.toContain("https://wiki.example.com");
		expect(redactSecrets("GET https://wiki.example.com -> 502")).toBe(`GET ${REDACTED} -> 502`);
	});

	it("bounds the record's unsupplied[] to the start-set, like the refusal itself", async () => {
		writeLaunchfile(TWO_COMPONENTS);
		const err = await refusal({ components: ["web"] });
		expect(err.context.unsupplied).toEqual([{ component: "web", variable: "SITE_URL" }]);
	});

	it("does not refuse over a variable outside the start-set", async () => {
		writeLaunchfile(TWO_COMPONENTS);
		process.env.SITE_URL = "https://wiki.example.com";
		// QUEUE_URL stays unsupplied, and worker is not selected.
		await expect(launchUp({ projectDir, components: ["web"] })).resolves.toBeUndefined();
		expect(startRegistrations.map((r) => r.name)).toEqual(["web"]);
	});

	// 15
	it("an operator value in process.env reaches BOTH release's and start's env", async () => {
		writeLaunchfile(RELEASE_AND_START);
		process.env.SITE_URL = "https://wiki.example.com";

		await launchUp({ projectDir });

		// `release` gets `allEnvs[name]` with no process.env inheritance, so it
		// only sees the value if the explicit channel put it there.
		expect(releaseEnvs.length).toBeGreaterThan(0);
		expect(releaseEnvs.at(-1)?.SITE_URL).toBe("https://wiki.example.com");
		expect(startRegistrations[0]?.env.SITE_URL).toBe("https://wiki.example.com");
		// And it reaches the written .env file, which is what makes it visible.
		// (saveState also writes state.json and a .gitignore alongside it.)
		expect(
			writtenEnvFiles(projectDir).some((f) => /^SITE_URL=https:\/\/wiki\.example\.com$/m.test(f.content)),
		).toBe(true);
	});

	it("does not fail once the operator supplies the value", async () => {
		writeLaunchfile(SENSITIVE);
		process.env.ADMIN_TOKEN = "s3cret";
		await expect(launchUp({ projectDir })).resolves.toBeUndefined();
		expect(exitCode).toBeUndefined();
	});

	it("redacts a supplied value that is not sensitive, with no length floor (D-52, D-18)", async () => {
		writeLaunchfile(RELEASE_AND_START);
		process.env.SITE_URL = "https://wiki.example.com";
		await launchUp({ projectDir });
		expect(redactSecrets("GET https://wiki.example.com -> 502")).toBe(`GET ${REDACTED} -> 502`);
	});

	it("registers only the values it reads — not the rest of the operator's environment", async () => {
		writeLaunchfile(RELEASE_AND_START);
		process.env.SITE_URL = "https://wiki.example.com";
		process.env.LF_UNRELATED_SHELL_VAR = "never-consulted-9c2d";
		try {
			await launchUp({ projectDir });
			expect(redactSecrets("cwd never-consulted-9c2d")).toBe("cwd never-consulted-9c2d");
		} finally {
			delete process.env.LF_UNRELATED_SHELL_VAR;
		}
	});

	// 16
	describe("env verb", () => {
		beforeEach(async () => {
			// Real usage: `up` persists state once (with the value supplied), then
			// the operator's shell loses the value before `env` is run again.
			writeLaunchfile(SENSITIVE);
			process.env.ADMIN_TOKEN = "s3cret";
			await launchUp({ projectDir });
			delete process.env.ADMIN_TOKEN;
			// Isolate `launchEnv`'s own output from `up`'s setup-phase logging.
			consoleLogs.length = 0;
		});

		it("reports the unsupplied var as a comment, never as a bare KEY= line", async () => {
			await launchEnv({ projectDir });

			const out = stdout();
			expect(out).toContain("# ADMIN_TOKEN: unsupplied");
			expect(out).toContain("sensitive");
			// stdout stays `eval`-able: no bare export of an empty value.
			expect(out).not.toMatch(/^ADMIN_TOKEN=/m);
		});

		it("every non-comment line stays a valid KEY=VALUE assignment", async () => {
			await launchEnv({ projectDir });

			const lines = stdout()
				.split("\n")
				.map((l) => l.trim())
				.filter((l) => l.length > 0 && !l.startsWith("#"));
			for (const line of lines) {
				expect(line).toMatch(/^[A-Za-z_][A-Za-z0-9_]*=.*/);
			}
		});

		it("prints a real value instead of the report once the operator supplies it", async () => {
			process.env.ADMIN_TOKEN = "s3cret";
			await launchEnv({ projectDir });

			const out = stdout();
			expect(out).toMatch(/^ADMIN_TOKEN=s3cret$/m);
			expect(out).not.toContain("# ADMIN_TOKEN: unsupplied");
		});
	});
});
