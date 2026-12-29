/**
 * Bootstrap command execution for the macOS Dev provider.
 *
 * Implements the `commands.bootstrap` lifecycle stage introduced by D-34:
 * user-invoked, runs after `start` against the running component, captures
 * stdout via regex patterns, re-runnable, and reports failures rather than
 * deploy-failing. Spec: /spec/SPEC.md § Bootstrap stage.
 *
 * The command runs through a POSIX shell (SPEC.md § Command interpretation,
 * PROVIDERS.md §10 item 11), so `&&`, `;`, pipes, redirection, grouping and
 * variable expansion behave as authors write them. It is passed as a single
 * argv element to `/bin/sh -c` via spawn({ shell: false }) — it is never
 * interpolated into a command string on this side, so the only interpreter
 * that sees it is the `sh` this provider spawns.
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { spawn } from "node:child_process";
import {
	formatCaptures,
	parseDurationMs,
	readLaunch,
	resolveExpression,
	sensitiveCaptureValues,
	stripControlInline,
	type CaptureEntry,
	type NormalizedLaunch,
	type ResolverContext,
} from "@launchfile/sdk";
import { withConfinementRefusal } from "./safe-path.js";
import { loadState, saveState } from "./state.js";
import {
	resolveComponentEnv,
	resolveGenerators,
	resolverContextFor,
	resourceMapFromState,
} from "./env-writer.js";
import { registerSensitiveEnv, registerSuppliedEnv } from "./env-secrets.js";
import { redactSecrets, registerDeclaredSecret } from "./redact.js";

/** Default budget for a bootstrap command when no `timeout` is declared. */
export const DEFAULT_BOOTSTRAP_TIMEOUT_MS = 120_000;

/**
 * The interpreter every bootstrap command runs under. `/bin/sh` is the POSIX
 * shell guaranteed present on macOS.
 */
export const BOOTSTRAP_SHELL = "/bin/sh";

/**
 * Result of running one bootstrap command. Captures may be empty even on
 * success (the command may not produce matching output), and may be
 * partially populated even on failure (some patterns matched before
 * the command errored out).
 */
export interface BootstrapResult {
	component: string;
	/**
	 * The resolved command in redacted form — never the pre-scrub string
	 * (D-18, D-71). `$secrets.*` and `$<resource>.password` resolve to live
	 * credentials before the command runs, and this type is a public export:
	 * a consumer in another process holds an empty redaction registry and
	 * cannot scrub what it is handed.
	 */
	command: string;
	ok: boolean;
	exitCode: number;
	captures: Record<string, string>;
	/** Per-capture metadata (description, sensitive) for display. */
	captureMeta: Record<string, CaptureEntry>;
	stdout: string;
	stderr: string;
}

/**
 * Strip ANSI escape sequences from captured stdout before regex matching.
 * CLI tools that detect a TTY will emit color codes that would otherwise
 * break simple patterns like `https?://\S+`.
 */
// CSI, OSC, and the single-character escapes a terminal writes into captured
// output. Every repetition is bounded, and the OSC payload stops at ESC.
//
// Unbounded, the OSC branch `\][^\u0007]*` is quadratic: each `ESC ]` in the
// input rescans the whole remainder looking for a BEL that a hostile log line
// never supplies, and bootstrap stdout is exactly where a hostile log line
// arrives (CWE-1333). Through `extractCaptures`, 40 000 `ESC ]` pairs took
// 366 ms under Bun 1.4.0 on an Apple-silicon Mac; bounded they take 0 ms.
//
// Excluding ESC from the payload also closes a swallow: ECMA-48 ends an OSC
// string at BEL or ST (`ESC \`), and nothing between may contain ESC. The
// unbounded class ran straight past an ST into the next OSC, so an OSC 8
// hyperlink lost its link text — and with it the URL a `capture` pattern is
// looking for.
//
// The parameter bound is 64 because 32 is not enough: one SGR that sets a
// truecolor foreground and background together —
// `ESC [ 38;2;255;255;255;48;2;240;240;240 m` — carries 33 parameter bytes, and a
// theme-aware CLI emits it. Past the bound the sequence is not stripped at all
// and its bytes reach the string `extractCaptures` matches against. ECMA-48
// permits only a few intermediates; an OSC 8 hyperlink URL is the longest
// realistic payload and sits far under 1024.
const ANSI_ESCAPE =
	// biome-ignore lint/suspicious/noControlCharactersInRegex: intentional ANSI match
	/\u001B(?:\[[0-9;?]{0,64}[ -/]{0,8}[@-~]|\][^\u0007\u001B]{0,1024}(?:\u0007|\u001B\\)|[@-Z\\-_])/g;

