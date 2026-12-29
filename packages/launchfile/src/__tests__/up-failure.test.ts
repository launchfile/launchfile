/**
 * The two things `up` does on a failing launch: capture the record, and keep the
 * deployment index honest about what is on the machine.
 *
 * Both directories are injected at temp paths — nothing here reads or writes the
 * real `~/.launchfile`, and nothing here talks to docker.
 *
 * Every `handleUp` call passes `docker: true`. Without a provider flag,
 * `detectProvider` spawns `docker info` (5 s timeout), which races Vitest's
 * 5000 ms test timeout on a busy runner.
 */

import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	dockerErrorKey,
	type DockerUpResult,
	UnsuppliedRequiredEnvError,
} from "@launchfile/docker";
import {
	buildLaunchErrorContext,
	LaunchError,
	type LaunchPhase,
	sourceErrorKey,
} from "@launchfile/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	failedDeploymentStatus,
	handleUp,
	loadMacosProvider,
	withFailureRecord,
} from "../commands/up.js";
import { handleDiagnose } from "../commands/diagnose.js";
import { resolveDeploymentTarget } from "../resolve-target.js";
import { dockerSlugFor, loadIndex } from "../state/index.js";
import { readLaunchErrorRecord } from "../state/errors.js";
import type { DeploymentIndex } from "../state/types.js";

const IDENTITY = (s: string): string => s;

let indexDir: string;
let recordDir: string;
let projectDir: string;

/** Everything the command wrote to stdout/stderr during one test. */
let output: string[];
let restore: (() => void) | null = null;

beforeEach(async () => {
	const root = await mkdtemp(join(tmpdir(), "lf-failure-"));
	indexDir = join(root, "index");
	recordDir = join(root, "records");
	projectDir = join(root, "project");
	await Promise.all([mkdir(indexDir), mkdir(recordDir), mkdir(projectDir)]);
	await writeFile(join(projectDir, "Launchfile"), "name: gov23\n");

	output = [];
	const log = console.log;
	const err = console.error;
	console.log = (...args: unknown[]) => output.push(args.join(" "));
	console.error = (...args: unknown[]) => output.push(args.join(" "));
	restore = () => {
		console.log = log;
		console.error = err;
	};
});

afterEach(() => {
	restore?.();
	restore = null;
});

function launchError(phase: LaunchPhase, message = "it broke"): LaunchError {
	return new LaunchError(
		buildLaunchErrorContext(
			{
				phase,
				provider: "docker",
				key: "gov23",
				slug: "gov23",
				app: "gov23",
				message,
			},
			IDENTITY,
		),
	);
}

function deps(up: () => Promise<never>) {
	return { up, indexDir, recordDir };
}

async function index(): Promise<DeploymentIndex> {
	return loadIndex(indexDir);
}

describe("failedDeploymentStatus", () => {
	it("records a health-gate failure as unhealthy — the containers are running", () => {
		expect(failedDeploymentStatus("health")).toBe("unhealthy");
	});

	it("records a release or run failure as unknown — some containers exist", () => {
		expect(failedDeploymentStatus("release")).toBe("unknown");
		expect(failedDeploymentStatus("run")).toBe("unknown");
	});

	it("records nothing for a failure refused before any container started", () => {
		for (const phase of [
			"prereq",
			"resolve",
			"parse",
			"provision",
			"prepare",
		] as const) {
			expect(failedDeploymentStatus(phase)).toBeNull();
		}
	});
});

describe("up, when the health gate never passes", () => {
	it("exits non-zero, and leaves a deployment every remediation command can reach", async () => {
		const message = "component(s) web did not become healthy within 120s";
		await expect(
			handleUp(projectDir, { docker: true }, deps(() => Promise.reject(launchError("health", message)))),
		).rejects.toThrow(message);

		// The index says a deployment exists, because it does: the health gate
		// leaves the containers running on purpose.
		const entries = Object.entries((await index()).deployments);
		expect(entries).toHaveLength(1);
		const [id, entry] = entries[0]!;
		expect(entry.status).toBe("unhealthy");
		expect(entry.slug).toBe("gov23");
		expect(entry.source).toBe(projectDir);

		// `status`, `logs`, and `down` all resolve through this one call, and each
		// then addresses the provider by a key this entry carries.
		const resolved = await resolveDeploymentTarget(projectDir, indexDir);
		expect(resolved.id).toBe(id);
		expect(dockerSlugFor(resolved.entry)).toBe("gov23"); // down
		expect(resolved.entry.appName).toBe("gov23"); // status, logs

		// And `diagnose` names the phase.
		const record = await readLaunchErrorRecord("gov23", recordDir);
		expect(record?.phase).toBe("health");
		expect(record?.disposition).toBe("failed-invocation");

		let json = "";
		const code = await handleDiagnose(
			undefined,
			{ json: true },
			{ out: (t) => (json += t), err: () => undefined },
			recordDir,
		);
		expect(code).toBe(0);
		expect(JSON.parse(json).phase).toBe("health");
	});

	it("tells the user the deployment was recorded", async () => {
		await expect(
			handleUp(projectDir, { docker: true }, deps(() => Promise.reject(launchError("health")))),
		).rejects.toThrow();
		expect(output.join("\n")).toContain("recorded as unhealthy");
	});
});

