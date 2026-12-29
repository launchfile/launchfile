/**
 * Main provider orchestration — docker compose lifecycle management.
 */

import { accessSync, constants as fsConstants, realpathSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
import { createInterface } from "node:readline";
import {
	buildLaunchErrorContext,
	canonicalSourceUrl,
	LaunchError,
	MissingOperatorStoragePathError,
	readLaunch,
	selectionClosure,
	UnboundOperatorStorageError,
} from "@launchfile/sdk";
import {
	normalizeAppUrl,
	printedPrimaryEndpoint,
	publishedAddress,
} from "./app-url.js";
import { checkPrereqs, composeSupportsIgnoreBuildable } from "./prereqs.js";
import { resolveSource } from "./source-resolver.js";
import {
	loadState,
	initState,
	instanceSlug,
	saveState,
	ensureStateDir,
	composePath,
	composeProject,
	stateDir,
	stateBaseDir,
	hashLaunchfile,
	writePrivateFile,
	type DockerState,
	type StateEndpoint,
} from "./state.js";
import { ownPublishedSlots } from "./own-ports.js";
import { allocatePorts } from "./port-allocator.js";
import {
	launchToCompose,
	type HealthWindow,
	type InitOnlyDatabases,
	type InitOnlyExtensions,
	type StorageBind,
	type UnsuppliedRequiredVar,
} from "./compose-generator.js";
import { redactSecrets } from "./redact.js";
import { planReleases, runReleases } from "./release.js";
import { shell, shellStream } from "./shell.js";
import { getLogger, withSpan } from "./logger.js";
import {
	captureComposeLogs,
	declaredEnvKeys,
	DOCKER_PROVIDER,
	dockerErrorKey,
	dockerLaunchError,
	inPhase,
	type PhaseContext,
} from "./errors.js";
import { readdir } from "node:fs/promises";

/**
 * Reads a docker volume's existence. Injected in tests; defaults to `shell`.
 */
export type VolumeProbe = (
	cmd: string,
	args: string[],
) => Promise<{ exitCode: number; stdout: string; stderr: string }>;

const defaultProbe: VolumeProbe = (cmd, args) =>
	shell(cmd, args, { allowFailure: true, silent: true });

/**
 * Resolve the volume Compose actually created for a compose-file volume KEY,
 * or null when none exists.
 *
 * Compose scopes every volume it creates to the project, so the bare key from
 * the compose file matches nothing on the host and a lookup by that name would
 * report "absent" for a volume that is plainly there. The query goes through
 * the two labels Compose writes on each volume it creates — the project and
 * the unscoped key — so the answer holds whatever naming scheme the installed
 * Compose uses. A docker failure returns null: a warning this provider cannot
 * ground is worse than none.
 */
export async function composeVolumeName(
	project: string,
	volumeKey: string,
	probe: VolumeProbe = defaultProbe,
): Promise<string | null> {
	const result = await probe("docker", [
		"volume",
		"ls",
		"--quiet",
		"--filter",
		`label=com.docker.compose.project=${project}`,
		"--filter",
		`label=com.docker.compose.volume=${volumeKey}`,
	]);
	if (result.exitCode !== 0) return null;
	const name = result.stdout.trim().split("\n")[0]?.trim();
	return name ? name : null;
}

/**
 * The §10 rule 8 warning for `config.extensions` on a postgres service whose
 * data volume already exists.
 *
 * It reports what this provider does — it creates no extension on this run —
 * and never what the database now contains: the provider does not query the
 * database, so an extension created by hand earlier is indistinguishable from
 * one that was never created. Both remedies are named, with the cost of the
 * destructive one stated.
 */
export function initOnlyExtensionsWarning(
	entry: InitOnlyExtensions,
	volumeName: string,
): string {
	return (
		`${entry.service}: config.extensions (${entry.extensions.join(", ")}) reaches postgres ` +
		"through an init script postgres reads only while it initializes an empty data directory. " +
		`Volume ${volumeName} already exists, so this run creates none of them. ` +
		"To have this provider create them, run `launchfile down --destroy` then `launchfile up` — " +
		`that deletes ${entry.service}'s data. To keep the data, run the CREATE EXTENSION ` +
		"statements against the running database yourself."
	);
}

/**
 * The advisory for a SQL service whose named `database` uses ride on an init
 * script the image has already run past — the same shape and remedies as
 * {@link initOnlyExtensionsWarning}, for the same reason.
 */
export function initOnlyDatabasesWarning(
	entry: InitOnlyDatabases,
	volumeName: string,
): string {
	return (
		`${entry.service}: the named database uses (${entry.databases.join(", ")}) reach the server ` +
		"through an init script it reads only while it initializes an empty data directory. " +
		`Volume ${volumeName} already exists, so this run creates none of them. ` +
		"To have this provider create them, run `launchfile down --destroy` then `launchfile up` — " +
		`that deletes ${entry.service}'s data. To keep the data, create the databases against ` +
		"the running server yourself."
	);
}

export interface DockerUpOpts {
	dryRun?: boolean;
	/** Skip confirmation prompt for remote Launchfiles */
	yes?: boolean;
	/**
	 * Instance label (#240, D-55): folded into the effective slug
	 * (`<base-slug>-<label>`), which keys the state dir, compose project — and
	 * through project scoping the volumes and network — and the port
	 * allocations. Two `up` runs with different labels are fully isolated
	 * instances; absent, the slug and every existing deployment are unchanged.
	 */
	name?: string;
	/**
	 * Component selector (#77): if non-empty, these components plus their
	 * transitive downward `depends_on` closure are started (D-41). The start-set
	 * is computed from the SDK's `selectionClosure` — the same definition the
	 * macOS provider uses — so both produce the identical running topology (P-5),
	 * rather than leaning on compose's implicit `depends_on` expansion. Each
	 * closure member's `requires` come along via compose `depends_on`. Empty =
	 * all components.
	 */
	components?: string[];
	/**
	 * Operator-supplied host paths for `content: operator` volumes (D-50):
	 * `--storage <volume>=<path>` / `--storage <component>.<volume>=<path>`,
	 * keyed as typed (the component/volume split happens against the parsed
	 * Launchfile). Relative paths resolve against the invocation cwd. The
	 * explicit flag map is the only source this provider consults today; per
	 * D-50 rule 1 it takes precedence over any provider-config map, so a
	 * config channel added later slots in below it, never above.
	 */
	storage?: Record<string, string>;
	/**
	 * Orchestrator-supplied publication context (#290): the public URL of the
	 * app's PRIMARY endpoint when routing is owned outside the compose project
	 * (reverse proxy, tunnel, edge). Feeds `ComposeOpts.appUrl` — see its
	 * docblock for the semantics, the single-primary-endpoint fence, and the
	 * refuse-never-degrade validation — and is persisted in `DockerState` so
	 * bootstrap and re-runs resolve the same `$app.*` (D-49). A run that omits
	 * it keeps the recorded value; supply a different one to replace it.
	 */
	appUrl?: string;
}

/**
 * A deploy refused because a `required:` variable arrived from neither the
 * Launchfile nor the operator (D-52, PROVIDERS.md §10 rule 8, deploying branch).
 *
 * The message names every offending component and variable in one go, and never
 * prints a value — for a `sensitive: true` var it would be a credential, and for
 * the rest it would be noise the operator already knows.
 *
 * It is a `LaunchError` so the CLI persists it as a failure record with
 * `unsupplied[]` filled in, which `launchfile diagnose` renders — otherwise a
 * refusal would leave the previous, unrelated failure on disk as if it were
 * current. The record carries names only: no value ever enters this class. The
 * phase is `resolve`, the pre-deploy slot the refusal fires in — nothing has
 * been provisioned when it throws — and the `expectedRefusal` marker still keeps
 * the CLI's print-and-exit UX and keeps the span log at debug.
 */
export class UnsuppliedRequiredEnvError extends LaunchError {
	/** An operator-fixable precondition, not a crash — see `ExpectedRefusal`. */
	readonly expectedRefusal = true as const;
	readonly vars: UnsuppliedRequiredVar[];

	constructor(vars: UnsuppliedRequiredVar[], record: PhaseContext) {
		const lines = vars.map(
			({ component, key, sensitive }) =>
				`  - ${component}: ${key}${sensitive ? " (sensitive)" : ""}`,
		);
		const message =
			`Cannot launch: ${vars.length} required environment variable${vars.length === 1 ? "" : "s"} ` +
			"had no value.\n" +
			`${lines.join("\n")}\n` +
			"The Launchfile declares them `required:` with no `default:`, `generator:`, or resource\n" +
			"binding, so you supply them. Set them in the environment and run `up` again, e.g.\n" +
			`  ${vars[0]!.key}=<value> launchfile up`;
		super(
			buildLaunchErrorContext(
				{
					phase: "resolve",
					provider: DOCKER_PROVIDER,
					key: record.key,
					slug: record.slug,
					app: record.app,
					message,
					env: record.env,
					unsupplied: vars.map(({ component, key }) => ({ component, variable: key })),
				},
				redactSecrets,
			),
		);
		this.name = "UnsuppliedRequiredEnvError";
		this.vars = vars;
	}
}

/**
 * A launch stopped because no selected component survived the generator's
 * refusals and skips (D-44, D-60, D-61, D-64, D-65 — every kind alike). Each
 * refusal has already printed its own reason, so this names only the outcome.
 * Thrown before any compose file is written and before compose runs: given
 * `services: {}`, `up` would fail with compose's error in place of the
 * provider's, and `--dry-run` would print an empty plan as if it were valid.
 */
export class NothingToStartError extends Error {
	/** An operator-fixable precondition, not a crash — see `ExpectedRefusal`. */
	readonly expectedRefusal = true as const;

	constructor() {
		super("nothing to start: every selected component was refused or skipped");
		this.name = "NothingToStartError";
	}
}

/**
 * A deploy refused because the slug's existing state was created from a
 * different source (D-55): adopting it would hand another source's live
 * containers, volumes, and secrets to whatever is being launched now.
 * The message names the existing project and the remedies; nothing is
 * touched before the throw.
 */
export class ForeignSourceError extends Error {
	/** An operator-fixable precondition, not a crash — see `ExpectedRefusal`. */
	readonly expectedRefusal = true as const;

	constructor(details: ForeignSourceDetails) {
		super(foreignSourceMessage(details));
		this.name = "ForeignSourceError";
	}
}

// Both D-50 refusals are the SDK's, so one CLI catch serves every provider
// that raises them. Re-exported here to keep this module's public API stable.
export { MissingOperatorStoragePathError, UnboundOperatorStorageError };

export interface ForeignSourceDetails {
	slug: string;
	project: string;
	existingSource: string;
	currentSource: string;
	/** The recorded source is a local checkout — "run from its directory" applies. */
	existingIsLocal: boolean;
}

/**
 * Shared by the refusal and the dry-run warning, so both say the same thing.
 * Either source may be a URL carrying credentials; they are masked here, where
 * the message is built (D-18, D-71). The raw `sourceUrl` the D-55 comparison
 * and the state file use is not touched.
 */
export function foreignSourceMessage(details: ForeignSourceDetails): string {
	const remedies = [
		"  - launch a separate instance from here: launchfile up --name <label>",
		...(details.existingIsLocal
			? [
					"  - or update the existing deployment by running `launchfile up` from its source directory,",
				]
			: []),
		`  - or tear the existing deployment down first: launchfile down ${details.slug} --destroy`,
	];
	return (
		`"${details.slug}" (compose project ${details.project}) is already deployed from a different source.\n` +
		`  Existing source: ${redactSecrets(details.existingSource)}\n` +
		`  This source:     ${redactSecrets(details.currentSource)}\n` +
		`Refusing to adopt that deployment's containers, volumes, and secrets. Either:\n` +
		remedies.join("\n")
	);
}

/** Human name for a deployment's source: its path, its URL, or the catalog. */
function describeSource(
	sourceType: string | undefined,
	sourcePath: string | undefined,
	sourceUrl: string | undefined,
): string {
	if (sourcePath) return sourcePath;
	if (sourceUrl) return sourceUrl;
	if (sourceType === "catalog") return "the launchfile catalog";
	return sourceType ?? "unknown (pre-source-tracking state)";
}

/**
 * Path equality for the foreign-source guard, resolved through symlinks so a
 * differently-spelled route to the same checkout (`/tmp` vs `/private/tmp`)
 * is never a false refusal. A path that no longer resolves keeps the plain
 * string verdict — unequal strings stay foreign.
 */
function samePath(a: string, b: string): boolean {
	if (a === b) return true;
	try {
		return realpathSync(a) === realpathSync(b);
	} catch {
		return false;
	}
}

/** component name → compose service name (mirrors compose-generator). */
function serviceNameFor(appName: string, componentName: string): string {
	return componentName === "default" ? appName : `${appName}-${componentName}`;
}

/**
 * Identity + source information for a docker deployment, returned to the
 * caller so the unified CLI keys its deployment index by the SAME slug the
 * docker provider uses (#48), and can re-locate the Launchfile later (#25).
 */
export interface DockerUpResult {
	/** Effective slug — instance-qualified when `opts.name` was given (D-55). */
	slug: string;
	appName: string;
	sourceType: "local" | "catalog" | "url";
	/** Absolute Launchfile path for local sources; undefined otherwise. */
	sourcePath?: string;
	/** Canonical URL (`canonicalSourceUrl`) for url sources; undefined otherwise. */
	sourceUrl?: string;
}

export async function dockerUp(source: string, opts: DockerUpOpts = {}): Promise<DockerUpResult> {
	// Every throw below is tagged with the phase it happened in, at the throw
	// site where the phase is known, and carries an already-redacted context the
	// CLI persists for `launchfile diagnose` (#44). Phases are the D-48 slot
	// names plus the pre-slot failure points, never command names.
	const sourceContext: PhaseContext = { key: dockerErrorKey({ source }) };

	// Resolve source before the span so we have the slug for span context
	const resolved = await inPhase("resolve", sourceContext, () => resolveSource(source));

	// Effective slug (D-55): instance-qualified when a name was given. Every
	// slug-keyed value below — state, compose project, ports, error records —
	// uses this, never the base slug, so named instances never share any of
	// them. An invalid label is an expected refusal and throws here, before
	// anything exists.
	const slug = instanceSlug(resolved.slug, opts.name);

	// Publication context (#290): validated and normalized before anything is
	// provisioned — a malformed URL is an expected refusal (InvalidAppUrlError),
	// never a degraded $app.* or a silent localhost fallback.
	const suppliedAppUrl =
		opts.appUrl === undefined ? undefined : normalizeAppUrl(opts.appUrl);

	const key = dockerErrorKey({ slug });

	// Anything that escapes without a phase still gets a record, tagged
	// `unknown` rather than guessed at — an untagged failure would leave
	// `diagnose` with nothing to show for a run that visibly failed.
	return inPhase("unknown", { key, slug }, () =>
	withSpan("up", { source, slug }, async () => {
		const log = getLogger();

		// Check prerequisites
		if (!opts.dryRun) {
			const prereqs = await checkPrereqs();
			if (!prereqs.ok) {
				console.error("\nMissing prerequisites:");
				for (const m of prereqs.missing) console.error(`  - ${m}`);
				throw dockerLaunchError({
					phase: "prereq",
					key,
					slug,
					message: `Missing prerequisites: ${prereqs.missing.join("; ")}`,
				});
			}
		}

		// Parse Launchfile
		const launch = await inPhase("parse", { key, slug }, async () =>
			readLaunch(resolved.yaml),
		);
		const componentNames = Object.keys(launch.components);

		// Identity + declared env names, shared by every phase context below.
		// `declaredEnvKeys` reads names from the Launchfile — no resolved value is
		// ever in scope here, so none can reach a record.
		const failure = (extra: Partial<PhaseContext> = {}): PhaseContext => ({
			key,
			slug,
			app: launch.name,
			env: declaredEnvKeys(launch),
			...extra,
		});

		// Resolve component selector (#77) into its D-41 start-set: selected
		// components + their transitive downward `depends_on` closure. Empty = all.
		const selection = selectionClosure(launch, opts.components ?? []);
		if (selection.unknown.length > 0 || selection.resources.length > 0) {
			console.error(`\nCannot select: ${[...selection.unknown, ...selection.resources].join(", ")}`);
			for (const r of selection.resources) {
				console.error(`  - "${r}" is a backing resource, not a component; select the component that requires it.`);
			}
			for (const u of selection.unknown) {
				console.error(`  - "${u}" matches no component. Available: ${componentNames.join(", ")}`);
			}
			process.exit(1);
		}
		const selectorActive = (opts.components?.length ?? 0) > 0;
		// Pass the explicit closure to `compose up` rather than relying on compose's
		// implicit depends_on expansion, so the start-set matches macOS exactly.
		const selectedServices = selectorActive
			? selection.start.map((name) => serviceNameFor(launch.name, name))
			: [];
		// When a selector is active, the post-up summary reports only the components
		// actually started this invocation (#77) — now the full closure, not just
		// the directly-named ones. Undefined means "report all".
		const summaryOnly = selectorActive ? new Set(selection.start) : undefined;

		// Security: prompt for confirmation before executing remote Launchfiles.
		// Remote content can specify arbitrary images, commands, and env vars.
		if (resolved.source !== "local" && !opts.yes && !opts.dryRun) {
			const resources = componentNames.flatMap((name) => {
				const comp = launch.components[name];
				// Host-capability entries (D-44) are not backing resources
				return (comp?.requires ?? []).filter((r) => !r.host).map((r) => r.type);
			});
			const images = componentNames
				.map((name) => launch.components[name]?.image)
				.filter(Boolean) as string[];
			const buildComponents = componentNames.filter(
				(name) => launch.components[name]?.build,
			);

			console.log(`  App: ${launch.name} (${slug})`);
			if (resources.length) console.log(`  Resources: ${resources.join(", ")}`);
			if (images.length) console.log(`  Images: ${images.join(", ")}`);
			if (buildComponents.length) console.log(`  Builds from source: ${buildComponents.join(", ")}`);
			console.log("");

			const confirmed = await confirm("  Proceed? [Y/n] ");
			if (!confirmed) {
				console.log("Aborted.");
				process.exit(0);
			}
		}

		// Persisted source info (#25): records where the Launchfile came from
		// so bootstrap/inspect can re-read it independent of the caller's cwd.
		// A URL is recorded in its canonical form: credentials are never
		// persisted, and they do not identify the source (D-55 rule 3).
		const sourceInfo = {
			sourceType: resolved.source,
			sourcePath: resolved.source === "local" ? resolved.path : undefined,
			sourceUrl:
				resolved.source === "url" && resolved.url !== undefined
					? canonicalSourceUrl(resolved.url)
					: undefined,
		};

		// Load or init state
		let state = await loadState(slug);

		// Foreign-source guard (#240, D-55): existing state recorded from a
		// different source — another checkout's path, another URL, or another
		// source type entirely (a catalog `up` over a checkout's state) — is a
		// different deployment; refuse to adopt it (silently re-pointing its
		// containers, volumes, and secrets is the clobber this guards against).
		// A dry run surfaces the same message as a warning: it writes nothing,
		// so previewing is safe. Pre-source-tracking state files record no
		// sourceType and pass through unchanged (fail-open floor — the guard
		// arms on the next legitimate `up`, which records the source). URLs
		// compare in canonical form on both sides, so a rotated credential is
		// not a different source and a state file holding a raw URL still
		// matches; the refresh below rewrites it canonical.
		const foreign =
			state !== null &&
			((state.sourceType !== undefined && state.sourceType !== sourceInfo.sourceType) ||
				(state.sourcePath !== undefined &&
					sourceInfo.sourcePath !== undefined &&
					!samePath(state.sourcePath, sourceInfo.sourcePath)) ||
				(state.sourceUrl !== undefined &&
					sourceInfo.sourceUrl !== undefined &&
					canonicalSourceUrl(state.sourceUrl) !== sourceInfo.sourceUrl));
		if (state && foreign) {
			const details: ForeignSourceDetails = {
				slug,
				project: composeProject(slug),
				existingSource: describeSource(state.sourceType, state.sourcePath, state.sourceUrl),
				currentSource: describeSource(
					sourceInfo.sourceType,
					sourceInfo.sourcePath,
					sourceInfo.sourceUrl,
				),
				existingIsLocal: state.sourceType === "local" || state.sourcePath !== undefined,
			};
			if (!opts.dryRun) throw new ForeignSourceError(details);
			console.error(`  Warning: ${foreignSourceMessage(details)}`);
		}

		if (!state) {
			state = initState(slug, launch.name, resolved.yaml, sourceInfo);
		} else {
			// Refresh recorded source info without erasing what this run cannot
			// know: a field the current source does not carry (a catalog `up`
			// has no path, a local one no URL) stays as recorded — overwriting
			// it with undefined would permanently disarm the guard above.
			state.sourceType = sourceInfo.sourceType;
			if (sourceInfo.sourcePath !== undefined) state.sourcePath = sourceInfo.sourcePath;
			if (sourceInfo.sourceUrl !== undefined) state.sourceUrl = sourceInfo.sourceUrl;

			// The recorded Launchfile hash, re-read (#441). The foreign-source
			// guard above (D-55 rule 3) compares where the source came from — a
			// path or a URL — so it cannot see a Launchfile edited in place at
			// the same path. The hash can. Different input, different action:
			// that refuses, this warns and continues, because the
			// edit-then-redeploy cycle D-49 needs in order to re-resolve
			// derived values has to keep working. The recorded hash then
			// follows the deployment this run produces.
			const currentHash = hashLaunchfile(resolved.yaml);
			if (state.launchfileHash !== undefined && state.launchfileHash !== currentHash) {
				const message =
					`the Launchfile for "${slug}" differs from the one this deployment was created from ` +
					`(recorded ${state.launchfileHash}, current ${currentHash}) — redeploying with the current one.`;
				log.warn({ slug, recordedHash: state.launchfileHash, currentHash }, message);
				console.warn(`  Warning: ${message}`);
			}
			state.launchfileHash = currentHash;
		}

		// Publication context (#290), same preservation rule as the source info
		// above: a supplied value replaces the recorded one — the derived $app.*
		// env recomputes below from it (D-49) — while omission keeps what is
		// recorded, so a later plain `up` cannot silently flip a proxied
		// deployment back to localhost.
		if (suppliedAppUrl !== undefined) state.appUrl = suppliedAppUrl;
		const appUrl = state.appUrl;

		// Allocate host ports. The deterministic-fallback seed for a named
		// instance is the effective slug, so two instances of one app prefer
		// distinct ports before probing (D-55). Unnamed deployments keep the
		// historical `launch.name` seed — changing it would move existing
		// deployments' fallback ports.
		// A live deployment's own containers hold their saved ports on the
		// wildcard address; allocation must not read that as a collision.
		const hasSavedPorts = Object.keys(state.ports ?? {}).length > 0;
		const ownPorts = hasSavedPorts
			? await inPhase("provision", failure(), () => ownPublishedSlots(composeProject(slug)))
			: undefined;
		const hostPorts = await inPhase("provision", failure(), () =>
			allocatePorts(launch.components, opts.name ? slug : launch.name, state.ports, ownPorts),
		);

		// Generate compose. `process.env` is this provider's operator channel for
		// `required:` variables the Launchfile supplies no value for (PROVIDERS.md
		// §10 rule 8) — `URL=https://wiki.example.com launchfile up` supplies one.
		// Storage paths (D-50) are absolutized here, against the invocation
		// cwd — the compose file lives in state, so a relative path in it
		// would rebase against whatever directory compose later runs from.
		const storagePaths = opts.storage
			? Object.fromEntries(
					Object.entries(opts.storage).map(([key, path]) => [key, resolvePath(path)]),
				)
			: undefined;

		const result = await inPhase("provision", failure(), async () =>
			launchToCompose(launch, {
				secrets: state.secrets,
				resourcePasswords: state.resourcePasswords,
				generatedEnv: state.generatedEnv,
				hostPorts,
				projectDir: resolved.dir,
				operatorEnv: process.env,
				storagePaths,
				appUrl,
			}),
		);

		// Fail on whatever the operator channel did not cover — before the compose
		// file is written and before any image, network, or container exists
		// (D-52; a fail branch that leaves half a stack up is worse than the
		// fabrication it replaces). Bounded by what is actually being launched:
		// a component outside the start-set, or one this provider skipped, is not
		// a launch-blocking gap (§5 rule 4). No prompt — a non-interactive
		// invocation must fail by name rather than hang on stdin. No values are
		// printed, sensitive or not.
		const launching = new Set(
			Object.keys(result.services).filter((name) => !selectorActive || selection.start.includes(name)),
		);
		const blocking = result.unsuppliedRequired.filter((v) => launching.has(v.component));
		if (blocking.length > 0) {
			throw new UnsuppliedRequiredEnvError(blocking, failure());
		}

		// D-50 rule 2, rows 2 and 3 — refused before the compose file is
		// written and before any volume exists, dry-run included. Scoped the
		// same way as required-env (§5 rule 4): a marked volume on a component
		// outside the start-set blocks nothing.
		const unboundStorage = result.unboundOperatorVolumes.filter((v) =>
			launching.has(v.component),
		);
		if (unboundStorage.length > 0) {
			throw new UnboundOperatorStorageError(unboundStorage);
		}
		const missingPaths: StorageBind[] = [];
		for (const bind of result.storageBinds) {
			if (!launching.has(bind.component)) continue;
			try {
				accessSync(bind.hostPath, fsConstants.R_OK);
			} catch {
				missingPaths.push(bind);
			}
		}
		if (missingPaths.length > 0) {
			throw new MissingOperatorStoragePathError(missingPaths);
		}

		// Past the refusal gate — from here the provider starts leaving things on
		// disk, so the state directory is created here rather than earlier.
		await ensureStateDir(slug);

		// `config.extensions` reaches postgres through an init script that only
		// an initializing, empty data directory runs, and this provider keeps
		// that directory on a named volume `down` preserves. So on a deployment
		// that has already run, a newly declared extension is never created and
		// nothing fails — the silent drop §10 rule 8 forbids. The volume's
		// existence is the trigger, not the database's contents: this provider
		// runs no SQL of its own here, so a volume that exists but never
		// initialized costs one advisory line rather than a query. Scoped to
		// the components actually starting, like the storage checks above.
		// Skipped on a dry run — that path runs no docker command at all, and
		// does not even check that docker is installed.
		if (!opts.dryRun) {
			const composeProjectName = composeProject(slug);
			for (const entry of result.initOnlyExtensions) {
				if (!launching.has(entry.component)) continue;
				const volumeName = await composeVolumeName(composeProjectName, entry.volume);
				if (volumeName !== null) {
					result.warnings.push(initOnlyExtensionsWarning(entry, volumeName));
				}
			}
			for (const entry of result.initOnlyDatabases) {
				if (!launching.has(entry.component)) continue;
				const volumeName = await composeVolumeName(composeProjectName, entry.volume);
				if (volumeName !== null) {
					result.warnings.push(initOnlyDatabasesWarning(entry, volumeName));
				}
			}
		}

		// Log warnings; refusals (un-grantable host capabilities, D-44) are
		// surfaced distinctly — a refusal is user-visible output, not a line
		// buried in a warnings list (PROVIDERS.md §11).
		for (const w of result.warnings) {
			log.warn({ warning: w }, "compose generation warning");
			if (w.startsWith("refused:")) {
				console.error(`  Refused: ${w.slice("refused: ".length)}`);
			} else {
				console.warn(`  Warning: ${w}`);
			}
		}

		// Nothing left to start (D-64 rule 3): stop here, dry run included.
		// Keyed on what the generator emitted for the start-set, never on a
		// refusal kind, so every refusal above reaches it alike.
		if (launching.size === 0) {
			throw new NothingToStartError();
		}

		// Update state. The full ports map (composite keys included) is what
		// the allocator reads back on the next `up` — persisting only the
		// primary would let every secondary endpoint move across restarts.
		state.secrets = result.secrets;
		state.resourcePasswords = result.resourcePasswords;
		state.generatedEnv = result.generatedEnv;
		state.ports = result.ports;
		state.endpoints = result.endpoints;
		state.primaryEndpoint = printedPrimaryEndpoint(
			launch,
			result.primaryEndpoint,
			result.primaryEndpoint === undefined
				? undefined
				: result.endpoints[result.primaryEndpoint]?.protocol,
		);

		const upResult: DockerUpResult = {
			slug,
			appName: launch.name,
			sourceType: sourceInfo.sourceType,
			sourcePath: sourceInfo.sourcePath,
			sourceUrl: sourceInfo.sourceUrl,
		};

		if (opts.dryRun) {
			// The YAML is always the whole project: `down` and `logs` read the
			// persisted copy later, so a selector never narrows it. Under a
			// selector the header says so, and the start-set is named beside it
			// (D-41) — from the closure, not the ports map, so a closure member
			// with no published port is still listed.
			console.log(
				selectorActive
					? "\n--- docker-compose.yml (full project file) ---\n"
					: "\n--- docker-compose.yml ---\n",
			);
			console.log(result.yaml);
			if (selectorActive) {
				console.log("");
				const wouldStart = selection.start.filter((name) => launching.has(name));
				for (const line of selectionLines(opts.components ?? [], wouldStart, componentNames)) {
					console.log(line);
				}
			}
			printSummary(
				launch.name,
				result.ports,
				summaryOnly,
				result.endpoints,
				state,
				"would be reachable at",
			);
			return upResult;
		}

		// Carry what the launch reported (compose warnings, including the D-51
		// unexecuted-`schedule` note) alongside whatever kills it.
		const warnings = result.warnings;

		// Write compose file
		await inPhase("provision", failure({ warnings }), () =>
			withSpan("up:compose", { slug }, async () => {
				// Security: compose file contains passwords in environment variables
				const file = composePath(slug);
				await writePrivateFile(file, result.yaml);
			}),
		);

		// Save state
		await inPhase("provision", failure({ warnings }), () =>
			saveState(slug, state),
		);

		const project = composeProject(slug);
		const composeFile = composePath(slug);
		const withLogs = (extra: Partial<PhaseContext> = {}): PhaseContext =>
			failure({ warnings, logs: () => captureComposeLogs(project, composeFile), ...extra });

		// Pull images for services that don't build from source
		if (result.images.length > 0) {
			await inPhase("prepare", failure({ warnings }), () =>
			withSpan("up:pull", { images: result.images }, async () => {
				const t0 = Date.now();
				process.stdout.write(`  \u2193 Pulling ${result.images.join(", ")}...`);
				const pullArgs = ["compose", "-p", project, "-f", composeFile, "pull", "--quiet"];
				// Don't try to pull images that compose will build locally.
				// --ignore-buildable needs Compose >= 2.18; older installs get
				// --ignore-pull-failures so locally-built tags don't abort the pull.
				if (result.builds.length > 0) {
					pullArgs.push((await composeSupportsIgnoreBuildable()) ? "--ignore-buildable" : "--ignore-pull-failures");
				}
				await shell("docker", pullArgs, {
					timeout: 300_000,
					silent: true,
				});
				const sec = Math.round((Date.now() - t0) / 1000);
				console.log(` done (${sec}s)`);
			}),
			);
		}

		// Build images for services with a build: config. Source builds run
		// inside docker build — nothing from the repo executes on the host.
		if (result.builds.length > 0) {
			await inPhase("prepare", failure({ warnings }), () =>
			withSpan("up:build", { services: result.builds }, async () => {
				const t0 = Date.now();
				console.log(`  \u2193 Building from source: ${result.builds.join(", ")} (this can take a few minutes)`);
				// One invocation builds all services concurrently under BuildKit
				// with a shared layer cache; output streams so the user sees
				// progress instead of silence (and no maxBuffer ceiling).
				await shellStream("docker", ["compose", "-p", project, "-f", composeFile, "build", ...result.builds], {
					timeout: 1_800_000,
				});
				const sec = Math.round((Date.now() - t0) / 1000);
				console.log(`  \u2713 Built ${result.builds.join(", ")} (${sec}s)`);
			}),
			);
		}

		// Configure resources (if any)
		const resources = componentNames.flatMap((name) => {
			const comp = launch.components[name];
			// Host-capability entries (D-44) are refused/noted, not configured
			return (comp?.requires ?? []).filter((r) => !r.host).map((r) => r.type);
		});
		for (const res of resources) {
			console.log(`  \u2193 Configuring ${res}... done`);
		}

		// Wire env vars (if any resources)
		if (resources.length > 0) {
			console.log(`  \u2193 Wiring environment variables... done`);
		}

		// Run declared release commands as one-shot containers before any app
		// service starts (SPEC.md § Failure semantics: resources ready →
		// release → start). `compose run --rm` brings each component's
		// `depends_on` up first (backing resources gate on service_healthy);
		// a non-zero exit throws and aborts the deploy here.
		const releasePlan = planReleases(launch, {
			services: result.services,
			hostPorts: result.ports,
			secrets: state.secrets,
			resourcePasswords: state.resourcePasswords,
			appUrl,
			only: summaryOnly,
		});
		if (releasePlan.length > 0) {
			// D-48: a release failure fails the DEPLOY — a different disposition
			// from the prepare and run slots either side of it.
			await inPhase("release", withLogs(), () =>
				withSpan(
					"up:release",
					{ project, components: releasePlan.map((r) => r.component) },
					async () => {
						await runReleases(releasePlan, { project, composeFile });
					},
				),
			);
		}

		// Start services
		await inPhase("run", withLogs(), () =>
			withSpan("up:start", { project }, async () => {
			process.stdout.write(`  \u2193 Starting services...`);
			// The closure's services start with their compose `depends_on` (resources)
			// pulled in automatically; components outside the closure stay down (#77).
			await shell(
				"docker",
				["compose", "-p", project, "-f", composeFile, "up", "-d", ...selectedServices],
				{ silent: true },
			);
			console.log("");
			}),
		);

		// Wait for health. SPEC.md § Failure semantics: a component that
		// never becomes healthy FAILS THE INVOCATION. A health check is not a
		// command slot, but D-48 gives it a disposition, and reporting the timeout
		// as a warning while returning success contradicts it. Containers are left
		// running so the user can inspect what never came up, and the CLI records
		// the deployment on this path so `status`/`logs`/`down` reach them.
		await inPhase("health", withLogs(), () =>
			withSpan("up:health", { project }, async () => {
				const health = await waitForHealth(project, composeFile, result.healthchecks, {
					mayExit: result.mayExit,
					healthWindows: result.healthWindows,
				});
				if (!health.ok) {
					const message = healthFailureMessage(health);
					log.warn({ project, stuck: health.stuck }, "health check timed out");
					console.error(`  ! ${message}`);
					console.error("    Containers are left running. Inspect them with: launchfile status / launchfile logs");
					throw new Error(message);
				}
				console.log(`  ✓ Health check passed`);
			}),
		);

		// Print summary
		printSummary(launch.name, result.ports, summaryOnly, result.endpoints, state);

		return upResult;
	}),
	);
}

export async function dockerDown(opts: { destroy?: boolean; slug?: string } = {}): Promise<void> {
	const slug = opts.slug ?? (await detectSlug());
	if (!slug) {
		console.error("No app specified and no active state found.");
		console.error("Usage: launchfile down [--destroy]");
		process.exit(1);
	}

	return withSpan("down", { slug, destroy: opts.destroy ?? false }, async () => {
		const state = await loadState(slug);
		if (!state) {
			console.error(`No state found for "${slug}".`);
			process.exit(1);
		}

		const project = composeProject(slug);
		const composeFile = composePath(slug);

		if (opts.destroy) {
			console.log(`Destroying ${state.appName}...`);
			await shell("docker", ["compose", "-p", project, "-f", composeFile, "down", "-v", "--remove-orphans"], {
				allowFailure: true,
			});
			// Clean up state directory
			const { rm } = await import("node:fs/promises");
			await rm(stateDir(slug), { recursive: true, force: true });
			console.log("  Removed all containers, volumes, and state.");
		} else {
			console.log(`Stopping ${state.appName}...`);
			await shell("docker", ["compose", "-p", project, "-f", composeFile, "down"], {
				allowFailure: true,
			});
			console.log("  Containers stopped. Data volumes preserved.");
			console.log("  Run `launchfile down --destroy` to remove everything.");
		}
	});
}

export async function dockerStatus(slug?: string): Promise<void> {
	const resolved = slug ?? (await detectSlug());
	if (!resolved) {
		console.log("No active apps. Run `launchfile up <slug>` to start one.");
		return;
	}

	return withSpan("status", { slug: resolved }, async () => {
		const state = await loadState(resolved);
		if (!state) {
			console.log(`No state found for "${resolved}".`);
			return;
		}

		const project = composeProject(resolved);
		const composeFile = composePath(resolved);

		console.log(`App: ${state.appName} (${resolved})`);
		console.log(`Created: ${state.createdAt}`);

		await shell("docker", ["compose", "-p", project, "-f", composeFile, "ps"], { allowFailure: true });

		if (Object.keys(state.ports).length > 0) {
			console.log("\nAccess URLs:");
			for (const line of statusLines(state.ports, state.endpoints, state)) {
				console.log(line);
			}
		}
	});
}

export async function dockerLogs(opts: { follow?: boolean; slug?: string } = {}): Promise<void> {
	const slug = opts.slug ?? (await detectSlug());
	if (!slug) {
		console.error("No app specified and no active state found.");
		process.exit(1);
	}

	const state = await loadState(slug);
	if (!state) {
		console.error(`No state found for "${slug}".`);
		process.exit(1);
	}

	const project = composeProject(slug);
	const composeFile = composePath(slug);
	const followArgs = opts.follow ? ["--follow"] : [];

	await shell("docker", ["compose", "-p", project, "-f", composeFile, "logs", ...followArgs], {
		timeout: opts.follow ? 0 : 30_000,
	});
}

export async function dockerList(): Promise<void> {
	try {
		const base = stateBaseDir();
		const entries = await readdir(base, { withFileTypes: true });
		const dirs = entries.filter((e) => e.isDirectory());

		if (dirs.length === 0) {
			console.log("No managed apps. Run `launchfile up <slug>` to start one.");
			return;
		}

		console.log("Managed apps:\n");
		for (const dir of dirs) {
			const state = await loadState(dir.name);
			if (state) {
				const portList = Object.entries(state.ports)
					.map(([name, port]) => `${name}→:${port}`)
					.join(", ");
				console.log(`  ${dir.name} (${state.appName}) ${portList ? `[${portList}]` : ""}`);
			} else {
				console.log(`  ${dir.name} (no state)`);
			}
		}
	} catch {
		console.log("No managed apps. Run `launchfile up <slug>` to start one.");
	}
}

// --- Helpers ---

/**
 * The floor of the health gate on `up`: the budget a service with no
 * `healthcheck:` gets, and the least any checked service gets. A checked
 * service's own window ({@link healthBudgetMs}) can only raise it. A
 * provider-side budget: D-48 binds the *disposition* of the failure, not the
 * number of seconds (P-11).
 */
export const HEALTH_TIMEOUT_MS = 120_000;

/**
 * How long the gate waits for one service before it counts as stuck:
 * `max(floor, start_period + retries × (interval + timeout))`.
 *
 * The gate polls from the moment `compose up` returns, so `start_period` is
 * part of the wait. After it, Docker needs `retries` consecutive failures to
 * mark the container unhealthy, each costing up to `interval + timeout`; a
 * gate that stopped earlier would fail a deploy the container's own check had
 * not given up on (#574, SPEC.md § health). The floor keeps every deploy that
 * passes today passing, and is the whole budget when `window` is absent.
 */
export function healthBudgetMs(
	window: HealthWindow | undefined,
	floorMs: number = HEALTH_TIMEOUT_MS,
): number {
	if (window === undefined) return floorMs;
	const declared =
		window.startPeriodMs + window.retries * (window.intervalMs + window.timeoutMs);
	return Math.max(floorMs, declared);
}

/** One service the health gate gave up on, and the budget it got. */
export interface StuckService {
	service: string;
	budgetMs: number;
}

/**
 * What the health poll saw when it stopped waiting.
 *
 * `stuck` holds the compose services that were still not healthy-and-running
 * when their own budget ran out, taken from the last poll that saw any
 * container at all. It is empty when the gate passed, and also when no
 * container ever reported — the two are told apart by `ok`. `longestBudgetMs`
 * is the most any service was given, which is how long the gate waits for a
 * container to appear at all.
 */
export interface HealthOutcome {
	ok: boolean;
	stuck: readonly StuckService[];
	longestBudgetMs: number;
}

/**
 * What a health-gate timeout says, in the record and on stderr.
 *
 * Every stuck service is named with the budget it got — budgets differ per
 * service once a file declares `health:` durations — so "did not become
 * healthy" is actionable. "No component became healthy" is untrue whenever
 * four of five are healthy and one is stuck — the ordinary case — and this is
 * the record built to hold the useful facts about a failure.
 */
export function healthFailureMessage(outcome: HealthOutcome): string {
	if (outcome.stuck.length === 0) {
		return `no container was running after ${outcome.longestBudgetMs / 1000}s`;
	}
	const named = outcome.stuck
		.map((s) => `${s.service} within ${s.budgetMs / 1000}s`)
		.join(", ");
	return `component(s) did not become healthy: ${named}`;
}

/** A row of `docker compose ps --format json`, as the health gate reads it. */
export interface PsContainer {
	State: string;
	Health: string;
	Name?: string;
	Service?: string;
	ExitCode?: number;
}

/**
 * Whether one `docker compose ps` row counts as healthy, given the generator's
 * record of which services it wrote a `healthcheck:` block for
 * (`ComposeResult.healthchecks`, keyed by compose service name — the same
 * string `ps` returns as `Service`).
 *
 * The row's `Health` field cannot answer this on its own: docker reports `""`
 * both for a service that declares no check and for a checked container whose
 * check has not been evaluated yet. A crash-looping container sits in the
 * second state for ~230ms windows, and any poll landing in one used to pass the
 * gate (#325). So the declared-check fact comes from the generator, and `Health`
 * only ever answers the narrower question "has this declared check passed".
 *
 * Fail-closed in both directions: a service that declares a check is healthy
 * only at `healthy`, and a container that matches no generated service at all
 * is never healthy. The poll that feeds this is scoped to the generated
 * services ({@link healthPsArgs}), so an orphan left behind by a rename never
 * reaches here; a row that still does is a gap to report, not one to absorb
 * into a pass (the D-51/D-52 posture).
 *
 * A service in `ComposeResult.mayExit` (restart `no` or `on-failure`) is
 * allowed to end: Docker leaves it stopped after an exit 0, so that row passes.
 * An exited row with a non-zero or missing exit code fails, and a row that is
 * still running or restarting gates like any other service.
 */
export function isContainerHealthy(
	container: PsContainer,
	healthchecks: Readonly<Record<string, boolean>>,
	mayExit: ReadonlySet<string> = new Set(),
): boolean {
	const service = container.Service;
	if (service === undefined || !Object.hasOwn(healthchecks, service)) return false;

	if (container.State === "exited" && mayExit.has(service)) {
		return container.ExitCode === 0;
	}
	if (container.State !== "running") return false;

	return healthchecks[service] ? container.Health === "healthy" : true;
}

/** One `docker compose ps --format json` poll. Injected by the tests. */
export type ComposePs = () => Promise<{ exitCode: number; stdout: string }>;

/**
 * The `docker compose ps` argv for one health poll, scoped to the services the
 * generator emitted.
 *
 * `up -d` runs without `--remove-orphans`, so a container whose service was
 * renamed or removed keeps running, and an unscoped `ps` still lists it under
 * its old `Service` name. That name is not a key of `healthchecks`, so the
 * fail-closed match holds the gate open for the whole budget and then names a
 * component the app no longer has. Naming the generated services keeps the poll
 * to what this `up` wrote.
 *
 * `--all` keeps exited containers in the list. Without it a job that has
 * already finished drops out of the rows, and a project whose only service is
 * that job reports no container at all for the whole budget.
 *
 * With no generated services there is nothing the gate can accept, so the bare
 * poll it returns then costs nothing: every row fails closed either way.
 */
export function healthPsArgs(
	project: string,
	composeFile: string,
	healthchecks: Readonly<Record<string, boolean>>,
): string[] {
	return [
		"compose",
		"-p",
		project,
		"-f",
		composeFile,
		"ps",
		"--all",
		"--format",
		"json",
		...Object.keys(healthchecks),
	];
}

export interface WaitForHealthOpts {
	/**
	 * The budget floor, and the whole budget for a service with no window.
	 * Defaults to {@link HEALTH_TIMEOUT_MS}; tests lower it.
	 */
	maxWaitMs?: number;
	/** Gap between polls. Defaults to 3s. */
	pollIntervalMs?: number;
	/** How to read container status. Defaults to `docker compose ps`. */
	ps?: ComposePs;
	/** Services that pass by exiting 0 (`ComposeResult.mayExit`). */
	mayExit?: readonly string[];
	/**
	 * Each checked service's emitted healthcheck durations
	 * (`ComposeResult.healthWindows`). A service absent here gets the floor.
	 */
	healthWindows?: Readonly<Record<string, HealthWindow>>;
	/** The clock the deadlines are read against. Defaults to `Date.now`. */
	now?: () => number;
}

export async function waitForHealth(
	project: string,
	composeFile: string,
	healthchecks: Readonly<Record<string, boolean>>,
	opts: WaitForHealthOpts = {},
): Promise<HealthOutcome> {
	const log = getLogger();
	const floorMs = opts.maxWaitMs ?? HEALTH_TIMEOUT_MS;
	const pollInterval = opts.pollIntervalMs ?? 3_000;
	const ps: ComposePs =
		opts.ps ??
		(() =>
			shell("docker", healthPsArgs(project, composeFile, healthchecks), {
				allowFailure: true,
				silent: true,
			}));
	const mayExit = new Set(opts.mayExit ?? []);
	const now = opts.now ?? Date.now;

	// Each service has its own deadline. A service that is still not healthy
	// when its own budget runs out is stuck, and the gate fails then — it does
	// not wait out a slow sibling's longer window first. A row the generator
	// did not emit gets the floor, like a service with no check.
	const budgetOf = (service: string): number =>
		healthBudgetMs(opts.healthWindows?.[service], floorMs);
	const longestBudgetMs = Math.max(
		floorMs,
		...Object.keys(healthchecks).map(budgetOf),
	);
	const start = now();
	let stuck: StuckService[] = [];

	while (now() - start < longestBudgetMs) {
		const elapsed = now() - start;
		log.trace({ elapsed, project }, "health poll");

		const result = await ps();

		if (result.exitCode !== 0) {
			await new Promise((r) => setTimeout(r, pollInterval));
			continue;
		}

		// Parse container status — each line is a JSON object
		const lines = result.stdout.trim().split("\n").filter(Boolean);
		const unhealthy: StuckService[] = [];
		let hasContainers = false;

		for (const line of lines) {
			try {
				const container = JSON.parse(line) as PsContainer;
				hasContainers = true;
				if (!isContainerHealthy(container, healthchecks, mayExit)) {
					const service = container.Service || container.Name || "(unnamed container)";
					unhealthy.push({ service, budgetMs: budgetOf(service) });
				}
			} catch {
				// Skip unparseable lines
			}
		}

		if (hasContainers) {
			if (unhealthy.length === 0) return { ok: true, stuck: [], longestBudgetMs };
			stuck = unhealthy;
			const expired = unhealthy.filter((s) => now() - start >= s.budgetMs);
			if (expired.length > 0) return { ok: false, stuck: expired, longestBudgetMs };
		}

		await new Promise((r) => setTimeout(r, pollInterval));
	}

	return { ok: false, stuck, longestBudgetMs };
}

/** The component a ports-map key belongs to (`caddy:https` → `caddy`). */
export function componentOfPortKey(
	key: string,
	endpoints?: Record<string, StateEndpoint>,
): string {
	return endpoints?.[key]?.component ?? key.split(":")[0]!;
}

/**
 * What a printout reads to place the orchestrator-supplied publication URL
 * (D-58): the URL, and the `ports` key it asserts. One URL asserts the
 * primary endpoint only (D-58 rule 4), so every other key keeps this
 * provider's own address; with no URL every key does.
 */
export type PrintedPublication = Pick<DockerState, "appUrl" | "primaryEndpoint">;

/**
 * Human-readable address for a published endpoint. HTTP-family protocols get
 * a browsable URL; raw tcp/udp/grpc endpoints get `localhost:<port> (<proto>)`
 * because an `http://` link to an SMTP or DNS port would be wrong. Keys with
 * no endpoint metadata (state files written by older versions) keep the
 * legacy `http://` form.
 *
 * The http/https choice is NOT made here: `publishedAddress` makes it, the
 * same call `$app.url` goes through, so the address printed to the operator
 * and the address written into the app's own config are one derivation
 * (#473). `protocol` is the endpoint's EFFECTIVE protocol as persisted in
 * state (D-61 rule 2), which is why an active certificate needs no second
 * branch here.
 *
 * `appUrl` is the supplied publication URL, passed only for the key `up`
 * recorded as `primaryEndpoint` — an `http`/`https` primary, or one a declared
 * `https-origin` names (`printedPrimaryEndpoint`, §7). It prints as stored:
 * `normalizeAppUrl` ran once, when `up` recorded it, and `$app.url` is that
 * same string, so nothing re-derives here. A `tcp` or `udp` listener keeps
 * its own form even then: it has no origin (D-60 rule 2), so an
 * `http`/`https` URL asserts nothing about it.
 */
export function endpointAddress(port: number, protocol?: string, appUrl?: string): string {
	switch (protocol) {
		case "tcp":
		case "udp":
			return `localhost:${port} (${protocol})`;
		case "ws":
			return appUrl ?? `ws://localhost:${port}`;
		case "grpc":
			return appUrl ?? `localhost:${port} (${protocol})`;
		default:
			return appUrl ?? publishedAddress(protocol, port).url;
	}
}

/**
 * The address to print for one `ports` key: the supplied publication URL on
 * the primary endpoint's key, this provider's own address on every other
 * (D-58 rule 4). With no publication context, the provider's own address
 * throughout — byte-identical to a run with no URL supplied.
 */
function printedAddress(
	key: string,
	port: number,
	endpoints: Record<string, StateEndpoint> | undefined,
	publication: PrintedPublication | undefined,
): string {
	const appUrl =
		publication?.primaryEndpoint !== undefined && key === publication.primaryEndpoint
			? publication.appUrl
			: undefined;
	return endpointAddress(port, endpoints?.[key]?.protocol, appUrl);
}

/**
 * The "Access URLs" lines `status` prints, one per `ports` key. Pure, so the
 * placement of the supplied URL can be tested without state on disk or a
 * compose project.
 */
export function statusLines(
	ports: Record<string, number>,
	endpoints?: Record<string, StateEndpoint>,
	publication?: PrintedPublication,
): string[] {
	return Object.entries(ports).map(
		([key, port]) => `  ${key}: ${printedAddress(key, port, endpoints, publication)}`,
	);
}

/**
 * Build the "<component> is running at …" summary lines, one per published
 * endpoint.
 *
 * `only`, when provided, restricts the summary to that set of component names —
 * used by the component selector (#77) so a partial `up` doesn't claim that
 * components it never started are running. Composite keys (`caddy:https`)
 * match through their component (`caddy`), so a selected component reports
 * every endpoint it publishes. An undefined `only` means "report everything"
 * (the all-components default). `verb` is the tense: a dry run has started
 * nothing, so it reports what "would be reachable at" an address. Pure and
 * side-effect-free so it can be unit-tested without spinning Docker.
 */
export function summaryLines(
	appName: string,
	ports: Record<string, number>,
	only?: ReadonlySet<string>,
	endpoints?: Record<string, StateEndpoint>,
	publication?: PrintedPublication,
	verb: SummaryVerb = "is running at",
): string[] {
	const lines: string[] = [];
	for (const [key, port] of Object.entries(ports)) {
		const component = componentOfPortKey(key, endpoints);
		if (only && !only.has(component)) continue;
		const base = component === "default" ? appName : component;
		// Secondary endpoints carry their endpoint name (D-6) or container
		// port as a qualifier so multi-endpoint components stay tellable apart.
		const qualifier = key === component ? "" : ` (${endpoints?.[key]?.name ?? key.slice(component.length + 1)})`;
		lines.push(
			`  ${base}${qualifier} ${verb} ${printedAddress(key, port, endpoints, publication)}`,
		);
	}
	return lines;
}

export type SummaryVerb = "is running at" | "would be reachable at";

/**
 * The start-set lines a dry run prints under an active selector: the
 * components the selector named, the ones the run would start — the D-41
 * closure, minus any member refused earlier in the run — and the ones that
 * stay down. The summary lines only cover published ports, so this is the
 * one place a port-less closure member is named. Pure so it can be
 * unit-tested without spinning Docker.
 */
export function selectionLines(
	selector: readonly string[],
	wouldStart: readonly string[],
	all: readonly string[],
): string[] {
	const starting = new Set(wouldStart);
	const rest = all.filter((name) => !starting.has(name));
	return [
		`Selector: ${selector.join(", ")}`,
		`Would start: ${wouldStart.join(", ")}`,
		`Not started: ${rest.length > 0 ? rest.join(", ") : "none"}`,
	];
}

function printSummary(
	appName: string,
	ports: Record<string, number>,
	only?: ReadonlySet<string>,
	endpoints?: Record<string, StateEndpoint>,
	publication?: PrintedPublication,
	verb?: SummaryVerb,
): void {
	console.log("");
	for (const line of summaryLines(appName, ports, only, endpoints, publication, verb)) {
		console.log(line);
	}
}

/** Prompt user for yes/no confirmation via stdin */
function confirm(prompt: string): Promise<boolean> {
	const rl = createInterface({ input: process.stdin, output: process.stdout });
	return new Promise((resolve) => {
		rl.question(prompt, (answer) => {
			rl.close();
			resolve(answer.toLowerCase() !== "n");
		});
	});
}

/** Try to detect the current slug from the most recently updated state */
async function detectSlug(): Promise<string | null> {
	try {
		const base = stateBaseDir();
		const entries = await readdir(base, { withFileTypes: true });
		const dirs = entries.filter((e) => e.isDirectory());

		if (dirs.length === 0) return null;
		if (dirs.length === 1) return dirs[0]!.name;

		// If multiple, find most recently updated
		let latest: { name: string; time: string } | null = null;
		for (const dir of dirs) {
			const state = await loadState(dir.name);
			if (state && (!latest || state.updatedAt > latest.time)) {
				latest = { name: dir.name, time: state.updatedAt };
			}
		}
		return latest?.name ?? dirs[0]!.name;
	} catch {
		return null;
	}
}
