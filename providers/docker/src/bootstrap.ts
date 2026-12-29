/**
 * Bootstrap command execution for the Docker provider.
 *
 * Implements the `commands.bootstrap` lifecycle stage introduced by D-34
 * against a running docker compose project, via
 * `docker compose -p <project> exec -T <service> sh -c <command>`.
 *
 * The command runs through a POSIX shell inside the container
 * (SPEC.md § Command interpretation), so `&&`, `;`, pipes, redirection,
 * grouping and variable expansion behave as authors write them. The string is
 * passed as a single argv element to `sh -c` — it is never interpolated into a
 * shell string on this side, so nothing the app declares can affect the compose
 * invocation itself. Stdout is captured against the regex patterns declared in
 * commands.bootstrap.capture.
 *
 * Spec: /spec/SPEC.md § Bootstrap stage, /spec/PROVIDERS.md §10 item 11.
 */

import { spawn } from "node:child_process";
import {
	formatCaptures,
	parseDurationMs,
	resolveExpression,
	sensitiveCaptureValues,
	stripControlInline,
	type CaptureEntry,
	type NormalizedLaunch,
	type ResolverContext,
} from "@launchfile/sdk";
import { computeAppContext } from "./app-url.js";
import { planCertificates } from "./certificates.js";
import type { HostCapabilityPolicy } from "./host-capabilities.js";
import { getLogger } from "./logger.js";
import { redactSecrets, registerDeclaredSecret } from "./redact.js";
import { refusedComponents, type SuppliedResources } from "./refusals.js";
import { declaredSecrets } from "./secrets-namespace.js";
import { loadState, composeProject } from "./state.js";

/** Default budget for a bootstrap command when no `timeout` is declared. */
export const DEFAULT_BOOTSTRAP_TIMEOUT_MS = 120_000;

/** Result of running one bootstrap command against a compose service. */
export interface BootstrapResult {
	component: string;
	service: string;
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
	captureMeta: Record<string, CaptureEntry>;
	stdout: string;
	stderr: string;
}

/** One planned bootstrap execution, in component declaration order. */
export interface BootstrapPlanItem {
	component: string;
	service: string;
	/** The $-resolved command string. */
	command: string;
	/** `["sh", "-c", command]` — the command as a single argv element. */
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

/** Apply capture patterns to stdout. Exported for unit testing. */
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
			// Invalid regex — skip.
		}
	}
	return result;
}

/**
 * Parse a duration string like "5m" into milliseconds using the ratified
 * grammar (D-48). Throws on an unparseable value — PROVIDERS.md §10.10
 * forbids silently substituting a default. Re-exported for unit testing.
 */
export const parseDuration = parseDurationMs;

// Re-exported so bootstrap and release keep resolving `$app.*` against the
// ONE implementation compose-generator used when writing env vars into the
// compose file (see app-url.ts) — a drifted mirror here would make the same
// deployment resolve $app.* two different ways.
export { computeAppProperties } from "./app-url.js";

/**
 * Map a component name to its compose service name. Mirrors the service-
 * naming rule in compose-generator.ts: the implicit "default" component of
 * a single-component app becomes a service named after launch.name;
 * named components become "<launch.name>-<componentName>".
 */
function serviceNameFor(launchName: string, componentName: string): string {
	return componentName === "default" ? launchName : `${launchName}-${componentName}`;
}

/**
 * Build the bootstrap plan for a deployment. Pure — no I/O — so selection,
 * expression resolution, argv shape and timeout handling are unit-testable.
 */
