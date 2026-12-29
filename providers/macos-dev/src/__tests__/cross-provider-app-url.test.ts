/**
 * `$app.*` must name the same public port on every provider that runs the same
 * Launchfile (P-5). Both reference providers answer it from the first
 * `exposed: true` endpoint (D-27) — docker in `app-url.ts`, macos-dev through
 * the port it allocates.
 *
 * The second test runs `launchUp` against a temp project, so the resolved
 * `$app.url` is compared with the `PORT` written for the process. Subprocesses
 * and the process manager are mocked; port allocation, env resolution and the
 * file write are real.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { computeAppProperties as dockerAppProperties } from "@launchfile/docker";
import { readLaunch } from "@launchfile/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeAppProperties } from "../env-writer.js";
import { allocatePorts } from "../port-allocator.js";

vi.mock("../prereqs.js", () => ({
	checkPrereqs: async () => ({ ok: true, missing: [] }),
}));

vi.mock("../runtimes/index.js", () => ({
	getRuntimeInstaller: () => undefined,
}));

vi.mock("../shell.js", () => ({
	shell: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
	shellOk: async () => true,
	shellScript: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
}));

vi.mock("../process-manager.js", () => ({
	ProcessManager: class {
		register() {}
		async startAll() {}
		async stopAll() {}
		getRecordedProcesses() {
			return {};
		}
	},
}));

const { launchUp } = await import("../provider.js");

/** A port nothing holds: bound once by the OS on the wildcard address, then released. */
async function freePort(): Promise<number> {
	const server = createServer();
	await new Promise<void>((resolve) => server.listen(0, "0.0.0.0", resolve));
	const address = server.address();
	if (address === null || typeof address === "string") throw new Error("no port");
	await new Promise<void>((resolve) => server.close(() => resolve()));
	return address.port;
}

/** The first entry is internal, the second is the public one. */
const twoEndpoints = (publicPort: number): string => `
version: launch/v1
name: cross-provider-fixture
components:
  web:
    runtime: node
    commands: { start: "node web.js" }
    provides:
      - name: internal
        protocol: http
        port: 39000
      - name: public
        protocol: http
        port: ${publicPort}
        exposed: true
    env:
      PUBLIC_URL: { default: $app.url }
`;

describe("$app.* agrees across providers (P-5, D-27)", () => {
	let projectDir: string;

	beforeEach(() => {
		projectDir = mkdtempSync(join(tmpdir(), "cross-provider-"));
		vi.spyOn(console, "log").mockImplementation(() => {});
		vi.spyOn(process.stdout, "write").mockImplementation(() => true);
	});

	afterEach(() => {
		vi.restoreAllMocks();
		rmSync(projectDir, { recursive: true, force: true });
	});

	it("docker and macos-dev name the same port for the same file", async () => {
		const publicPort = await freePort();
		const launch = readLaunch(twoEndpoints(publicPort));

		// macos-dev: no saved port, so the allocator runs the anchor rule this
		// test exists for. A saved port takes the reuse branch above it, and the
		// comparison would then hold whichever endpoint the anchor picked.
		const ports = await allocatePorts(launch.components, launch.name);
		const macos = computeAppProperties(launch, ports);

		// docker: same file, no host-port map, so its number comes from the
		// declared exposed endpoint rather than from what macos-dev allocated.
		const docker = dockerAppProperties(launch, undefined);

		expect(docker.port).toBe(publicPort);
		expect(macos.port).toBe(publicPort);
		expect(macos.url).toBe(docker.url);
		expect(macos.authority).toBe(docker.authority);
	});

	it("up writes $app.url and PORT as one number", async () => {
		writeFileSync(join(projectDir, "Launchfile"), twoEndpoints(await freePort()));

		await launchUp({ projectDir });

		const written = readFileSync(join(projectDir, ".launchfile", "env", "web.env"), "utf8");
		const port = /^PORT=(\d+)$/m.exec(written)?.[1];
		expect(port).toBeDefined();
		expect(written).toContain(`PUBLIC_URL=http://localhost:${port}\n`);
	});
});
