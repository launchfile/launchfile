/**
 * PROVIDERS.md §10 item 14 on this provider. The run slot and the health check
 * live on the compose service. `release` runs through `docker compose run` and
 * `bootstrap` through `docker compose exec`, both naming that service, so the
 * service's `environment` is what every slot receives.
 */

import { readLaunch } from "@launchfile/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import { launchToCompose } from "../compose-generator.js";
import { planReleases, runReleases } from "../release.js";

const LAUNCH = readLaunch(`
name: slots
image: acme/slots:1
requires:
  - type: postgres
    set_env:
      DB_URL: $url
env:
  DB_URL: { default: from-env }
commands:
  release: "printenv DB_URL"
  start: "printenv DB_URL"
  bootstrap: "printenv DB_URL"
health:
  command: "printenv DB_URL"
`);

describe("docker — every command slot gets the component's environment", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	const composed = launchToCompose(LAUNCH);
	const serviceName = composed.services.default as string;
	const service = (
		parse(composed.yaml) as {
			services: Record<
				string,
				{ environment: Record<string, string>; command?: unknown; healthcheck?: unknown }
			>;
		}
	).services[serviceName];

	it("puts set_env, over env, on the service that runs start and the health check", () => {
		expect(service?.environment.DB_URL).toMatch(/^postgres/);
		expect(JSON.stringify(service?.command)).toContain("printenv DB_URL");
		expect(JSON.stringify(service?.healthcheck)).toContain("printenv DB_URL");
	});

	it("runs release in that service", async () => {
		vi.spyOn(console, "log").mockImplementation(() => {});
		const calls: string[][] = [];
		const plan = planReleases(LAUNCH, {
			services: composed.services,
			hostPorts: {},
			secrets: {},
		});
		await runReleases(plan, {
			project: "p",
			composeFile: "f.yml",
			exec: async (_cmd, args) => {
				calls.push(args);
				return { exitCode: 0, stdout: "", stderr: "" };
			},
		});
		expect(calls).toHaveLength(1);
		expect(calls[0]).toEqual(expect.arrayContaining(["run", serviceName]));
	});
});