describe("up, on the other failure phases", () => {
	it("registers a release failure too — its one-shot containers pulled resources up", async () => {
		await expect(
			handleUp(projectDir, { docker: true }, deps(() => Promise.reject(launchError("release")))),
		).rejects.toThrow();
		const entries = Object.values((await index()).deployments);
		expect(entries).toHaveLength(1);
		expect(entries[0]!.status).toBe("unknown");
	});

	it("registers nothing when the launch was refused before a container existed", async () => {
		await expect(
			handleUp(projectDir, { docker: true }, deps(() => Promise.reject(launchError("prereq")))),
		).rejects.toThrow();
		expect(Object.keys((await index()).deployments)).toHaveLength(0);
		// The record still lands — that is what `diagnose` reads for a pre-deploy
		// failure, which has no index entry to look itself up by.
		expect((await readLaunchErrorRecord("gov23", recordDir))?.phase).toBe("prereq");
	});

	it("registers nothing for a --dry-run failure", async () => {
		await expect(
			handleUp(
				projectDir,
				{ docker: true, dryRun: true },
				deps(() => Promise.reject(launchError("health"))),
			),
		).rejects.toThrow();
		expect(Object.keys((await index()).deployments)).toHaveLength(0);
	});
});

describe("up, when the provider refuses an unsupplied required variable (D-52, #242)", () => {
	const refusal = () =>
		new UnsuppliedRequiredEnvError(
			[{ component: "worker", key: "QUEUE_URL", sensitive: false }],
			{ key: "gov23", slug: "gov23", app: "gov23" },
		);

	/** Run `up` against a refusing provider; returns the exit code it asked for. */
	async function refuse(): Promise<number | undefined> {
		const exit = process.exit;
		let exited: number | undefined;
		process.exit = (code?: number) => {
			exited = code;
			throw new Error("exited");
		};
		try {
			await expect(
				handleUp(projectDir, { docker: true }, deps(() => Promise.reject(refusal()))),
			).rejects.toThrow("exited");
		} finally {
			process.exit = exit;
		}
		return exited;
	}

	it("writes a resolve-phase record naming the variable, then prints the same message and exits 1", async () => {
		expect(await refuse()).toBe(1);

		const record = await readLaunchErrorRecord("gov23", recordDir);
		expect(record?.phase).toBe("resolve");
		expect(record?.provider).toBe("docker");
		expect(record?.unsupplied).toEqual([{ component: "worker", variable: "QUEUE_URL" }]);
		expect(record?.message).toContain("Cannot launch: 1 required environment variable had no value.");

		// The message the operator sees is the provider's own, and it follows the
		// capture line rather than being replaced by it.
		const printed = output.join("\n");
		expect(printed).toContain("Cannot launch: 1 required environment variable had no value.");
		expect(printed).toContain("  - worker: QUEUE_URL");
		expect(printed.indexOf("Captured.")).toBeLessThan(printed.indexOf("Cannot launch:"));

		// Nothing was provisioned, so nothing is indexed.
		expect(Object.keys((await index()).deployments)).toHaveLength(0);
	});

	it("supersedes an older, unrelated record, so diagnose reports the refusal as current", async () => {
		await expect(
			withFailureRecord(() => Promise.reject(launchError("health", "web never became healthy")), recordDir),
		).rejects.toThrow();
		expect((await readLaunchErrorRecord("gov23", recordDir))?.phase).toBe("health");

		await refuse();

		const record = await readLaunchErrorRecord("gov23", recordDir);
		expect(record?.phase).toBe("resolve");
		expect(record?.message).not.toContain("web never became healthy");

		let printed = "";
		const code = await handleDiagnose(
			undefined,
			{},
			{ out: (t) => (printed += t), err: (t) => (printed += t) },
			recordDir,
		);
		expect(code).toBe(0);
		expect(printed).toContain("Unsupplied required variables:");
		expect(printed).toContain("worker: QUEUE_URL");
		expect(printed).not.toContain("web never became healthy");
	});
});

