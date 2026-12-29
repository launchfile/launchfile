/**
 * `launchfile up [target]` — Start an app locally.
 */

import { resolve } from "node:path";
import {
	dockerErrorKey,
	dockerUp,
	type DockerUpOpts,
	type DockerUpResult,
	UnsuppliedRequiredEnvError,
} from "@launchfile/docker";
// The two D-50 refusals come from the SDK, so one catch covers both providers.
import {
	canonicalSourceUrl,
	InvalidAppUrlError,
	isLaunchError,
	type LaunchPhase,
	MissingOperatorStoragePathError,
	sourceErrorKey,
	UnboundOperatorStorageError,
} from "@launchfile/sdk";
import { detectProvider } from "../detect-provider.js";
import { resolveUpTarget } from "../resolve-target.js";
import {
	clearLaunchErrorRecord,
	errorsDir,
	writeLaunchErrorRecord,
} from "../state/errors.js";
import {
	loadIndex,
	addDeployment,
	updateDeployment,
	findBySource,
	generateDeploymentId,
	type DeploymentEntry,
} from "../state/index.js";

export interface UpFlags {
	docker?: boolean;
	native?: boolean;
	detach?: boolean;
	/**
	 * The operator turned colour off (`--no-color` or `NO_COLOR`). Only the
	 * native provider reads it: `up` prints no colour of its own.
	 */
	noColor?: boolean;
	dryRun?: boolean;
	name?: string;
	/**
	 * Component selector (D-41): these components plus their transitive downward
	 * `depends_on` closure are started, and every closure member's `requires`
	 * comes along. Passed to whichever provider runs the launch, which resolves
	 * it through the SDK's shared `selectionClosure` so both produce the same
	 * running topology (P-5). Absent or empty selects all components.
	 */
	components?: string[];
	/**
	 * The singular `--component` as typed, present only so `up` can refuse it.
	 * It is `bootstrap`'s single-component limiter, and the CLI's declared-flag
	 * table is global, so `up . --component web` parses and consumes `web` here.
	 * Without this the operator would get a whole-app start with no error.
	 */
	component?: string;
	/**
	 * Host paths for `content: operator` volumes (D-50), keyed as typed on the
	 * repeatable `--storage <volume>=<path>` / `--storage <component>.<volume>=<path>`
	 * flag — the component/volume split happens in the provider, against the
	 * parsed Launchfile.
	 */
	storage?: Record<string, string>;
	/**
	 * The public URL the app is reached at when routing is owned upstream of
	 * the provider — a reverse proxy, tunnel, or edge (D-58). Passed to the
	 * provider raw: `normalizeAppUrl` in the SDK is the only implementation of
	 * validation and normalization, and `deriveAppUrlProperties` the only
	 * implementation of what `$app.*` becomes.
	 */
	url?: string;
}

/**
 * Collaborators the command owns, injected so the failure paths are testable
 * without docker and without writing to the real `~/.launchfile` (the repo's
 * injection-over-module-mocking rule). The CLI passes none of them.
 */
export interface UpDeps {
	/** Runs the docker launch. */
	up?: (source: string, opts: DockerUpOpts) => Promise<DockerUpResult>;
	/** Imports the optional native provider. */
	importMacos?: () => Promise<typeof import("@launchfile/macos-dev")>;
	/** Deployment index directory. */
	indexDir?: string;
	/** Failure-record directory. */
	recordDir?: string;
}

/**
 * The index status for a deployment whose launch failed in `phase`, or null when
 * the launch was refused before anything started.
 *
 * The index says what exists, not what succeeded. From `release` onwards a
 * deployment is on the machine: a release runs one-shot containers that bring
 * their `depends_on` resources up first, `run` starts the app services, and the
 * health gate deliberately leaves everything running for inspection. In all
 * three cases `status`, `logs`, and `down` must reach it — including the
 * `launchfile status / launchfile logs` the health failure itself prints.
 *
 * The earlier phases (`prereq`, `resolve`, `parse`, `provision`, `prepare`) stop
 * before a container exists, so they leave no entry: an index row for a
 * deployment that was never started is the same lie in the other direction.
 */
