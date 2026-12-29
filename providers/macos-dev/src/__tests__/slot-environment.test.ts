/**
 * PROVIDERS.md §10 item 14: `release`, the run slot, `health.command` and
 * `bootstrap` all run with the component's resolved environment.
 *
 * Each command reads its environment with `printenv`, so no `$` appears and
 * the test does not depend on how a provider treats `$` in a command. Shells
 * and processes are real, in a temp project. Only the prerequisite check, the
 * runtime installer and the backing service are replaced.
 */

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../prereqs.js", () => ({
	checkPrereqs: async () => ({ ok: true, missing: [] }),
}));

vi.mock("../runtimes/index.js", () => ({
	getRuntimeInstaller: () => undefined,
}));

vi.mock("../resources/index.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../resources/index.js")>();
	return {
		...actual,
		getProvisioner: (type: string) =>
			type === "postgres"
				? {
						type: "postgres",
						isRunning: async () => true,
						provision: async () => ({
							properties: { url: "from-set-env", host: "localhost", port: 5432 },
							state: { type: "postgres", name: "postgres", port: 5432 },
							warnings: [],
						}),
						destroy: async () => {},
					}
				: undefined,
	};
});

const { launchBootstrap } = await import("../bootstrap.js");
const { launchUp } = await import("../provider.js");

/** The health command writes to an absolute path: this provider runs it with no `cwd`. */
const launchfile = (projectDir: string): string => `
name: slots
runtime: node
provides:
  - port: 39417
    protocol: http
requires:
  - type: postgres
    set_env:
      DB_URL: $url
env:
  DB_URL: { default: from-env }
  DATA_DIR: { default: $storage.data.path }
storage:
  data: { path: /data, persistent: true }
commands:
  release: "{ printenv DB_URL && printenv PORT && printenv DATA_DIR; } > release.out"
  start: "{ printenv DB_URL && printenv PORT && printenv DATA_DIR; } > start.out; exec sleep 60"
  bootstrap: "printenv DB_URL && printenv PORT && printenv DATA_DIR"
health:
  command: "{ printenv DB_URL && printenv PORT && printenv DATA_DIR; } > '${projectDir}/health.out'"
  interval: 100ms
  timeout: 2s
  retries: 3
`;

describe("macos-dev — every command slot gets the component's environment", () => {
	let projectDir: string;

	beforeEach(() => {
		projectDir = mkdtempSync(join(tmpdir(), "lf-macos-slots-"));
		writeFileSync(join(projectDir, "Launchfile"), launchfile(projectDir));
		vi.spyOn(console, "log").mockImplementation(() => {});
		vi.spyOn(console, "error").mockImplementation(() => {});
		vi.spyOn(process.stdout, "write").mockImplementation(() => true);
	});

	afterEach(() => {
		vi.restoreAllMocks();
		const stateFile = join(projectDir, ".launchfile", "state.json");
		if (existsSync(stateFile)) {
			const state = JSON.parse(readFileSync(stateFile, "utf8")) as {
				processes?: Record<string, { pgid: number }>;
			};
			for (const { pgid } of Object.values(state.processes ?? {})) {
				try {
					process.kill(-pgid, "SIGTERM");
				} catch {
					// Already gone.
				}
			}
		}
		rmSync(projectDir, { recursive: true, force: true });
	});

	it("release, start, health.command and bootstrap see set_env (over env), PORT and storage paths", async () => {
		await launchUp({ projectDir, detach: true });

		const state = JSON.parse(
			readFileSync(join(projectDir, ".launchfile", "state.json"), "utf8"),
		) as { ports: Record<string, number> };
		const out = (slot: string): string[] =>
			readFileSync(join(projectDir, `${slot}.out`), "utf8").trim().split("\n");

		const [url, port, dataDir] = out("start");
		expect(url).toBe("from-set-env");
		expect(port).toBe(String(state.ports.default));
		expect(dataDir).toContain(projectDir);

		expect(out("release")).toEqual([url, port, dataDir]);
		expect(out("health")).toEqual([url, port, dataDir]);

		const [bootstrap] = await launchBootstrap({ projectDir });
		expect(bootstrap?.stdout.trim().split("\n")).toEqual([url, port, dataDir]);
	}, 30_000);
});
