import { describe, expect, it, vi } from "vitest";

/** Every argv the provider hands to `shell`, newest last. */
const shellCalls: string[][] = [];

vi.mock("../shell.js", () => ({
	shell: async (cmd: string, args: string[]) => {
		shellCalls.push([cmd, ...args]);
		return {
			exitCode: 0,
			stdout: JSON.stringify({
				State: "running",
				Health: "healthy",
				Name: "proj-api-1",
				Service: "api",
			}),
			stderr: "",
		};
	},
	shellStream: async () => 0,
	shellOk: async () => true,
}));

import { readLaunch } from "@launchfile/sdk";
import { launchToCompose } from "../compose-generator.js";
import {
	HEALTH_TIMEOUT_MS,
	type HealthOutcome,
	healthBudgetMs,
	healthFailureMessage,
	healthPsArgs,
	isContainerHealthy,
	waitForHealth,
} from "../provider.js";

/**
 * `Health: ""` from `docker compose ps` is ambiguous: it means "no check
 * declared" for one service and "check declared, not yet evaluated" for
 * another. `healthchecks` — the generator's record of which services it wrote a
 * `healthcheck:` block for — is what tells the two apart.
 */
describe("isContainerHealthy", () => {
	it("accepts a running container whose service declares no health check", () => {
		expect(
			isContainerHealthy({ State: "running", Health: "", Service: "web" }, { web: false }),
		).toBe(true);
	});

	it("accepts a running container that passes its declared check", () => {
		expect(
			isContainerHealthy({ State: "running", Health: "healthy", Service: "web" }, { web: true }),
		).toBe(true);
	});

	it("rejects a declared check that has not been evaluated yet", () => {
		// The #325 crash-loop window: a restarting container reports running with
		// an empty Health. Treating that as "declares no check" passed the gate.
		expect(
			isContainerHealthy({ State: "running", Health: "", Service: "web" }, { web: true }),
		).toBe(false);
	});

	it("rejects a container that is not running, whatever its health says", () => {
		expect(
			isContainerHealthy({ State: "exited", Health: "", Service: "web" }, { web: false }),
		).toBe(false);
		expect(
			isContainerHealthy({ State: "exited", Health: "healthy", Service: "web" }, { web: true }),
		).toBe(false);
		expect(
			isContainerHealthy({ State: "restarting", Health: "", Service: "web" }, { web: true }),
		).toBe(false);
	});

	it("rejects a running container that is starting or failing its check", () => {
		expect(
			isContainerHealthy({ State: "running", Health: "starting", Service: "web" }, { web: true }),
		).toBe(false);
		expect(
			isContainerHealthy({ State: "running", Health: "unhealthy", Service: "web" }, { web: true }),
		).toBe(false);
	});

	it("keys on the compose service name, not the container name", () => {
		// Pins the keying on both sides: `healthchecks` comes from the generator's
		// service keys, and `Service` is the same string `ps` returns. A rename on
		// either side empties the match and this test fails instead of the gate
		// silently passing.
		expect(
			isContainerHealthy(
				{ State: "running", Health: "", Service: "web", Name: "myapp-web-1" },
				{ web: false },
			),
		).toBe(true);
		expect(
			isContainerHealthy(
				{ State: "running", Health: "", Service: "web", Name: "myapp-web-1" },
				{ "myapp-web-1": false },
			),
		).toBe(false);
	});

	it("rejects a container it cannot match to a generated service", () => {
		// The provider wrote both sides. An unmatched name is a gap to report,
		// never one to absorb into a pass.
		expect(
			isContainerHealthy({ State: "running", Health: "", Service: "stranger" }, { web: false }),
		).toBe(false);
		expect(
			isContainerHealthy({ State: "running", Health: "healthy", Service: "stranger" }, { web: true }),
		).toBe(false);
		expect(isContainerHealthy({ State: "running", Health: "" }, { web: false })).toBe(false);
	});

	it("does not match a service named after an Object.prototype key", () => {
		// `healthchecks` is a lookup of generated service names, not a prototype
		// chain. A container calling itself `toString` matches no generated
		// service, so it is a stranger like any other.
		expect(
			isContainerHealthy({ State: "running", Health: "healthy", Service: "toString" }, { web: true }),
		).toBe(false);
		expect(
			isContainerHealthy({ State: "running", Health: "", Service: "constructor" }, { web: false }),
		).toBe(false);
	});
});