function stripAnsi(s: string): string {
	return s.replace(ANSI_ESCAPE, "");
}

/**
 * Apply a set of capture patterns to a command's stdout. If a pattern has
 * a capture group, the first group is used; otherwise the full match is
 * used. Invalid regexes are skipped (schema validation catches them earlier).
 *
 * Exported for unit testing.
 */
export function extractCaptures(
	stdout: string,
	captures: Record<string, CaptureEntry>,
): Record<string, string> {
	const result: Record<string, string> = {};
	const clean = stripAnsi(stdout);
	for (const [name, def] of Object.entries(captures)) {
		try {
			const match = clean.match(new RegExp(def.pattern));
			if (match) {
				result[name] = (match[1] ?? match[0] ?? "").trim();
			}
		} catch {
			// Invalid regex — skip. CaptureEntrySchema validation catches this.
		}
	}
	return result;
}

/**
 * Parse a simple duration string like "5m", "30s", "1h" into milliseconds
 * using the ratified grammar (D-48). Throws on an unparseable value —
 * PROVIDERS.md §10.10 forbids silently substituting a default. Re-exported
 * for unit testing.
 */
export const parseDuration = parseDurationMs;

/** One planned bootstrap execution, in component declaration order. */
export interface BootstrapPlanItem {
	component: string;
	/** The $-resolved command string. */
	command: string;
	/** `["/bin/sh", "-c", command]` — the command as a single argv element. */
	argv: string[];
	timeoutMs: number;
	capture?: Record<string, CaptureEntry>;
	/**
	 * Set when the item cannot run at all (empty command, unparseable
	 * timeout). Bootstrap failures are reported, never thrown
	 * (SPEC.md § Failure semantics), so a bad item stays in the plan and
	 * carries its own diagnosis.
	 */
	error?: string;
}

/**
 * Build the bootstrap plan for a launch. Pure — no I/O — so selection,
 * expression resolution, argv shape and timeout handling are unit-testable.
 */
export function planBootstraps(
	launch: NormalizedLaunch,
	context: ResolverContext,
	opts: { component?: string } = {},
): BootstrapPlanItem[] {
	const plan: BootstrapPlanItem[] = [];

	for (const [name, component] of Object.entries(launch.components)) {
		if (opts.component && name !== opts.component) continue;

		// `bootstrap` is mode-invariant (D-38): the same command runs from
		// source or artifact. A path or binary that differs by mode belongs in
		// storage:/env/PATH, not a separate command.
		const bootstrap = component.commands?.bootstrap;
		if (!bootstrap) continue;

		// Resolve $-expressions in the command string (e.g. $app.url) at
		// invocation time. Bootstrap runs after start, so the resolved URL
		// already reflects the actual allocated port. A `$$` escape becomes a
		// literal `$` here and reaches the shell intact (SPEC.md § References).
		const command = resolveExpression(bootstrap.command, context);
		const base = {
			component: name,
			command,
			// `/bin/sh -c <command>` — one argv element, so the shell interprets
			// the command and nothing else (SPEC.md § Command interpretation).
			argv: [BOOTSTRAP_SHELL, "-c", command],
			capture: bootstrap.capture,
		};

		if (command.trim() === "") {
			plan.push({
				...base,
				timeoutMs: DEFAULT_BOOTSTRAP_TIMEOUT_MS,
				error: "empty command",
			});
			continue;
		}

		let timeoutMs = DEFAULT_BOOTSTRAP_TIMEOUT_MS;
		if (bootstrap.timeout !== undefined) {
			try {
				timeoutMs = parseDuration(bootstrap.timeout);
			} catch (err) {
				// An unparseable timeout is surfaced, never silently replaced
				// with a default (PROVIDERS.md §10.10).
				plan.push({
					...base,
					timeoutMs: DEFAULT_BOOTSTRAP_TIMEOUT_MS,
					error: err instanceof Error ? err.message : String(err),
				});
				continue;
			}
		}

		plan.push({ ...base, timeoutMs });
	}

	return plan;
}

