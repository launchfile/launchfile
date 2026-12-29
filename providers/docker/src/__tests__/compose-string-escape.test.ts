import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readLaunch } from "@launchfile/sdk";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { type ComposeOpts, launchToCompose } from "../compose-generator.js";
import {
	applyHostCapabilityGrants,
	type HostCapabilityGrant,
} from "../host-capabilities.js";

/**
 * Compose fills `$VAR` from the environment of the `docker compose` process in
 * every string of the file, not only in shell slots and `environment:`. The
 * image, build, port, volume and host-grant strings carry each `$` as `$$`, so
 * the declared value reaches Docker (#780).
 */

const SOURCE = `
name: probe780
components:
  web:
    image: "acme/web:$HOSTILE"
    provides:
      - protocol: http
        port: 8080
        bind: "$HOSTILE"
        exposed: true
    storage:
      cache:
        path: "/cache/$HOSTILE"
      library:
        path: "/library/\${HOSTILE}"
        content: operator
    requires:
      - host:
          privileged: true
  built:
    image: "acme/built:$HOSTILE"
    build:
      context: "./ctx-$HOSTILE"
      dockerfile: "Dockerfile.$HOSTILE"
      target: "stage-$HOSTILE"
      args:
        PLAIN: "$HOSTILE"
        BRACED: "\${HOSTILE:-none}"
  remote:
    build:
      context: "https://example.com/repo.git#$HOSTILE"
`;

const GRANT: HostCapabilityGrant = {
	security_opt: ["label=$HOSTILE"],
	sysctls: { "net.core.somaxconn": "$HOSTILE" },
	devices: ["/dev/$HOSTILE:/dev/probe"],
	volumes: ["/srv/$HOSTILE:/granted"],
	tmpfs: ["/tmp/$HOSTILE"],
	user: "$HOSTILE",
	network_mode: "container:$HOSTILE",
};

const OPTS: ComposeOpts = {
	projectDir: "/work/$HOSTILE",
	storagePaths: { library: "/mnt/$HOSTILE" },
	hostCapabilities: () => ({ granted: GRANT }),
};

interface Service {
	image?: string;
	ports?: string[];
	volumes?: string[];
	build?: {
		context: string;
		dockerfile?: string;
		target?: string;
		args?: Record<string, string>;
	};
	[field: string]: unknown;
}

function generate() {
	const result = launchToCompose(readLaunch(SOURCE), OPTS);
	const doc = parse(result.yaml) as { services: Record<string, Service> };
	const service = (name: string): Service => {
		const found = doc.services[`probe780-${name}`];
		if (!found) throw new Error(`service ${name} missing from compose`);
		return found;
	};
	return { result, service };
}

describe("compose strings outside the shell slots carry `$` as `$$` (#780)", () => {
	it("escapes the image, with and without a build", () => {
		const { service } = generate();
		expect(service("web").image).toBe("acme/web:$$HOSTILE");
		expect(service("built").image).toBe("acme/built:$$HOSTILE");
	});

	it("escapes every build string, including the project directory", () => {
		const { service } = generate();
		expect(service("built").build).toEqual({
			context: "/work/$$HOSTILE/ctx-$$HOSTILE",
			dockerfile: "Dockerfile.$$HOSTILE",
			target: "stage-$$HOSTILE",
			args: { PLAIN: "$$HOSTILE", BRACED: "$${HOSTILE:-none}" },
		});
		expect(service("remote").build?.context).toBe(
			"https://example.com/repo.git#$$HOSTILE",
		);
	});

	it("escapes named-volume targets, operator bind mounts and port bindings", () => {
		const { service } = generate();
		expect(service("web").volumes).toEqual([
			"probe780-web-cache:/cache/$$HOSTILE",
			"/mnt/$$HOSTILE:/library/$${HOSTILE}",
			"/srv/$$HOSTILE:/granted",
		]);
		expect(service("web").ports).toEqual(["$$HOSTILE:8080:8080"]);
	});

	it("reports the unescaped host path and image to the caller", () => {
		const { result } = generate();
		expect(result.storageBinds[0]).toMatchObject({
			hostPath: "/mnt/$HOSTILE",
			containerPath: "/library/${HOSTILE}",
		});
		expect(result.images).toContain("acme/web:$HOSTILE");
	});

	it("escapes every string field of a host capability grant", () => {
		const { service } = generate();
		expect(service("web")).toMatchObject({
			security_opt: ["label=$$HOSTILE"],
			sysctls: { "net.core.somaxconn": "$$HOSTILE" },
			devices: ["/dev/$$HOSTILE:/dev/probe"],
			tmpfs: ["/tmp/$$HOSTILE"],
			user: "$$HOSTILE",
			network_mode: "container:$$HOSTILE",
		});
	});

	it("lands a grant on an already generated service without repeating it", () => {
		const { service } = generate();
		const web = service("web");
		const before = structuredClone(web);
		expect(applyHostCapabilityGrants(web, [GRANT])).toEqual([]);
		expect(web).toEqual(before);
	});
});

/** `docker compose config` needs the CLI and compose plugin, not a daemon. */
const HAS_COMPOSE =
	spawnSync("docker", ["compose", "version"], { stdio: "ignore" }).status === 0;

describe("round trip through docker compose config with a hostile host variable", () => {
	it.skipIf(!HAS_COMPOSE)("never substitutes the host value", () => {
		const { result } = generate();
		// Compose rejects a bind address that is not an IP, so the config run
		// drops it.
		const yaml = result.yaml.replace(/\S*HOSTILE:8080:8080/, "8080:8080");
		const dir = mkdtempSync(join(tmpdir(), "lf-780-"));
		const file = join(dir, "docker-compose.yml");
		writeFileSync(file, yaml, { mode: 0o600 });

		const run = spawnSync(
			"docker",
			["compose", "-p", "lf780", "-f", file, "config", "--format", "json"],
			{ encoding: "utf8", env: { ...process.env, HOSTILE: "FROM_HOST" } },
		);

		expect(run.status, run.stderr).toBe(0);
		expect(run.stdout).not.toContain("FROM_HOST");
		expect(run.stdout).toContain("acme/web:$$HOSTILE");
		expect(run.stdout).toContain("/mnt/$$HOSTILE");
		expect(run.stdout).toContain("/srv/$$HOSTILE");
	});
});