describe("isContainerHealthy for a service that may exit", () => {
	const mayExit = new Set(["job"]);

	it("accepts a service that may exit once it exited 0", () => {
		expect(
			isContainerHealthy(
				{ State: "exited", Health: "", Service: "job", ExitCode: 0 },
				{ job: false },
				mayExit,
			),
		).toBe(true);
	});

	it("rejects a service that may exit when it exited non-zero", () => {
		expect(
			isContainerHealthy(
				{ State: "exited", Health: "", Service: "job", ExitCode: 1 },
				{ job: false },
				mayExit,
			),
		).toBe(false);
	});

	it("rejects an exited row with no exit code", () => {
		expect(
			isContainerHealthy({ State: "exited", Health: "", Service: "job" }, { job: false }, mayExit),
		).toBe(false);
	});

	it("gates a service that may exit like any other while it runs", () => {
		expect(
			isContainerHealthy({ State: "running", Health: "", Service: "job" }, { job: true }, mayExit),
		).toBe(false);
		expect(
			isContainerHealthy(
				{ State: "running", Health: "healthy", Service: "job" },
				{ job: true },
				mayExit,
			),
		).toBe(true);
	});

	it("gates a restarting on-failure service like any other", () => {
		expect(
			isContainerHealthy(
				{ State: "restarting", Health: "", Service: "job", ExitCode: 1 },
				{ job: false },
				mayExit,
			),
		).toBe(false);
	});

	it("rejects an exited service outside mayExit even at exit 0", () => {
		// Under `always` or `unless-stopped` Docker restarts it, so it is not done.
		expect(
			isContainerHealthy(
				{ State: "exited", Health: "", Service: "web", ExitCode: 0 },
				{ web: false, job: false },
				mayExit,
			),
		).toBe(false);
	});
});

describe("healthPsArgs", () => {
	it("scopes the poll to the generated services", () => {
		expect(healthPsArgs("proj", "/tmp/compose.yaml", { web: true, db: false })).toEqual([
			"compose", "-p", "proj", "-f", "/tmp/compose.yaml", "ps", "--all", "--format", "json", "web", "db",
		]);
	});

	it("leaves behind the orphan a rename strands", () => {
		// `up -d` runs without `--remove-orphans`, so the container of a service
		// renamed `web` -> `api` keeps running and an unscoped `ps` still reports
		// `Service: "web"`. Unmatched rows fail closed, so an unscoped poll would
		// spend the whole budget and then name a component the app no longer has.
		const args = healthPsArgs("proj", "/tmp/compose.yaml", { api: true });

		expect(args).toContain("api");
		expect(args).not.toContain("web");
	});

	it("names the services after the format flag, where docker takes them", () => {
		const args = healthPsArgs("proj", "/tmp/compose.yaml", { web: true });

		expect(args.slice(-3)).toEqual(["--format", "json", "web"]);
	});

	it("keeps exited containers in the poll", () => {
		// A one-shot job that finished before the first poll is only visible
		// with --all; without it the gate sees no container at all.
		expect(healthPsArgs("proj", "/tmp/compose.yaml", { job: false })).toContain("--all");
	});

	it("polls bare when the generator emitted no services", () => {
		// Nothing was generated, so there is nothing the gate can accept: every
		// row the bare poll returns fails closed anyway.
		expect(healthPsArgs("proj", "/tmp/compose.yaml", {})).toEqual([
			"compose", "-p", "proj", "-f", "/tmp/compose.yaml", "ps", "--all", "--format", "json",
		]);
	});
});

/** `docker compose ps --format json` output for the given rows. */
function psLines(...rows: Record<string, string | number>[]): string {
	return rows.map((r) => JSON.stringify(r)).join("\n");
}