describe("up, after an earlier pre-slug failure", () => {
	it("supersedes the source-keyed record too, so a bare diagnose reports nothing", async () => {
		// A failure before a slug exists (`resolve`, `parse`) is keyed by the
		// source hash the provider derives from the string handleUp passes it —
		// which for a directory target is the resolved project dir itself.
		const sourceKey = dockerErrorKey({ source: projectDir });
		const preSlug = new LaunchError(
			buildLaunchErrorContext(
				{
					phase: "parse",
					provider: "docker",
					key: sourceKey,
					message: "Launchfile did not parse",
				},
				IDENTITY,
			),
		);
		await expect(
			handleUp(projectDir, { docker: true }, deps(() => Promise.reject(preSlug))),
		).rejects.toThrow("Launchfile did not parse");
		expect((await readLaunchErrorRecord(undefined, recordDir))?.phase).toBe("parse");

		// A later `up` of the same source succeeds.
		const ok: DockerUpResult = {
			slug: "gov23",
			appName: "gov23",
			sourceType: "local",
		};
		await handleUp(projectDir, { docker: true }, { up: async () => ok, indexDir, recordDir });

		// The pre-slug record and the last.json pointer are both gone: a bare
		// `diagnose` finds nothing instead of presenting the old parse failure.
		expect(await readLaunchErrorRecord(sourceKey, recordDir)).toBeNull();
		let printed = "";
		const code = await handleDiagnose(
			undefined,
			{},
			{ out: (t) => (printed += t), err: (t) => (printed += t) },
			recordDir,
		);
		expect(code).toBe(1);
		expect(printed).toContain("No captured launch failure.");
	});
});

describe("withFailureRecord", () => {
	it("writes the record a LaunchError carries, then re-throws it", async () => {
		const err = launchError("run", "start failed with exit code 1");
		await expect(
			withFailureRecord(() => Promise.reject(err), recordDir),
		).rejects.toBe(err);

		const record = await readLaunchErrorRecord("gov23", recordDir);
		expect(record?.phase).toBe("run");
		expect(record?.message).toBe("start failed with exit code 1");
	});

	it("passes a failure carrying no context through unrecorded", async () => {
		const err = new Error("something else went wrong");
		await expect(
			withFailureRecord(() => Promise.reject(err), recordDir),
		).rejects.toBe(err);
		expect(await readLaunchErrorRecord(undefined, recordDir)).toBeNull();
	});

	it("returns the value on success and writes nothing", async () => {
		await expect(withFailureRecord(async () => "ok", recordDir)).resolves.toBe("ok");
		expect(await readLaunchErrorRecord(undefined, recordDir)).toBeNull();
	});
});

