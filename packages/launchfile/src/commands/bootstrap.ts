/**
 * `launchfile bootstrap [target] [--component <name>] [--reveal]` — Run a
 * deployment's commands.bootstrap stage (D-34) against the running component,
 * capture stdout against the declared patterns, and print results.
 *
 * A capture declared `sensitive: true` prints masked unless `--reveal` is
 * given: that flag is the operator's explicit act on the invoking command,
 * and it changes only what this process prints — the provider registers the
 * value with its redactor either way, so no log, state file, or failure
 * record carries it.
 *
 * Dispatches to the provider-specific implementation:
 * - docker:    dockerBootstrap from @launchfile/docker
 * - macos-dev: launchBootstrap from @launchfile/macos-dev
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
	type BootstrapResult,
	declaredEnvKeys,
	dockerBootstrap,
	dockerLaunchError,
	loadDockerSource,
} from "@launchfile/docker";
import type { BootstrapResult as MacosBootstrapResult } from "@launchfile/macos-dev";
import {
	type NormalizedLaunch,
	readLaunch,
	sourceErrorKey,
	stripControlInline,
} from "@launchfile/sdk";
import { resolveDeploymentTarget } from "../resolve-target.js";
import { writeLaunchErrorRecord } from "../state/errors.js";
import { dockerSlugFor, type DeploymentEntry } from "../state/index.js";

export interface BootstrapFlags {
	component?: string;
	/**
	 * The plural `--components` as typed, present only so `bootstrap` can refuse
	 * it. It is `up`'s D-41 selector, and the CLI's declared-flag table is
	 * global, so `bootstrap --components web` parses and consumes `web` here —
	 * the mirror of the trap `up` refuses for the singular spelling.
	 */
	components?: string;
	/** Print sensitive captures instead of masking them. */
	reveal?: boolean;
}

/** What the docker provider's bootstrap entry point takes from this command. */
export interface DockerBootstrapOpts {
	launch: NormalizedLaunch;
	slug: string;
	component?: string;
	reveal?: boolean;
}

/** What the macOS provider's bootstrap entry point takes from this command. */
export interface MacosBootstrapOpts {
	projectDir: string;
	component?: string;
	reveal?: boolean;
}

/**
 * Injection points for tests (the repo's injection-over-module-mocking
 * rule): the provider entry points and the two state directories, so a test
 * never touches the real ~/.launchfile and never talks to docker.
 */
export interface BootstrapDeps {
	dockerBootstrap?: (opts: DockerBootstrapOpts) => Promise<BootstrapResult[]>;
	macosBootstrap?: (
		opts: MacosBootstrapOpts,
	) => Promise<MacosBootstrapResult[]>;
	/**
	 * Loads the optional macOS provider. It is imported only when this command
	 * needs it: to run bootstrap when `macosBootstrap` is not injected, or to
	 * build the failure record. A host without the provider never imports it.
	 */
	importMacos?: () => Promise<typeof import("@launchfile/macos-dev")>;
	indexDir?: string;
	recordDir?: string;
}