/** Minimal exec contract so tests can inject a fake runner. */
export type BootstrapExec = (
	cmd: string,
	args: string[],
	opts: { cwd: string; env: Record<string, string>; timeoutMs: number },
) => Promise<{ exitCode: number; stdout: string; stderr: string }>;

/**
 * Run one command. `cmd`/`args` cross the process boundary as an argv vector
 * with shell:false — the command string is a single element of it, never
 * interpolated into a string another shell would re-parse. Returns the
 * structured result; does not throw on command failure.
 */
const defaultExec: BootstrapExec = (cmd, args, opts) =>
	new Promise((resolveP) => {
		const child = spawn(cmd, args, {
			cwd: opts.cwd,
			env: { ...process.env as Record<string, string>, ...opts.env },
			shell: false,
			stdio: ["ignore", "pipe", "pipe"],
		});

		let stdout = "";
		let stderr = "";
		let settled = false;

		const timer = setTimeout(() => {
			if (!settled) {
				settled = true;
				child.kill("SIGTERM");
				resolveP({
					exitCode: 124,
					stdout,
					stderr: stderr + `\n(killed after ${opts.timeoutMs}ms timeout)`,
				});
			}
		}, opts.timeoutMs);

		child.stdout?.on("data", (chunk) => {
			stdout += String(chunk);
		});
		child.stderr?.on("data", (chunk) => {
			stderr += String(chunk);
		});

		child.on("error", (err) => {
			if (!settled) {
				settled = true;
				clearTimeout(timer);
				resolveP({ exitCode: 1, stdout, stderr: `${stderr}\n${err.message}` });
			}
		});

		child.on("close", (code) => {
			if (!settled) {
				settled = true;
				clearTimeout(timer);
				resolveP({ exitCode: code ?? 1, stdout, stderr });
			}
		});
	});

export interface LaunchBootstrapOpts {
	component?: string;
	projectDir?: string;
	/**
	 * Print sensitive captures instead of masking them — the operator's
	 * explicit act on the invoking command (`launchfile bootstrap
	 * --reveal`). Display only: the values are registered with the
	 * redactor either way.
	 */
	reveal?: boolean;
	exec?: BootstrapExec;
}

/**
 * Public entry point for `launch bootstrap`. Loads the Launchfile, rebuilds
 * the resolver context from persisted state (so $app.url resolves to the
 * same value the running component sees), resolves $-expressions in each
 * bootstrap command, runs them in declaration order, and returns structured
 * results.
 *
 * Does not fail the process on command error — the caller (CLI) decides
 * how to display failures. This matches the "reported, not deploy-failing"
 * semantics in SPEC.md § Bootstrap stage. A state write refused by
 * safe-path.ts does stop the process: one `Refused:` line and exit 1.
 */
export async function launchBootstrap(
	opts: LaunchBootstrapOpts = {},
): Promise<BootstrapResult[]> {
	return withConfinementRefusal(() => runBootstrap(opts));
}