describe("the macOS branch's try-split", () => {
	it("reports a missing provider package as a missing provider package", async () => {
		const exit = process.exit;
		let exited: number | undefined;
		process.exit = (code?: number) => {
			exited = code;
			throw new Error("exited");
		};
		try {
			await expect(
				loadMacosProvider(() =>
					Promise.reject(new Error("Cannot find module '@launchfile/macos-dev'")),
				),
			).rejects.toThrow("exited");
		} finally {
			process.exit = exit;
		}

		expect(exited).toBe(1);
		expect(output.join("\n")).toContain("macOS native provider not available.");
	});

	it("reports a launch failure as itself, not as a missing provider package", async () => {
		const fake = {
			launchUp: () => Promise.reject(launchError("release", "release [web] failed")),
		} as unknown as typeof import("@launchfile/macos-dev");

		await expect(
			handleUp(
				projectDir,
				{ native: true },
				{ importMacos: async () => fake, indexDir, recordDir },
			),
		).rejects.toThrow("release [web] failed");

		const printed = output.join("\n");
		expect(printed).not.toContain("macOS native provider not available.");
		expect(printed).toContain("Captured.");
	});

	it("records a health-gate failure as unhealthy — the processes are left running (#376)", async () => {
		const fake = {
			launchUp: () =>
				Promise.reject(launchError("health", "component(s) web did not become healthy within 60s")),
		} as unknown as typeof import("@launchfile/macos-dev");

		await expect(
			handleUp(
				projectDir,
				{ native: true },
				{ importMacos: async () => fake, indexDir, recordDir },
			),
		).rejects.toThrow("did not become healthy");

		const entries = Object.values((await index()).deployments);
		expect(entries).toHaveLength(1);
		expect(entries[0]!.provider).toBe("macos");
		expect(entries[0]!.status).toBe("unhealthy");
		expect(entries[0]!.source).toBe(projectDir);
		expect(output.join("\n")).toContain("recorded as unhealthy");
	});

	it("records a component exit as unknown — the other processes are left running (#526)", async () => {
		const fake = {
			launchUp: () =>
				Promise.reject(
					launchError("run", "component(s) exited before coming up: web (exit code 1)"),
				),
		} as unknown as typeof import("@launchfile/macos-dev");

		await expect(
			handleUp(
				projectDir,
				{ native: true },
				{ importMacos: async () => fake, indexDir, recordDir },
			),
		).rejects.toThrow("exited before coming up");

		const entries = Object.values((await index()).deployments);
		expect(entries).toHaveLength(1);
		expect(entries[0]!.provider).toBe("macos");
		expect(entries[0]!.status).toBe("unknown");
		expect(output.join("\n")).toContain("recorded as unknown");
	});

	it("records nothing for a failure before any process exists", async () => {
		const fake = {
			launchUp: () => Promise.reject(launchError("release", "release [web] failed")),
		} as unknown as typeof import("@launchfile/macos-dev");

		await expect(
			handleUp(
				projectDir,
				{ native: true },
				{ importMacos: async () => fake, indexDir, recordDir },
			),
		).rejects.toThrow("release [web] failed");

		expect(Object.values((await index()).deployments)).toHaveLength(0);
	});
});

