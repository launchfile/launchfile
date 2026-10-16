import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readLaunch } from "@launchfile/sdk";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { launchToCompose } from "../compose-generator.js";

/**
 * SPEC.md § Command interpretation: a command string is interpreted by a
 * POSIX shell, and a provider never splits it on whitespace. Compose splits a
 * string `command:` into argv itself, so `commands.start` is emitted in list
 * form as `["sh", "-c", <command>]`. The image's ENTRYPOINT is left in place
 * and still receives the start command as its arguments (#781).
 */

const START = `cd /app && printf '%s\\n' "hello world" | grep -c "hello world" > /tmp/out`;

const SOURCE = `
name: probe781
components:
  web:
    image: alpine:3
    commands:
      start: >-
        ${START}
`;

interface ComposeService {
	command?: unknown;
	entrypoint?: unknown;
}

function generatedService(): ComposeService {
	const { yaml } = launchToCompose(readLaunch(SOURCE));
	const doc = parse(yaml) as { services: Record<string, ComposeService> };
	const service = doc.services["probe781-web"];
	if (!service) throw new Error("service probe781-web missing from compose");
	return service;
}

describe("commands.start runs through a shell (#781)", () => {
	it("emits the start command as sh -c with the whole string as one argument", () => {
		expect(generatedService().command).toEqual(["sh", "-c", START]);
	});

	it("leaves the image's entrypoint alone", () => {
		expect(generatedService().entrypoint).toBeUndefined();
	});
});

/** `docker compose config` needs the CLI and compose plugin, not a daemon. */
const HAS_COMPOSE =
	spawnSync("docker", ["compose", "version"], { stdio: "ignore" }).status === 0;

describe("round trip through docker compose config", () => {
	it.skipIf(!HAS_COMPOSE)(
		"keeps &&, a pipe and a quoted argument intact",
		() => {
			const { yaml } = launchToCompose(readLaunch(SOURCE));
			const dir = mkdtempSync(join(tmpdir(), "lf-781-"));
			const file = join(dir, "docker-compose.yml");
			writeFileSync(file, yaml, { mode: 0o600 });

			const run = spawnSync(
				"docker",
				["compose", "-p", "lf781", "-f", file, "config", "--format", "json"],
				{ encoding: "utf8" },
			);
			expect(run.status, run.stderr).toBe(0);

			const config = JSON.parse(run.stdout) as {
				services: Record<string, { command?: string[] }>;
			};
			expect(config.services["probe781-web"]?.command).toEqual([
				"sh",
				"-c",
				START,
			]);
		},
	);
});