describe("waitForHealth", () => {
	const fast = { maxWaitMs: 30, pollIntervalMs: 1 };
	/** The gate passed under `fast`. */
	const passed: HealthOutcome = { ok: true, stuck: [], longestBudgetMs: 30 };
	/** The gate failed under `fast`, with these services stuck at the 30ms floor. */
	const stuckAt30 = (...services: string[]): HealthOutcome => ({
		ok: false,
		stuck: services.map((service) => ({ service, budgetMs: 30 })),
		longestBudgetMs: 30,
	});

	it("fails a healthchecked service stuck at running with an empty Health", async () => {
		const outcome = await waitForHealth("proj", "/tmp/compose.yaml", { web: true }, {
			...fast,
			ps: async () => ({
				exitCode: 0,
				stdout: psLines({ State: "running", Health: "", Service: "web", Name: "proj-web-1" }),
			}),
		});

		expect(outcome).toEqual(stuckAt30("web"));
	});

	it("passes a healthchecked service once its check reports healthy", async () => {
		const outcome = await waitForHealth("proj", "/tmp/compose.yaml", { web: true }, {
			...fast,
			ps: async () => ({
				exitCode: 0,
				stdout: psLines({ State: "running", Health: "healthy", Service: "web" }),
			}),
		});

		expect(outcome).toEqual(passed);
	});

	it("passes a running service that declares no check", async () => {
		const outcome = await waitForHealth("proj", "/tmp/compose.yaml", { web: false }, {
			...fast,
			ps: async () => ({
				exitCode: 0,
				stdout: psLines({ State: "running", Health: "", Service: "web" }),
			}),
		});

		expect(outcome).toEqual(passed);
	});

	it("names only the stuck service when a sibling is already healthy", async () => {
		const outcome = await waitForHealth("proj", "/tmp/compose.yaml", { web: true, db: true }, {
			...fast,
			ps: async () => ({
				exitCode: 0,
				stdout: psLines(
					{ State: "running", Health: "healthy", Service: "db" },
					{ State: "running", Health: "", Service: "web" },
				),
			}),
		});

		expect(outcome).toEqual(stuckAt30("web"));
	});

	it("reports nothing running when no container ever appears", async () => {
		const outcome = await waitForHealth("proj", "/tmp/compose.yaml", { web: true }, {
			...fast,
			ps: async () => ({ exitCode: 0, stdout: "" }),
		});

		expect(outcome).toEqual({ ok: false, stuck: [], longestBudgetMs: 30 });
	});

	it("passes a job in mayExit that exited 0", async () => {
		const outcome = await waitForHealth("proj", "/tmp/compose.yaml", { job: false }, {
			...fast,
			mayExit: ["job"],
			ps: async () => ({
				exitCode: 0,
				stdout: psLines({ State: "exited", Health: "", Service: "job", ExitCode: 0 }),
			}),
		});

		expect(outcome).toEqual(passed);
	});

	it("fails and names a job in mayExit that exited non-zero", async () => {
		const outcome = await waitForHealth("proj", "/tmp/compose.yaml", { job: false }, {
			...fast,
			mayExit: ["job"],
			ps: async () => ({
				exitCode: 0,
				stdout: psLines({ State: "exited", Health: "", Service: "job", ExitCode: 3 }),
			}),
		});

		expect(outcome).toEqual(stuckAt30("job"));
	});

	it("still gates a long-running service on its own state beside a finished job", async () => {
		const rows = (dbHealth: string) => ({
			exitCode: 0,
			stdout: psLines(
				{ State: "exited", Health: "", Service: "job", ExitCode: 0 },
				{ State: "running", Health: dbHealth, Service: "db" },
			),
		});

		const stuck = await waitForHealth("proj", "/tmp/compose.yaml", { job: false, db: true }, {
			...fast,
			mayExit: ["job"],
			ps: async () => rows("starting"),
		});
		expect(stuck).toEqual(stuckAt30("db"));

		const outcome = await waitForHealth("proj", "/tmp/compose.yaml", { job: false, db: true }, {
			...fast,
			mayExit: ["job"],
			ps: async () => rows("healthy"),
		});
		expect(outcome).toEqual(passed);
	});

	it("fails a job that exited 0 when it is not in mayExit", async () => {
		const outcome = await waitForHealth("proj", "/tmp/compose.yaml", { web: false }, {
			...fast,
			ps: async () => ({
				exitCode: 0,
				stdout: psLines({ State: "exited", Health: "", Service: "web", ExitCode: 0 }),
			}),
		});

		expect(outcome).toEqual(stuckAt30("web"));
	});

	describe("an on-failure job beside a long-running service", () => {
		const compose = launchToCompose(
			readLaunch(`
name: stack
components:
  web:
    image: alpine:3
  seed:
    image: alpine:3
    restart: on-failure
    commands:
      start: "sh -c 'echo seed-ran'"
`),
		);
		const gate = (seed: Record<string, string | number>) =>
			waitForHealth("proj", "/tmp/compose.yaml", compose.healthchecks, {
				...fast,
				mayExit: compose.mayExit,
				ps: async () => ({
					exitCode: 0,
					stdout: psLines({ State: "running", Health: "", Service: "stack-web" }, seed),
				}),
			});

		it("passes once the job exited 0", async () => {
			expect(await gate({ State: "exited", Health: "", Service: "stack-seed", ExitCode: 0 })).toEqual(passed);
		});

		it("keeps gating and names the job while it exits non-zero", async () => {
			expect(await gate({ State: "exited", Health: "", Service: "stack-seed", ExitCode: 1 })).toEqual(stuckAt30("stack-seed"));
			expect(
				await gate({ State: "restarting", Health: "", Service: "stack-seed", ExitCode: 1 }),
			).toEqual(stuckAt30("stack-seed"));
		});
	});

	it("polls the generated services when no ps is injected", async () => {
		shellCalls.length = 0;

		const outcome = await waitForHealth("proj", "/tmp/compose.yaml", { api: true }, fast);

		expect(outcome).toEqual(passed);
		expect(shellCalls).toHaveLength(1);
		expect(shellCalls[0]).toEqual([
			"docker", "compose", "-p", "proj", "-f", "/tmp/compose.yaml", "ps", "--all", "--format", "json", "api",
		]);
	});

	it("keeps polling while ps itself fails", async () => {
		let calls = 0;
		const outcome = await waitForHealth("proj", "/tmp/compose.yaml", { web: true }, {
			...fast,
			ps: async () => {
				calls += 1;
				return calls === 1
					? { exitCode: 1, stdout: "" }
					: {
							exitCode: 0,
							stdout: psLines({ State: "running", Health: "healthy", Service: "web" }),
						};
			},
		});

		expect(outcome).toEqual(passed);
		expect(calls).toBeGreaterThan(1);
	});
});