describe("the macOS branch's failure records", () => {
	/** A macos-dev record: keyed by project directory, which is that provider's identity. */
	function macosError(phase: LaunchPhase, message = "it broke"): LaunchError {
		return new LaunchError(
			buildLaunchErrorContext(
				{
					phase,
					provider: "macos-dev",
					key: sourceErrorKey(projectDir),
					app: "gov23",
					message,
				},
				IDENTITY,
			),
		);
	}

	function macosDeps(launchUp: () => Promise<void>) {
		const fake = { launchUp } as unknown as typeof import("@launchfile/macos-dev");
		return { importMacos: async () => fake, indexDir, recordDir };
	}

	it("captures a source-mode prepare failure under the project-directory key", async () => {
		await expect(
			handleUp(
				projectDir,
				{ native: true },
				macosDeps(() => Promise.reject(macosError("prepare", "install failed"))),
			),
		).rejects.toThrow("install failed");

		const record = await readLaunchErrorRecord(sourceErrorKey(projectDir), recordDir);
		expect(record?.provider).toBe("macos-dev");
		expect(record?.phase).toBe("prepare");
		expect(record?.disposition).toBe("failed-invocation");

		// A bare `diagnose` finds it through the pointer, as it does for docker.
		expect((await readLaunchErrorRecord(undefined, recordDir))?.phase).toBe("prepare");
	});

	it("supersedes the record when a later launch of the same directory succeeds", async () => {
		await expect(
			handleUp(
				projectDir,
				{ native: true },
				macosDeps(() => Promise.reject(macosError("run", "start failed"))),
			),
		).rejects.toThrow("start failed");
		expect(await readLaunchErrorRecord(undefined, recordDir)).not.toBeNull();

		await handleUp(projectDir, { native: true }, macosDeps(async () => undefined));

		// Retention (#44 §H): the record described a launch that no longer exists.
		expect(await readLaunchErrorRecord(sourceErrorKey(projectDir), recordDir)).toBeNull();
		expect(await readLaunchErrorRecord(undefined, recordDir)).toBeNull();
	});

	it("prints the provider's own message, then the capture hint, and rethrows what the CLI prints", async () => {
		// The provider throws a prereq failure rather than exiting, so the run
		// crosses `withFailureRecord` and then the CLI's top-level handler, and
		// each adds a line after the provider's own. The sequence is pinned so a
		// change to it fails a test rather than surprising a script.
		const thrown = await handleUp(
			projectDir,
			{ native: true },
			macosDeps(() => {
				console.error("Missing prerequisites:");
				console.error("  - Homebrew is not installed");
				return Promise.reject(
					macosError("prereq", "Missing prerequisites: Homebrew is not installed"),
				);
			}),
		).then(
			() => undefined,
			(e: unknown) => e as Error,
		);

		expect(output).toEqual([
			"Missing prerequisites:",
			"  - Homebrew is not installed",
			"\n  Captured. Run `launchfile diagnose` for the full context.",
		]);
		// cli.ts's `main().catch` prints `\nError: ${err.message}` and exits 1, so
		// this message is the third thing a user sees — the itemized list restated
		// on one line.
		expect(thrown?.message).toBe("Missing prerequisites: Homebrew is not installed");

		const record = await readLaunchErrorRecord(sourceErrorKey(projectDir), recordDir);
		expect(record?.phase).toBe("prereq");
	});

	/**
	 * Stands in for the provider's D-52 refusal class: `up` matches the class the
	 * loaded module exports under this name.
	 */
	class RefusedEnv extends LaunchError {
		readonly expectedRefusal = true as const;
	}

	/** Run `up --native` against a refusing provider; returns the exit code it asked for. */
	async function refuseUnsuppliedEnv(): Promise<number | undefined> {
		const refusal = new RefusedEnv(
			buildLaunchErrorContext(
				{
					phase: "resolve",
					provider: "macos-dev",
					key: sourceErrorKey(projectDir),
					app: "gov23",
					message:
						"Cannot launch: 1 required environment variable had no value.\n  - worker: QUEUE_URL",
					unsupplied: [{ component: "worker", variable: "QUEUE_URL" }],
				},
				IDENTITY,
			),
		);
		const fake = {
			launchUp: () => Promise.reject(refusal),
			UnsuppliedRequiredEnvError: RefusedEnv,
		} as unknown as typeof import("@launchfile/macos-dev");
		const exit = process.exit;
		let exited: number | undefined;
		process.exit = (code?: number) => {
			exited = code;
			throw new Error("exited");
		};
		try {
			await expect(
				handleUp(
					projectDir,
					{ native: true },
					{ importMacos: async () => fake, indexDir, recordDir },
				),
			).rejects.toThrow("exited");
		} finally {
			process.exit = exit;
		}
		return exited;
	}

	it("records an unsupplied required variable, prints the provider's message and exits 1 (D-52)", async () => {
		expect(await refuseUnsuppliedEnv()).toBe(1);

		const record = await readLaunchErrorRecord(sourceErrorKey(projectDir), recordDir);
		expect(record?.phase).toBe("resolve");
		expect(record?.unsupplied).toEqual([{ component: "worker", variable: "QUEUE_URL" }]);
		expect(output).toEqual([
			"\n  Captured. Run `launchfile diagnose` for the full context.",
			"\nCannot launch: 1 required environment variable had no value.\n  - worker: QUEUE_URL",
		]);
		// Nothing was provisioned, so nothing is indexed.
		expect(Object.keys((await index()).deployments)).toHaveLength(0);
	});

	it("replaces an earlier health failure, so diagnose reports the refusal", async () => {
		await expect(
			handleUp(
				projectDir,
				{ native: true },
				macosDeps(() => Promise.reject(macosError("health", "web did not become healthy"))),
			),
		).rejects.toThrow("did not become healthy");

		await refuseUnsuppliedEnv();

		let printed = "";
		const print = (t: string): void => {
			printed += t;
		};
		await handleDiagnose(undefined, {}, { out: print, err: print }, recordDir);
		expect(printed).toContain("worker: QUEUE_URL");
		expect(printed).not.toContain("did not become healthy");
	});

	it("keys two checkouts of one app separately", async () => {
		const other = await mkdtemp(join(tmpdir(), "lf-project-"));
		await writeFile(join(other, "Launchfile"), "name: gov23\n");

		await expect(
			handleUp(
				projectDir,
				{ native: true },
				macosDeps(() => Promise.reject(macosError("run", "first checkout failed"))),
			),
		).rejects.toThrow();

		// The second checkout succeeding must not clear the first's diagnosis.
		await handleUp(other, { native: true }, macosDeps(async () => undefined));

		const kept = await readLaunchErrorRecord(sourceErrorKey(projectDir), recordDir);
		expect(kept?.message).toBe("first checkout failed");
	});
});