async function runBootstrap(
	opts: LaunchBootstrapOpts,
): Promise<BootstrapResult[]> {
	const projectDir = opts.projectDir ?? process.cwd();
	const reveal = opts.reveal === true;

	// Node's one-line fs message repeats the path, which the CLI reads from its
	// saved deployment index.
	const launchfileContent = await readFile(join(projectDir, "Launchfile"), "utf8").catch(
		(err: Error) => {
			throw new Error(stripControlInline(err.message), { cause: err });
		},
	);
	const launch = readLaunch(launchfileContent);
	const state = await loadState(projectDir);

	if (!state) {
		throw new Error("No active launch state. Run `launch up` first.");
	}

	// A bootstrap command reads the same values the app's env was written
	// with: the resources registered as `up` registered them — declared uses
	// included — and `$app.*` from the publication context the last `up`
	// recorded (D-58), not this provider's localhost answer under an upstream
	// proxy.
	const resourceMap = await resourceMapFromState(launch, state, projectDir);
	const context = resolverContextFor(launch, resourceMap, state);

	const exec = opts.exec ?? defaultExec;
	const plan = planBootstraps(launch, context, { component: opts.component });
	const results: BootstrapResult[] = [];

	for (const item of plan) {
		const name = item.component;

		// Bootstrap failures are reported, not thrown (SPEC.md \u00a7 Failure
		// semantics) \u2014 an unparseable timeout is surfaced the same way,
		// never silently replaced with a default (PROVIDERS.md \u00a710.10).
		if (item.error) {
			console.error(`  \u2717 Bootstrap [${name}]: ${item.error}`);
			results.push({
				component: name,
				command: redactSecrets(item.command),
				ok: false,
				exitCode: 1,
				captures: {},
				captureMeta: item.capture ?? {},
				stdout: "",
				stderr: item.error,
			});
			continue;
		}

		// Resolve env vars so the subprocess gets the same environment as
		// the running component. Minted generator values come from the store
		// `up` persists (D-49); a value minted here (a generator declared
		// after the last `up`) is persisted before the command runs, so
		// `up`/`env`/`bootstrap` keep agreeing on it.
		const component = launch.components[name]!;
		const { env, unsupplied } = resolveComponentEnv(component, context, resourceMap);
		const minted = await resolveGenerators(component, env, name, (state.generatedEnv ??= {}));
		if (minted) await saveState(projectDir, state);
		// `up` took its `required:` values from the launching environment; read the
		// same channel so bootstrap really does see the running component's env.
		const suppliedEnv: Record<string, string> = {};
		for (const { key } of unsupplied) {
			const supplied = process.env[key];
			if (supplied !== undefined) suppliedEnv[key] = supplied;
		}
		Object.assign(env, suppliedEnv);
		// This process never ran `up`, so its redactor knows none of the
		// author-declared (D-18) or operator-supplied (D-52) values yet. They
		// register before the command runs, so neither the printed stderr nor a
		// failure record the CLI writes from this result can carry them.
		registerSensitiveEnv(component.env, env);
		registerSuppliedEnv(suppliedEnv);

		const port = state.ports[name];
		if (port && !env.PORT) env.PORT = String(port);

		console.log(`\n  \u2193 Bootstrap [${name}]`);
		// `$secrets.*` / `$<resource>.password` / `$<resource>.url` resolve to live
		// credentials here, so the echoed command is scrubbed (CWE-532).
		console.log(`    $ ${redactSecrets(item.command)}`);

		const [file, ...args] = item.argv;
		const { exitCode, stdout, stderr } = await exec(file!, args, {
			cwd: projectDir,
			env,
			timeoutMs: item.timeoutMs,
		});

		const captureMeta = item.capture ?? {};
		const captures = item.capture ? extractCaptures(stdout, item.capture) : {};

		// A `sensitive: true` capture is a declared secret (D-18): it registers
		// before any result or printed line is built, so the value can leak
		// through neither (CWE-532). `--reveal` changes what the display loop
		// below prints, never this.
		for (const value of sensitiveCaptureValues(captures, captureMeta)) {
			registerDeclaredSecret(value);
		}

		results.push({
			component: name,
			command: redactSecrets(item.command),
			ok: exitCode === 0,
			exitCode,
			captures,
			captureMeta,
			stdout,
			stderr,
		});

		// Print captures inline so the user sees them immediately.
		const lines = formatCaptures(captures, captureMeta, reveal);
		if (lines.length > 0) {
			console.log("");
			for (const line of lines) console.log(line);
		}

		if (exitCode !== 0) {
			console.error(`  \u2717 Bootstrap [${name}] failed with exit code ${exitCode}`);
			if (stderr) console.error(redactSecrets(stderr));
		} else {
			console.log(`  \u2713 Bootstrap [${name}] complete`);
		}
	}

	if (results.length === 0) {
		const target = opts.component ? ` for component "${opts.component}"` : "";
		console.log(`No bootstrap command declared${target}.`);
	}

	return results;
}