export async function handleBootstrap(
	target: string | undefined,
	flags: BootstrapFlags,
	deps: BootstrapDeps = {},
): Promise<void> {
	if (flags.components !== undefined) {
		console.error("--components is `up`'s component selector; `bootstrap` does not narrow with it.");
		console.error("Use --component <name> to limit bootstrap to a single component.");
		process.exit(1);
	}

	const deployment = await resolveDeploymentTarget(target, deps.indexDir);

	if (deployment.entry.provider === "docker") {
		// Identity (#48): use the same slug docker keyed its state under.
		const slug = dockerSlugFor(deployment.entry);

		// Source location (#25): prefer the path the docker provider persisted
		// at `up` time so we can re-read the Launchfile from anywhere. Fall back
		// to the legacy cwd/source guesses for state written before this landed.
		const launchfilePath = await resolveLaunchfilePath(slug, deployment.entry);

		let content: string;
		try {
			content = await readFile(launchfilePath, "utf-8");
		} catch (err) {
			console.error(
				`Error: could not read Launchfile at ${stripControlInline(launchfilePath)}. ` +
				`Run \`launchfile bootstrap\` from the directory containing the Launchfile, ` +
				`or specify the deployment target explicitly.`,
			);
			// Node's one-line fs message repeats the path, which comes from saved state.
			console.error(`  Underlying error: ${stripControlInline((err as Error).message)}`);
			process.exit(1);
		}

		const launch = readLaunch(content);

		const results = await (deps.dockerBootstrap ?? dockerBootstrap)({
			launch,
			slug,
			component: flags.component,
			reveal: flags.reveal,
		});

		if (results.length === 0) process.exit(0);
		const failed = results.find((r) => !r.ok);
		if (failed) await recordBootstrapFailure(launch, slug, failed, deps.recordDir);
		process.exit(failed ? 1 : 0);
	}

	if (deployment.entry.provider === "macos") {
		try {
			const importMacos =
				deps.importMacos ?? (() => import("@launchfile/macos-dev"));
			const projectDir = deployment.entry.source;
			const bootstrap =
				deps.macosBootstrap ?? (await importMacos()).launchBootstrap;
			const results = await bootstrap({
				projectDir,
				component: flags.component,
				reveal: flags.reveal,
			});
			if (results.length === 0) process.exit(0);
			const failed = results.find((r) => !r.ok);
			if (failed) {
				// Redaction runs in this process, against the macos provider's live
				// registry — hence the provider's own error builder rather than the
				// docker one a few lines up (#44).
				const content = await readFile(join(projectDir, "Launchfile"), "utf-8").catch(
					(err: Error) => {
						throw new Error(stripControlInline(err.message), { cause: err });
					},
				);
				const launch = readLaunch(content);
				const macos = await importMacos();
				const error = macos.macosLaunchError({
					phase: "bootstrap",
					key: sourceErrorKey(projectDir),
					app: launch.name,
					component: failed.component,
					message: `bootstrap [${failed.component}] failed with exit code ${failed.exitCode}`,
					command: failed.command,
					exitCode: failed.exitCode,
					stdout: failed.stdout,
					stderr: failed.stderr,
					env: macos.declaredEnvKeys(launch, failed.component),
				});
				await writeLaunchErrorRecord(error.context, deps.recordDir).catch(
					() => undefined,
				);
				console.error("  Captured. Run `launchfile diagnose` for the full context.");
			}
			process.exit(failed ? 1 : 0);
		} catch (err) {
			console.error(`Error: ${(err as Error).message}`);
			process.exit(1);
		}
	}

	console.error(`Unsupported provider: ${stripControlInline(deployment.entry.provider)}`);
	process.exit(1);
}

/**
 * Capture a failed bootstrap so `launchfile diagnose` can show it (#44).
 *
 * `dockerBootstrap` reports failures instead of throwing, which is what D-48
 * requires — a bootstrap failure never affects deploy status. The record is
 * written with `disposition: "reported"` so `diagnose` says so out loud rather
 * than presenting it as a launch failure.
 *
 * Redaction runs here because this is still the process that ran the command:
 * `dockerLaunchError` scrubs against the docker provider's live registry.
 */
async function recordBootstrapFailure(
	launch: NormalizedLaunch,
	slug: string,
	failed: BootstrapResult,
	recordDir?: string,
): Promise<void> {
	const error = dockerLaunchError({
		phase: "bootstrap",
		key: slug,
		slug,
		app: launch.name,
		component: failed.component,
		message: `bootstrap [${failed.component}] failed with exit code ${failed.exitCode}`,
		command: failed.command,
		exitCode: failed.exitCode,
		stdout: failed.stdout,
		stderr: failed.stderr,
		env: declaredEnvKeys(launch, failed.component),
	});
	await writeLaunchErrorRecord(error.context, recordDir).catch(() => undefined);
	console.error("  Captured. Run `launchfile diagnose` for the full context.");
}

/**
 * Locate the Launchfile to re-read for a docker deployment (#25).
 *
 * 1. Persisted `sourcePath` from docker state (local sources) — works from
 *    any cwd. This is the path the provider recorded at `up` time.
 * 2. Legacy fallbacks for state written before source persistence:
 *    - local source → `<source>/Launchfile`
 *    - catalog/url  → `<cwd>/Launchfile` (best effort; the user must be cd'd
 *      into a checkout, matching the previous behavior).
 */
async function resolveLaunchfilePath(
	slug: string,
	entry: DeploymentEntry,
): Promise<string> {
	const persisted = await loadDockerSource(slug);
	if (persisted?.sourcePath) return persisted.sourcePath;

	if (entry.sourceType === "local") {
		return join(entry.source, "Launchfile");
	}
	return join(process.cwd(), "Launchfile");
}