describe("healthFailureMessage", () => {
	it("names the service that never became healthy and the budget it got", () => {
		expect(
			healthFailureMessage({
				ok: false,
				stuck: [{ service: "web", budgetMs: 120_000 }],
				longestBudgetMs: 120_000,
			}),
		).toBe("component(s) did not become healthy: web within 120s");
	});

	it("names every stuck service with its own budget", () => {
		// The common case: most of the project is up and one service is wedged.
		// Saying "no component became healthy" here would be false, and once a
		// file declares health durations the budgets differ per service.
		expect(
			healthFailureMessage({
				ok: false,
				stuck: [
					{ service: "api", budgetMs: 135_000 },
					{ service: "worker", budgetMs: 750_000 },
				],
				longestBudgetMs: 750_000,
			}),
		).toBe("component(s) did not become healthy: api within 135s, worker within 750s");
	});

	it("says nothing was running when no container ever reported", () => {
		expect(healthFailureMessage({ ok: false, stuck: [], longestBudgetMs: 120_000 })).toBe(
			"no container was running after 120s",
		);
	});
});

/**
 * The budget each service gets: max(floor, start_period + retries × (interval
 * + timeout)) from the healthcheck the generator emitted — defaults applied —
 * never from the raw `health:` block (#574).
 */
describe("healthBudgetMs", () => {
	const component = (health: string) =>
		launchToCompose(
			readLaunch(`
name: app
components:
  web:
    image: alpine:3
    provides:
      - protocol: http
        port: 8000
    health:
${health}
`),
		);

	it("gives a posthog-shaped check start_period + retries × (interval + timeout)", () => {
		const compose = component(`      path: /_health
      start_period: 300s
      interval: 10s
      timeout: 5s
      retries: 30`);

		expect(compose.healthWindows["app-web"]).toEqual({
			startPeriodMs: 300_000,
			intervalMs: 10_000,
			timeoutMs: 5_000,
			retries: 30,
		});
		expect(healthBudgetMs(compose.healthWindows["app-web"])).toBe(750_000);
	});

	it("gives a default HTTP check 135s from the emitted defaults", () => {
		// translateHealth fills in 60s start_period, 10s interval, 5s timeout,
		// 5 retries: 60 + 5 × 15 = 135s, above the floor.
		const compose = component("      path: /");

		expect(healthBudgetMs(compose.healthWindows["app-web"])).toBe(135_000);
	});

	it("gives a default command check the 120s floor", () => {
		// 30s start_period + 3 × (10s + 5s) = 75s is under the floor.
		const compose = component("      command: test -f /ready");

		expect(healthBudgetMs(compose.healthWindows["app-web"])).toBe(HEALTH_TIMEOUT_MS);
	});

	it("gives a service with no check the floor", () => {
		expect(healthBudgetMs(undefined)).toBe(HEALTH_TIMEOUT_MS);
		expect(healthBudgetMs(undefined, 30)).toBe(30);
	});

	it("never goes below the floor", () => {
		expect(
			healthBudgetMs({ startPeriodMs: 0, intervalMs: 1_000, timeoutMs: 1_000, retries: 1 }),
		).toBe(HEALTH_TIMEOUT_MS);
	});
});