export function planBootstraps(
	launch: NormalizedLaunch,
	opts: {
		/** Component name → allocated host port (for $app.* resolution). */
		hostPorts: Record<string, number>;
		/**
		 * Persisted secret values. Narrowed to the names the Launchfile declares
		 * before it becomes a resolver context — `$secrets.<name>` addresses a
		 * declared name and nothing else.
		 */
		secrets: Record<string, string>;
		/**
		 * Orchestrator-supplied publication context (#290) — the recorded
		 * `DockerState.appUrl`, so bootstrap resolves the same `$app.*` the
		 * compose file was generated with. Unset = localhost routing.
		 */
		appUrl?: string;
		/**
		 * Resources supplied through the D-56 channel on `up`, when the caller
		 * holds them: the refusal set that empties a refused primary's `$app.*`
		 * (D-72) is decided on them. Docker state does not record them, so the
		 * CLI's bootstrap sees none — the same as the CLI's `up`.
		 */
		resources?: SuppliedResources;
		/**
		 * The host capability policy `up` was given, when the caller holds it:
		 * a required entry it did not grant refuses its component (D-44), so a
		 * refused declared primary resolves the empty address here too. The
		 * CLI's `up` passes none, and neither does this verb's CLI path.
		 */
		hostCapabilities?: HostCapabilityPolicy;
		/** Restrict to this single component; undefined = all. */
		component?: string;
	},
): BootstrapPlanItem[] {
	// The same refusal set `up` decided the services on, from the same
	// inputs, so a refused declared primary resolves the empty address here
	// too, whatever refused it (D-72).
	const certificates = planCertificates(launch, opts.resources);
	const refused = refusedComponents(launch, {
		appUrl: opts.appUrl,
		resources: opts.resources,
		certificates,
		hostCapabilities: opts.hostCapabilities,
	});
	const { app, appEndpoints } = computeAppContext(
		launch,
		opts.hostPorts,
		opts.appUrl,
		certificates.active,
		refused,
	);
	const resolverContext: ResolverContext = {
		secrets: declaredSecrets(launch.secrets, opts.secrets),
		app,
		appEndpoints,
	};

	const plan: BootstrapPlanItem[] = [];
	for (const [name, component] of Object.entries(launch.components)) {
		if (opts.component && name !== opts.component) continue;

		const bootstrap = component.commands?.bootstrap;
		if (!bootstrap) continue;

		// Resolve $-expressions in the command string so $app.url becomes
		// http://localhost:<hostPort> before the shell sees it. A `$$` escape
		// becomes a literal `$` here and reaches the shell intact (SPEC.md
		// § References, `$$`).
		const command = resolveExpression(bootstrap.command, resolverContext);
		const service = serviceNameFor(launch.name, name);
		const base = {
			component: name,
			service,
			command,
			// `sh -c <command>` — one argv element, so the shell interprets the
			// command and nothing else (SPEC.md § Command interpretation).
			argv: ["sh", "-c", command],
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
	opts: { timeoutMs: number; cwd?: string },
) => Promise<{ exitCode: number; stdout: string; stderr: string }>;

const defaultExec: BootstrapExec = (cmd, args, opts) =>
	new Promise((resolveP) => {
		const child = spawn(cmd, args, {
			cwd: opts.cwd,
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

/**
 * Execute a bootstrap plan against a running compose project. Every item
 * runs; a failure is reported in its result and never thrown
 * (SPEC.md § Failure semantics).
 */
export async function runBootstraps(
	plan: BootstrapPlanItem[],
	opts: {
		project: string;
		cwd?: string;
		exec?: BootstrapExec;
		/**
		 * Print sensitive captures instead of masking them — the operator's
		 * explicit act on the invoking command (`launchfile bootstrap
		 * --reveal`). Display only: the values are registered with the
		 * redactor either way.
		 */
		reveal?: boolean;
	},
): Promise<BootstrapResult[]> {
	const exec = opts.exec ?? defaultExec;
	const reveal = opts.reveal === true;
	const results: BootstrapResult[] = [];

	for (const item of plan) {
		if (item.error) {
			console.error(`  ✗ Bootstrap [${item.component}]: ${item.error}`);
			results.push({
				component: item.component,
				service: item.service,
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

		console.log(
			`\n  ↓ Bootstrap [${item.component}] via docker compose exec ${item.service}`,
		);
		// `$secrets.*` / `$<resource>.password` / `$<resource>.url` resolve to
		// live credentials here, so the echoed command is scrubbed (CWE-532).
		console.log(`    $ ${redactSecrets(item.command)}`);

		const { exitCode, stdout, stderr } = await exec(
			"docker",
			[
				"compose",
				"-p",
				opts.project,
				"exec",
				"-T",
				item.service,
				...item.argv,
			],
			{ timeoutMs: item.timeoutMs, cwd: opts.cwd },
		);

		const captureMeta = item.capture ?? {};
		const captures = item.capture ? extractCaptures(stdout, item.capture) : {};

		// A `sensitive: true` capture is a declared secret (D-18): it registers
		// before any log line, result, or failure record is built, so the value
		// can leak through none of them (CWE-532). `--reveal` changes what the
		// display loop below prints, never this.
		for (const value of sensitiveCaptureValues(captures, captureMeta)) {
			registerDeclaredSecret(value);
		}

		getLogger().debug(
			{
				component: item.component,
				composeService: item.service,
				exitCode,
				captured: Object.keys(captures),
				...(exitCode !== 0 ? { stderr: redactSecrets(stderr) } : {}),
			},
			"bootstrap command finished",
		);

		results.push({
			component: item.component,
			service: item.service,
			command: redactSecrets(item.command),
			ok: exitCode === 0,
			exitCode,
			captures,
			captureMeta,
			stdout,
			stderr,
		});

		const lines = formatCaptures(captures, captureMeta, reveal);
		if (lines.length > 0) {
			console.log("");
			for (const line of lines) console.log(line);
		}

		if (exitCode !== 0) {
			console.error(
				`  ✗ Bootstrap [${item.component}] failed with exit code ${exitCode}`,
			);
			if (stderr) console.error(redactSecrets(stderr));
		} else {
			console.log(`  ✓ Bootstrap [${item.component}] complete`);
		}
	}

	return results;
}

/**
 * Run `commands.bootstrap` against a running docker compose deployment.
 * The caller is responsible for parsing the Launchfile — the docker
 * provider does not re-read it from disk because the source location
 * isn't persisted in docker state.
 */
export async function dockerBootstrap(opts: {
	launch: NormalizedLaunch;
	slug: string;
	component?: string;
	/** `launchfile bootstrap --reveal`: print sensitive captures. */
	reveal?: boolean;
	exec?: BootstrapExec;
}): Promise<BootstrapResult[]> {
	const state = await loadState(opts.slug);
	if (!state) {
		throw new Error(`No docker state found for "${stripControlInline(opts.slug)}". Run \`launchfile up\` first.`);
	}

	const plan = planBootstraps(opts.launch, {
		hostPorts: state.ports,
		secrets: state.secrets,
		appUrl: state.appUrl,
		component: opts.component,
	});

	const results = await runBootstraps(plan, {
		project: composeProject(opts.slug),
		exec: opts.exec,
		reveal: opts.reveal,
	});

	if (results.length === 0) {
		const target = opts.component ? ` for component "${opts.component}"` : "";
		console.log(`No bootstrap command declared${target}.`);
	}

	return results;
}