export function failedDeploymentStatus(
	phase: LaunchPhase,
): DeploymentEntry["status"] | null {
	switch (phase) {
		case "health":
			// Containers are up and the gate never passed. That is exactly "unhealthy".
			return "unhealthy";
		case "release":
		case "run":
			// Some containers exist; which ones survived the failure is not knowable
			// from here without asking docker again on an already-failing path.
			return "unknown";
		default:
			return null;
	}
}

/**
 * The index row a failed native launch earns, if any. `health` leaves every
 * process running and unverified: `unhealthy`. `run` means one component
 * exited and the rest were left running, so the row exists for `down` to
 * reach them; the provider reports which is which on stderr, so the index
 * says only that the deployment is in an unknown state. Every earlier phase
 * of this provider stops before a process exists and earns no row.
 */
export function macosFailedDeploymentStatus(
	phase: LaunchPhase,
): DeploymentEntry["status"] | null {
	switch (phase) {
		case "health":
			return "unhealthy";
		case "run":
			return "unknown";
		default:
			return null;
	}
}

export async function handleUp(
	target: string | undefined,
	flags: UpFlags,
	deps: UpDeps = {},
): Promise<void> {
	if (flags.component !== undefined) {
		console.error(
			"--component is `bootstrap`'s single-component limiter; `up` does not select with it.",
		);
		console.error(
			"Use --components <name>[,<name>...] to start only the named components and their dependencies.",
		);
		process.exit(1);
	}

	const upTarget = resolveUpTarget(target);
	const provider = await detectProvider({ docker: flags.docker, native: flags.native });

	// The native provider launches a directory, and only a local target has
	// one. Falling back to the working directory would launch whatever
	// Launchfile sits there and record it under the target the operator typed —
	// state adopted from a different source, which D-55 rule 3 forbids.
	// Refusing is D-55's floor. The key is the missing directory, not the
	// target kind, so URL targets and any kind added later fail closed too.
	// It runs before the index is read, so a refused command writes no row.
	if (provider === "macos" && upTarget.dir === undefined) {
		const kind = upTarget.type === "url" ? "a URL" : "a catalog slug";
		console.error(
			`The native provider launches a directory; "${upTarget.value}" is ${kind}.`,
		);
		console.error(
			`Use the Docker provider (launchfile up ${upTarget.value} --docker), or run --native from the app's own directory.`,
		);
		process.exit(1);
	}

	const indexDir = deps.indexDir;
	const recordDir = deps.recordDir ?? errorsDir();

	// Index key by target kind: directory, `catalog:<slug>`, or the URL
	// itself. A URL is keyed by its canonical form, so index.json never holds
	// a credential (D-55 rule 3).
	const sourceKey = upTarget.type === "local"
		? upTarget.dir ?? resolve(upTarget.value, "..")
		: upTarget.type === "catalog"
			? `catalog:${upTarget.value}`
			: canonicalSourceUrl(upTarget.value);

	// Check for existing deployment. Identity is the (source, name) pair
	// (D-55): an unnamed `up` and each `--name <label>` from one directory are
	// distinct instances, each with its own index row.
	const index = await loadIndex(indexDir);
	const existingDeployment = findBySource(index, sourceKey, flags.name ?? null);

	const deployId = existingDeployment?.id ?? generateDeploymentId();

	/** Write this run's index row, creating it or refreshing the existing one. */
	const record = async (
		entry: Omit<DeploymentEntry, "name" | "port" | "createdAt" | "updatedAt">,
	): Promise<void> => {
		const full: DeploymentEntry = {
			...entry,
			name: flags.name ?? existingDeployment?.entry.name ?? null,
			port: null, // TODO: extract from Docker provider result
			createdAt: existingDeployment?.entry.createdAt ?? new Date().toISOString(),
			updatedAt: new Date().toISOString(),
		};
		if (existingDeployment) {
			await updateDeployment(deployId, full, indexDir);
		} else {
			await addDeployment(deployId, full, indexDir);
		}
	};

	if (provider === "docker") {
		// Resolve the source string for the Docker provider
		const dockerSource = upTarget.type === "local"
			? upTarget.value
			: upTarget.value;

		const launch = deps.up ?? dockerUp;
		let result: DockerUpResult;
		try {
			result = await withFailureRecord(
				() =>
					launch(dockerSource, {
						dryRun: flags.dryRun,
						name: flags.name,
						components: flags.components,
						storage: flags.storage,
						appUrl: flags.url,
					}),
				recordDir,
			);
		} catch (err) {
			// An unsupplied `required:` variable (D-52), an unbound/absent
			// operator storage path (D-50), or a malformed publication URL
			// (D-58) is an operator's problem to fix, not a bug — it gets the
			// provider's own message, not a stack trace. The URL refusal masks
			// any userinfo in its own message (D-18), so the raw value the
			// operator typed is never echoed here. The D-52 refusal is also a
			// `LaunchError`, so `withFailureRecord` has already written its
			// record (phase `resolve`, `unsupplied[]` names only) for `diagnose`
			// by the time this prints.
			if (
				err instanceof UnsuppliedRequiredEnvError ||
				err instanceof UnboundOperatorStorageError ||
				err instanceof MissingOperatorStoragePathError ||
				err instanceof InvalidAppUrlError
			) {
				console.error(`\n${err.message}`);
				process.exit(1);
			}
			// The launch failed, but containers may be running. Register the
			// deployment before re-throwing so the remediation the failure prints
			// resolves — `up` still exits non-zero, carrying the LaunchError.
			if (!flags.dryRun && isLaunchError(err)) {
				const status = failedDeploymentStatus(err.context.phase);
				const slug = err.context.slug;
				if (status && slug) {
					// Identity matches the success path: appName is the provider slug.
					await record({
						appName: slug,
						slug,
						provider: "docker",
						source: sourceKey,
						sourceType: upTarget.type,
						status,
					});
					console.error(
						`  Deployment ${deployId} is recorded as ${status} — \`launchfile down\` removes it.`,
					);
				}
			}
			throw err;
		}

		// Retention (#44 §H): the previous failure record for this key described a
		// launch that no longer exists. Supersede it rather than leaving stale log
		// tails on disk for `diagnose` to present as current. A failure before a
		// slug exists (`resolve`, `parse`) is keyed by the source hash instead —
		// clear that key too, or a bare `diagnose` keeps presenting the old
		// pre-slug failure after a successful launch.
		if (!flags.dryRun) {
			await clearLaunchErrorRecord(result.slug, recordDir);
			await clearLaunchErrorRecord(dockerErrorKey({ source: dockerSource }), recordDir);
		}

		if (!flags.dryRun) {
			// Identity (#48): key the index entry by the SAME slug the docker
			// provider stores its state under, derived from the Launchfile
			// `name:`. Using the provider's slug here (instead of the directory
			// basename via inferAppName) keeps `up` and `bootstrap`/`down` in
			// agreement when the project dir name != Launchfile `name:`.
			await record({
				appName: result.slug,
				slug: result.slug,
				provider: "docker",
				source: sourceKey,
				sourceType: upTarget.type,
				status: "up",
			});

			console.log(`\n  Deployment: ${deployId}`);
		}
	} else if (provider === "macos") {
		// This provider keys all state by project directory and has no
		// instance-label support yet. Refusing is D-55's floor: accepting the
		// flag while running the same single instance would silently break the
		// isolation `--name` promises.
		if (flags.name) {
			console.error("--name is not yet supported by the macOS native provider.");
			console.error(
				"It runs one instance per project directory. Use a second checkout for a second instance, or the Docker provider (--docker) for named instances.",
			);
			process.exit(1);
		}
		// The import is what "provider not available" describes, so only the
		// import is caught here. Wrapping the launch in the same try reported
		// every genuine launch failure — a failed Postgres provision, a failed
		// release — as a missing npm package, which `diagnose` cannot correct.
		const { launchUp, UnsuppliedRequiredEnvError: MacosUnsuppliedRequiredEnvError } =
			await loadMacosProvider(deps.importMacos);

		const projectDir = upTarget.dir ?? process.cwd();
		try {
			await withFailureRecord(
				() =>
					launchUp({
						projectDir,
						dryRun: flags.dryRun,
						detach: flags.detach,
						noColor: flags.noColor,
						components: flags.components,
						storage: flags.storage,
						appUrl: flags.url,
					}),
				recordDir,
			);
		} catch (err) {
			// The same operator-fixable refusals the docker branch prints — the
			// two D-50 storage ones, D-58's malformed publication URL, and the
			// D-52 unsupplied `required:` variable: the operator gets the
			// provider's message, not a trace. The D-52 refusal is a
			// `LaunchError`, so `withFailureRecord` has already written its
			// record (phase `resolve`, `unsupplied[]` names only) for `diagnose`
			// by the time this prints. Its class comes from the module loaded
			// above, because the package is optional. An installed version may
			// not export it, and `instanceof undefined` would throw a TypeError
			// that hides the real failure.
			if (
				err instanceof UnboundOperatorStorageError ||
				err instanceof MissingOperatorStoragePathError ||
				err instanceof InvalidAppUrlError ||
				(typeof MacosUnsuppliedRequiredEnvError === "function" &&
					err instanceof MacosUnsuppliedRequiredEnvError)
			) {
				console.error(`\n${err.message}`);
				process.exit(1);
			}
			// A failed health gate, or a component that exited before coming
			// up, leaves the other app processes running (SPEC.md § Failure
			// semantics fails the invocation, not the processes), so the
			// deployment is registered before re-throwing — the same row the
			// docker branch writes — and `status`/`logs`/`down` reach it. Every
			// earlier phase of this provider stops before a process exists, so
			// only `health` and `run` earn a row.
			if (!flags.dryRun && isLaunchError(err)) {
				const status = macosFailedDeploymentStatus(err.context.phase);
				if (status !== null) {
					await record({
						appName: inferAppName(upTarget.value),
						provider: "macos",
						source: sourceKey,
						sourceType: upTarget.type,
						status,
					});
					console.error(
						`  Deployment ${deployId} is recorded as ${status} — \`launchfile down\` stops it.`,
					);
				}
			}
			throw err;
		}

		// Retention (#44 §H), same rule as the docker branch: the previous record
		// for this project directory describes a launch that no longer exists.
		// `@launchfile/macos-dev` keys its records by project directory — one
		// instance per directory is the provider's identity model — and derives
		// that key from the same SDK helper, so the two cannot drift.
		if (!flags.dryRun) {
			await clearLaunchErrorRecord(sourceErrorKey(projectDir), recordDir);

			await record({
				appName: inferAppName(upTarget.value),
				provider: "macos",
				source: sourceKey,
				sourceType: upTarget.type,
				status: "up",
			});

			console.log(`\n  Deployment: ${deployId}`);
		}
	}
}