/**
 * Deadlines are read against an injected clock that each `ps` poll advances,
 * so a 750s window is walked in milliseconds of real time.
 */
describe("waitForHealth per-service budgets", () => {
	const stack = launchToCompose(
		readLaunch(`
name: stack
components:
  web:
    image: alpine:3
    provides:
      - protocol: http
        port: 80
    health:
      path: /
  slow:
    image: alpine:3
    provides:
      - protocol: http
        port: 8000
    health:
      path: /_health
      start_period: 300s
      interval: 10s
      timeout: 5s
      retries: 30
`),
	);

	/** A clock that moves `stepMs` on every poll, with the ps rows for that moment. */
	function clockedPs(stepMs: number, rows: (t: number) => Record<string, string | number>[]) {
		let t = 0;
		return {
			now: () => t,
			ps: async () => {
				const out = { exitCode: 0, stdout: psLines(...rows(t)) };
				t += stepMs;
				return out;
			},
			elapsed: () => t,
		};
	}

	it("keeps waiting for a posthog-shaped service past 120s and passes when it turns healthy", async () => {
		const clock = clockedPs(10_000, (t) => [
			{ State: "running", Health: t < 400_000 ? "starting" : "healthy", Service: "stack-slow" },
		]);

		const outcome = await waitForHealth(
			"proj",
			"/tmp/compose.yaml",
			{ "stack-slow": true },
			{ pollIntervalMs: 1, healthWindows: stack.healthWindows, now: clock.now, ps: clock.ps },
		);

		expect(outcome).toEqual({ ok: true, stuck: [], longestBudgetMs: 750_000 });
		expect(clock.elapsed()).toBeGreaterThan(HEALTH_TIMEOUT_MS);
	});

	it("fails a posthog-shaped service only at its own 750s budget, and names it", async () => {
		const clock = clockedPs(10_000, () => [
			{ State: "running", Health: "starting", Service: "stack-slow" },
		]);

		const outcome = await waitForHealth(
			"proj",
			"/tmp/compose.yaml",
			{ "stack-slow": true },
			{ pollIntervalMs: 1, healthWindows: stack.healthWindows, now: clock.now, ps: clock.ps },
		);

		expect(outcome).toEqual({
			ok: false,
			stuck: [{ service: "stack-slow", budgetMs: 750_000 }],
			longestBudgetMs: 750_000,
		});
		expect(clock.elapsed()).toBeGreaterThanOrEqual(750_000);
		expect(healthFailureMessage(outcome)).toBe(
			"component(s) did not become healthy: stack-slow within 750s",
		);
	});

	it("fails the fast service on its own deadline instead of waiting out the slow one", async () => {
		const clock = clockedPs(5_000, () => [
			{ State: "running", Health: "starting", Service: "stack-web" },
			{ State: "running", Health: "starting", Service: "stack-slow" },
		]);

		const outcome = await waitForHealth(
			"proj",
			"/tmp/compose.yaml",
			stack.healthchecks,
			{ pollIntervalMs: 1, healthWindows: stack.healthWindows, now: clock.now, ps: clock.ps },
		);

		// web's default HTTP check gets 135s; the gate fails there, not at 750s.
		expect(outcome).toEqual({
			ok: false,
			stuck: [{ service: "stack-web", budgetMs: 135_000 }],
			longestBudgetMs: 750_000,
		});
		expect(clock.elapsed()).toBeLessThan(200_000);
		expect(healthFailureMessage(outcome)).toBe(
			"component(s) did not become healthy: stack-web within 135s",
		);
	});

	it("lets the fast service pass and still gives the slow one its full window", async () => {
		const clock = clockedPs(10_000, (t) => [
			{ State: "running", Health: t < 50_000 ? "starting" : "healthy", Service: "stack-web" },
			{ State: "running", Health: t < 600_000 ? "starting" : "healthy", Service: "stack-slow" },
		]);

		const outcome = await waitForHealth(
			"proj",
			"/tmp/compose.yaml",
			stack.healthchecks,
			{ pollIntervalMs: 1, healthWindows: stack.healthWindows, now: clock.now, ps: clock.ps },
		);

		expect(outcome).toEqual({ ok: true, stuck: [], longestBudgetMs: 750_000 });
		expect(clock.elapsed()).toBeGreaterThanOrEqual(600_000);
	});

	it("names both services with their own budgets when neither ever comes up", async () => {
		const clock = clockedPs(10_000, () => [
			{ State: "running", Health: "starting", Service: "stack-web" },
			{ State: "running", Health: "starting", Service: "stack-slow" },
		]);
		// web is already stuck at 135s. Hold the gate open to show the message
		// that names every budget when the whole stack is late: give web the
		// slow service's window too.
		const slowWindow = stack.healthWindows["stack-slow"];
		if (!slowWindow) throw new Error("stack-slow lost its healthcheck");
		const windows = { ...stack.healthWindows, "stack-web": slowWindow };

		const outcome = await waitForHealth(
			"proj",
			"/tmp/compose.yaml",
			stack.healthchecks,
			{ pollIntervalMs: 1, healthWindows: windows, now: clock.now, ps: clock.ps },
		);

		expect(outcome.ok).toBe(false);
		expect(healthFailureMessage(outcome)).toBe(
			"component(s) did not become healthy: stack-web within 750s, stack-slow within 750s",
		);
	});

	it("waits for a container to appear for as long as the longest budget", async () => {
		const clock = clockedPs(10_000, () => []);

		const outcome = await waitForHealth(
			"proj",
			"/tmp/compose.yaml",
			stack.healthchecks,
			{ pollIntervalMs: 1, healthWindows: stack.healthWindows, now: clock.now, ps: clock.ps },
		);

		expect(outcome).toEqual({ ok: false, stuck: [], longestBudgetMs: 750_000 });
		expect(clock.elapsed()).toBeGreaterThanOrEqual(750_000);
		expect(healthFailureMessage(outcome)).toBe("no container was running after 750s");
	});

	it("gives a service with no window the floor, and maxWaitMs moves the floor", async () => {
		const clock = clockedPs(1_000, () => [
			{ State: "running", Health: "", Service: "stack-web" },
		]);

		const outcome = await waitForHealth(
			"proj",
			"/tmp/compose.yaml",
			{ "stack-web": true },
			{ pollIntervalMs: 1, maxWaitMs: 5_000, now: clock.now, ps: clock.ps },
		);

		expect(outcome).toEqual({
			ok: false,
			stuck: [{ service: "stack-web", budgetMs: 5_000 }],
			longestBudgetMs: 5_000,
		});
	});
});
