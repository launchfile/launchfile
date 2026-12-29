/**
 * SDK CLI commands extracted as importable functions.
 *
 * These are used by both the SDK's own CLI (cli.ts) and the
 * unified `launchfile` CLI in packages/launchfile/.
 */

import { readFileSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { lintDeprecations } from "./deprecations.js";
import type { Deprecation } from "./deprecations.js";
import { stripControl, stripControlInline } from "./errors.js";
import { lintLaunch, lintUnknownStorageKeys } from "./lint.js";
import { parseLaunchYaml, readLaunch, validateLaunch } from "./reader.js";
import type { NormalizedLaunch } from "./types.js";

// --- Color helpers ---

function createFormatter(useColor: boolean) {
	return {
		bold: (s: string): string => (useColor ? `\x1b[1m${s}\x1b[22m` : s),
		green: (s: string): string => (useColor ? `\x1b[32m${s}\x1b[39m` : s),
		red: (s: string): string => (useColor ? `\x1b[31m${s}\x1b[39m` : s),
		yellow: (s: string): string => (useColor ? `\x1b[33m${s}\x1b[39m` : s),
		dim: (s: string): string => (useColor ? `\x1b[2m${s}\x1b[22m` : s),
		cyan: (s: string): string => (useColor ? `\x1b[36m${s}\x1b[39m` : s),
	};
}

// --- Helpers ---

/** True unless the var is unset, empty, "0", or "false" (case-insensitive). */
function envFlag(name: string): boolean {
	const value = process.env[name];
	return value !== undefined && value !== "" && value !== "0" && value.toLowerCase() !== "false";
}

function readFile(path: string, fmt: ReturnType<typeof createFormatter>): string {
	try {
		return readFileSync(path, "utf-8");
	} catch (err) {
		const code = (err as NodeJS.ErrnoException).code;
		if (code === "ENOENT") {
			console.error(`${fmt.red("error:")} File not found: ${stripControlInline(path)}`);
		} else if (code === "EACCES") {
			console.error(`${fmt.red("error:")} Permission denied: ${stripControlInline(path)}`);
		} else {
			console.error(`${fmt.red("error:")} Could not read file: ${stripControlInline(path)}`);
		}
		process.exit(1);
	}
}

function collectRequires(launch: NormalizedLaunch): string[] {
	const types = new Set<string>();
	for (const comp of Object.values(launch.components)) {
		if (comp.requires) {
			for (const req of comp.requires) {
				if (req.host) continue; // capability, not a backing service (D-44)
				types.add(req.type);
			}
		}
	}
	return [...types].sort();
}

/**
 * Collect the app's requested host capabilities (D-44) — the privilege
 * surface `launchfile validate` must always surface. Reads BOTH spellings:
 * `host:`-marked capability entries in requires/supports, and the legacy
 * top-level `host:` block (reported in the capability vocabulary).
 * Each item reads `name=value (required|optional)`.
 */
export function collectHostCapabilities(launch: NormalizedLaunch): string[] {
	const caps = new Set<string>();
	for (const comp of Object.values(launch.components)) {
		const homes = [
			{ entries: comp.requires, mode: "required" },
			{ entries: comp.supports, mode: "optional" },
		] as const;
		for (const { entries, mode } of homes) {
			for (const req of entries ?? []) {
				if (!req.host) continue;
				for (const [capability, value] of Object.entries(req.host)) {
					caps.add(`${capability}=${String(value)} (${mode})`);
				}
			}
		}
		// Legacy block spelling — same capabilities, block form (deprecation is #120)
		const legacy = comp.host;
		if (legacy) {
			if (legacy.docker) {
				caps.add(
					`container_runtime=docker (${legacy.docker === "required" ? "required" : "optional"})`,
				);
			}
			if (legacy.network === "host") caps.add("network=host (required)");
			if (legacy.filesystem && legacy.filesystem !== "none") {
				caps.add(`filesystem=${legacy.filesystem} (required)`);
			}
			if (legacy.privileged) caps.add("privileged=true (required)");
		}
	}
	return [...caps].sort();
}

/**
 * Collect the volumes marked `content: operator` (D-50) — the file-derived
 * half of the privilege summary, listed alongside `host:` capabilities.
 * The marker declares provenance, not a privilege grant: which binding a
 * provider chooses (and its grant or refusal) is surfaced at launch, per
 * PROVIDERS.md §11 — `validate` reads the parsed file alone. Each item is
 * the volume name, `component.volume` outside the default component.
 */
export function collectOperatorStorage(launch: NormalizedLaunch): string[] {
	const volumes = new Set<string>();
	for (const [componentName, comp] of Object.entries(launch.components)) {
		const prefix = componentName === "default" ? "" : `${componentName}.`;
		for (const [volumeName, volume] of Object.entries(comp.storage ?? {})) {
			if (volume.content === "operator") volumes.add(`${prefix}${volumeName}`);
		}
	}
	return [...volumes].sort();
}

function formatZodErrors(err: unknown): string[] {
	if (
		err !== null &&
		typeof err === "object" &&
		"issues" in err &&
		Array.isArray((err as { issues: unknown[] }).issues)
	) {
		return (err as { issues: Array<{ path: (string | number)[]; message: string }> }).issues.map(
			(issue) => {
				// A component name is a `z.record` key, so it reaches the issue path
				// verbatim from the document. `cmdValidate` prints these lines raw
				// under "Validation failed" (#279, CWE-117).
				const path = issue.path.length > 0 ? issue.path.join(".") : "(root)";
				return stripControlInline(`${path}: ${issue.message}`);
			},
		);
	}

	// Neither branch below carries a Zod issue list, so neither message is
	// SDK-authored text. A YAML parse error embeds the offending source line
	// verbatim (the `yaml` library's prettyErrors default), which puts a
	// hostile file's own bytes — ANSI escapes included — into the
	// `console.error` loops of `cmdValidate` and `cmdInspect` (#279, CWE-117).
	// That pretty snippet is legitimately multi-line, so `stripControl` is the
	// right tool here rather than `stripControlInline`: it removes escapes and
	// control characters and keeps the `\n`/`\t` that lay the snippet out.
	if (err instanceof Error) {
		return [stripControl(err.message)];
	}

	return [stripControl(String(err))];
}

// --- Public command functions ---

export interface ValidateOpts {
	json?: boolean;
	quiet?: boolean;
	noColor?: boolean;
	/**
	 * Evaluate as if this file were fetched standalone rather than read from
	 * the app's own checkout — enables the D-43 reduced-portability case
	 * (PROVIDERS.md § Source acquisition). Default false (attached), matching
	 * an ordinary local `validate <path>` read.
	 */
	detached?: boolean;
}

/**
 * The result of `cmdValidate`, and its `--json` payload.
 *
 * Sanitization here is deliberately partial, and a caller that renders this
 * object needs to know where the boundary sits. `warnings` and `errors` are
 * diagnostics — display prose the SDK composes — so they arrive already run
 * through `stripControlInline`/`stripControl` and carry no ANSI escape. Every
 * `warnings` entry is also single-line. `errors` is single-line except on a
 * YAML parse failure, where the entry keeps the literal newlines and tabs
 * that lay out the quoted source snippet and its caret — a caller that feeds
 * `errors` to a line-oriented log sink must split or re-escape it first.
 * `name`, `components`, `requires`, `hostCapabilities`,
 * `operatorStorage` and `deprecations[].path` are data: they hold the
 * document's own strings verbatim, so a programmatic caller can match them
 * against the file it validated. A caller that prints one of those to a
 * terminal sanitizes it itself — `stripControlInline` is exported for exactly
 * that, and `cmdValidate`'s own human-readable output uses it.
 */
export interface ValidateResult {
	valid: boolean;
	path: string;
	name?: string;
	components?: string[];
	requires?: string[];
	/** Requested host capabilities (D-44) — the app's privilege surface. */
	hostCapabilities?: string[];
	/**
	 * Volumes marked `content: operator` (D-50) — the file-derived half of
	 * the privilege summary; the provider surfaces the actual grant or
	 * refusal at launch (PROVIDERS.md §11).
	 */
	operatorStorage?: string[];
	errors?: string[];
	/** Non-fatal lint advisories (do not affect `valid`). */
	warnings?: string[];
	/**
	 * Deprecated fields present in the file (P-14/D-42), one entry per field,
	 * each carrying D-42's four parts. Machine-readable by contract — never
	 * prose in `warnings` — and never affects `valid` or the exit code.
	 */
	deprecations?: Deprecation[];
}

/**
 * Validate a Launchfile. Returns the result; exits on failure in non-JSON mode.
 */
export function cmdValidate(path: string, opts: ValidateOpts = {}): ValidateResult {
	const fmt = createFormatter(!opts.noColor && process.stderr.isTTY === true);
	const resolvedPath = resolve(path);
	const yaml = readFile(resolvedPath, fmt);

	try {
		// Parse once, feed both paths: schema validation strips unrecognized
		// keys, so the unknown-storage-key lint can only see them on the raw
		// document — never on the normalized result.
		const raw = parseLaunchYaml(yaml);
		const launch = validateLaunch(raw);
		const componentNames = Object.keys(launch.components);
		const allRequires = collectRequires(launch);
		const hostCapabilities = collectHostCapabilities(launch);
		const operatorStorage = collectOperatorStorage(launch);
		// Every emitter embeds strings taken verbatim from the parsed (or raw)
		// YAML document (resource types, storage keys, component names). A
		// single sanitization pass here — rather than per-emitter — covers the
		// whole lint surface, and any future check, for free (#279, CWE-117).
		const warnings = [
			...lintLaunch(launch, {
				detached: opts.detached,
				suppressPortabilityWarnings: envFlag("LAUNCHFILE_NO_PORTABILITY_WARNINGS"),
			}),
			...lintUnknownStorageKeys(raw),
		].map(stripControlInline);
		const deprecations = lintDeprecations(launch);

		const result: ValidateResult = {
			valid: true,
			path: resolvedPath,
			name: launch.name,
			components: componentNames,
			requires: allRequires,
			...(hostCapabilities.length > 0 && { hostCapabilities }),
			...(operatorStorage.length > 0 && { operatorStorage }),
			...(warnings.length > 0 && { warnings }),
			...(deprecations.length > 0 && { deprecations }),
		};

		if (opts.json) {
			console.log(JSON.stringify(result, null, 2));
			return result;
		}

		if (!opts.quiet) {
			// Component names are unconstrained map keys (`z.record(z.string(), ...)`)
			// and a requirement `type:` is any 1-256 character string, so both reach
			// this line carrying whatever the document author wrote (#279, CWE-117).
			// `launch.name` is pattern-constrained and cannot, but is wrapped too so
			// no value printed here is an exception.
			console.log(`${fmt.green("✓")} ${fmt.bold(stripControlInline(launch.name))} is valid`);
			console.log(
				`  ${fmt.dim("components:")} ${componentNames.map(stripControlInline).join(", ")}`,
			);
			if (allRequires.length > 0) {
				console.log(
					`  ${fmt.dim("requires:")}   ${allRequires.map(stripControlInline).join(", ")}`,
				);
			}
			if (hostCapabilities.length > 0) {
				// The D-44 privilege-surface audit line — always emitted when any
				// capability is requested, in either spelling (entry or legacy block).
				console.log(
					`  ${fmt.dim("host capabilities requested:")} ${hostCapabilities.map(stripControlInline).join(", ")}`,
				);
			}
			if (operatorStorage.length > 0) {
				// The D-50 half of the privilege summary — file-derived, like the
				// D-44 line above. The grant or refusal itself is a launch-time
				// fact the provider reports (PROVIDERS.md §11).
				console.log(
					`  ${fmt.dim("operator-supplied storage:")}   ${operatorStorage.map(stripControlInline).join(", ")}`,
				);
			}
			for (const d of deprecations) {
				// P-14: the deprecation is reported with its migration, never
				// applied. `valid` and the exit code are untouched.
				// `d.path` embeds the component-map key verbatim
				// (`deprecations.ts`), so it is sanitized here like every other
				// file-derived value this command prints (#279, CWE-117). The
				// other fields are registry literals.
				console.error(
					`  ${fmt.yellow("deprecated:")} ${stripControlInline(d.path)} — deprecated in ${d.deprecated_in}, ` +
						`removed in ${d.removed_in}; use ${d.replacement}. ${d.hint}`,
				);
			}
			for (const w of warnings) {
				console.error(`  ${fmt.yellow("warning:")} ${w}`);
			}
		}

		return result;
	} catch (err) {
		const errors = formatZodErrors(err);

		const result: ValidateResult = {
			valid: false,
			path: resolvedPath,
			errors,
		};

		if (opts.json) {
			console.log(JSON.stringify(result, null, 2));
			process.exit(1);
		}

		if (opts.quiet) {
			process.exit(1);
		}

		console.error(`${fmt.red("✗")} Validation failed: ${stripControlInline(resolvedPath)}`);
		for (const e of errors) {
			console.error(`  ${fmt.yellow("→")} ${e}`);
		}
		process.exit(1);
	}
}

/**
 * Print normalized JSON of a Launchfile.
 */
export function cmdInspect(path: string, opts: { noColor?: boolean } = {}): void {
	const fmt = createFormatter(!opts.noColor && process.stderr.isTTY === true);
	const resolvedPath = resolve(path);
	const yaml = readFile(resolvedPath, fmt);

	try {
		const launch = readLaunch(yaml);
		console.log(JSON.stringify(launch, null, 2));
	} catch (err) {
		const errors = formatZodErrors(err);
		console.error(`${fmt.red("error:")} Failed to parse ${stripControlInline(resolvedPath)}`);
		for (const e of errors) {
			console.error(`  ${fmt.yellow("→")} ${e}`);
		}
		process.exit(1);
	}
}

/**
 * Dump the JSON Schema to stdout.
 */
export function cmdSchema(opts: { schemaPath?: string; noColor?: boolean } = {}): void {
	const fmt = createFormatter(!opts.noColor && process.stderr.isTTY === true);

	if (opts.schemaPath) {
		const content = readFile(resolve(opts.schemaPath), fmt);
		console.log(content);
		return;
	}

	// Try to find schema relative to this file (works in repo context)
	const baseDir = import.meta.dirname ?? dirname(new URL(import.meta.url).pathname);
	const candidates = [
		join(dirname(baseDir), "..", "spec", "schema", "launchfile.schema.json"),
		join(dirname(baseDir), "schema", "launchfile.schema.json"),
	];

	for (const candidate of candidates) {
		try {
			const content = readFileSync(resolve(candidate), "utf-8");
			console.log(content);
			return;
		} catch {
			// try next
		}
	}

	console.error(
		`${fmt.red("error:")} Could not locate JSON Schema.\n` +
			`  Use ${fmt.cyan("--schema-path <path>")} to specify the schema file,\n` +
			`  or download from ${fmt.cyan("https://launchfile.dev/schema/v1")}`,
	);
	process.exit(1);
}