/** Load the optional native provider, or explain how to install it and stop. */
export async function loadMacosProvider(
	importMacos: () => Promise<typeof import("@launchfile/macos-dev")> = () =>
		import("@launchfile/macos-dev"),
): Promise<typeof import("@launchfile/macos-dev")> {
	try {
		return await importMacos();
	} catch (err) {
		console.error("macOS native provider not available.");
		console.error("Install: npm install -g @launchfile/macos-dev");
		console.error(`Error: ${(err as Error).message}`);
		process.exit(1);
	}
}

/**
 * Persist the structured context of a launch failure, then re-throw (#44).
 *
 * The provider builds and redacts the context inside the failing process, where
 * its secret registry is still live; this only writes what it was handed. A
 * failure carrying no context — anything not a `LaunchError` — propagates
 * unchanged rather than being recorded as a guess.
 */
export async function withFailureRecord<T>(
	run: () => Promise<T>,
	dir: string = errorsDir(),
): Promise<T> {
	try {
		return await run();
	} catch (err) {
		if (isLaunchError(err)) {
			await writeLaunchErrorRecord(err.context, dir).catch(() => undefined);
			console.error("\n  Captured. Run `launchfile diagnose` for the full context.");
		}
		throw err;
	}
}

function inferAppName(source: string): string {
	// Try to extract from path (parent dir name or Launchfile name field)
	const parts = source.replace(/\/Launchfile$/, "").split("/");
	return parts[parts.length - 1] ?? "app";
}
