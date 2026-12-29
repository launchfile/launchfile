/**
 * SPEC.md § health: when a block declares both `path` and `command`, `path`
 * takes precedence, and an empty `path` reads as absent. Every macos-dev helper
 * that picks a probe must agree.
 */

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { type NormalizedHealth, readLaunch } from "@launchfile/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { describeHealthCheck, healthCheckNeedsPort, waitForHealthy } from "../health.js";

const BOTH = { path: "/healthz", command: "exit 1" };

/** The check the providers receive for `path: ""` declared beside `command`. */
function emptyPathBeside(command: string): NormalizedHealth {
	const launch = readLaunch(
		`name: app\nruntime: node\nhealth:\n  path: ""\n  command: "${command}"\n`,
	);
	const health = launch.components.default?.health;
	if (!health) throw new Error("the fixture declares a health block");
	return health;
}

describe("healthCheckNeedsPort", () => {
	it("needs a port when path and command are both declared", () => {
		expect(healthCheckNeedsPort(BOTH)).toBe(true);
	});

	it("needs no port when an empty path is declared beside a command", () => {
		expect(healthCheckNeedsPort(emptyPathBeside("true"))).toBe(false);
	});

	it("needs no port for a command-only check", () => {
		expect(healthCheckNeedsPort({ command: "true" })).toBe(false);
	});

	it("needs a port for a path-only check and for no check", () => {
		expect(healthCheckNeedsPort({ path: "/h" })).toBe(true);
		expect(healthCheckNeedsPort({})).toBe(true);
	});
});

describe("describeHealthCheck", () => {
	it("describes the GET probe when path and command are both declared", () => {
		expect(describeHealthCheck(BOTH, 8080)).toBe("GET http://localhost:8080/healthz");
	});

	it("marks the port unallocated for a path+command block with no port", () => {
		expect(describeHealthCheck(BOTH, undefined)).toBe("GET http://localhost:<unallocated>/healthz");
	});

	it("describes the command for an empty path beside a command", () => {
		expect(describeHealthCheck(emptyPathBeside("true"), 8080)).toBe("command `true`");
	});

	it("describes the command for a command-only check", () => {
		expect(describeHealthCheck({ command: "true" }, undefined)).toBe("command `true`");
	});
});

describe("waitForHealthy path precedence", () => {
	let server: Server | undefined;

	async function serve(status: number): Promise<number> {
		server = createServer((req, res) => {
			res.statusCode = req.url === "/healthz" || req.url === "/" ? status : 404;
			res.end();
		});
		await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
		return (server.address() as AddressInfo).port;
	}

	afterEach(async () => {
		vi.restoreAllMocks();
		await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
		server = undefined;
	});

	it("probes the path, not the failing command, when both are declared", async () => {
		vi.spyOn(console, "log").mockImplementation(() => {});
		const port = await serve(200);
		const ok = await waitForHealthy("web", { ...BOTH, interval: "50ms", timeout: "1s" }, port, 1_000);
		expect(ok).toBe(true);
	});

	it("runs the command, not a root probe, for an empty path beside it", async () => {
		vi.spyOn(console, "log").mockImplementation(() => {});
		vi.spyOn(console, "error").mockImplementation(() => {});
		const port = await serve(200);
		const timing = { interval: "50ms", timeout: "1s" };
		expect(await waitForHealthy("web", { ...emptyPathBeside("exit 1"), ...timing }, port, 400)).toBe(false);
		expect(await waitForHealthy("web", { ...emptyPathBeside("true"), ...timing }, port, 1_000)).toBe(true);
	});

	it("fails when the path probe fails even though the command would pass", async () => {
		vi.spyOn(console, "log").mockImplementation(() => {});
		vi.spyOn(console, "error").mockImplementation(() => {});
		const port = await serve(500);
		const ok = await waitForHealthy(
			"web",
			{ path: "/healthz", command: "true", interval: "50ms", timeout: "1s" },
			port,
			400,
		);
		expect(ok).toBe(false);
	});
});
