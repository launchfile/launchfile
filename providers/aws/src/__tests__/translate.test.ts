import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readLaunch } from "@launchfile/sdk";
import { describe, expect, it } from "vitest";
import { type PriorStack, readPriorStack } from "../prior-stack.js";
import { SecretRotationError, translate } from "../translate.js";

function tf(yaml: string) {
	return translate(readLaunch(yaml));
}

describe("translate — foundation", () => {
	it("always emits the provider, VPC, subnets, and AMI data source", () => {
		const { hcl } = tf(`
version: launch/v1
name: my-app
runtime: node
commands:
  start: "node server.js"
`);
		expect(hcl).toContain('provider "aws"');
		expect(hcl).toContain('resource "aws_vpc" "main"');
		expect(hcl).toContain('resource "aws_subnet" "public_a"');
		expect(hcl).toContain('resource "aws_subnet" "public_b"');
		expect(hcl).toContain('data "aws_ami" "al2023"');
	});

	it("builds the component on EC2 from the contract (no Dockerfile)", () => {
		const { hcl, conformance } = tf(`
version: launch/v1
name: my-app
runtime: node
commands:
  build: "npm ci && npm run build"
  start: "node server.js"
`);
		expect(hcl).toContain('resource "aws_instance" "my_app_default"');
		expect(hcl).toContain("npm ci && npm run build"); // prepare slot in cloud-init
		expect(hcl).toContain("node server.js"); // run slot
		expect(
			conformance.mapped.some((m) => m.target === "aws_instance (cloud-init)"),
		).toBe(true);
	});

	it("neutralizes interpolation from user commands in cloud-init (correctness + injection)", () => {
		// A shell ${PORT} must survive as literal (valid Terraform), and a crafted
		// ${aws_vpc.main.id} must NOT resolve to a live reference inside user_data.
		const { hcl } = tf(`
version: launch/v1
name: shellapp
runtime: node
commands:
  start: "gunicorn --bind 0.0.0.0:\${PORT} \${aws_vpc.main.id}"
`);
		expect(hcl).toContain("0.0.0.0:$${PORT}");
		expect(hcl).toContain("$${aws_vpc.main.id}");
		// The raw, un-neutralized form must be absent from the user_data heredoc.
		expect(hcl).not.toContain("0.0.0.0:${PORT}");
	});
});

describe("translate — restart → systemd Restart= (P-11, D-52)", () => {
	function unit(restart?: string) {
		const declared = restart === undefined ? "" : `restart: ${restart}\n`;
		return tf(`
version: launch/v1
name: my-app
runtime: node
${declared}commands:
  start: "node server.js"
`);
	}

	it("carries an author-declared restart: always onto the unit", () => {
		expect(unit("always").hcl).toContain("Restart=always");
	});

	it("carries an author-declared restart: on-failure onto the unit", () => {
		const { hcl } = unit("on-failure");
		expect(hcl).toContain("Restart=on-failure");
		expect(hcl).not.toContain("Restart=always");
	});

	it('carries an author-declared restart: "no" onto the unit', () => {
		const { hcl } = unit('"no"');
		expect(hcl).toContain("Restart=no");
		expect(hcl).not.toContain("Restart=always");
	});

	it("falls back to Restart=always when the component declares no restart", () => {
		expect(unit().hcl).toContain("Restart=always");
	});

	it("records the declared restart on the conformance ledger", () => {
		const { conformance } = unit('"no"');
		expect(conformance.mapped).toContainEqual({
			field: "restart",
			target: "systemd Restart=no",
			component: "default",
		});
	});

	it("records no restart mapping when the component declares none", () => {
		const { conformance } = unit();
		expect(conformance.mapped.some((m) => m.field === "restart")).toBe(false);
		expect(conformance.gaps.some((g) => g.field === "restart")).toBe(false);
	});
});

describe("translate — requires → managed services (P-1/P-11)", () => {
	it("maps postgres to aws_db_instance and wires set_env to its connection url", () => {
		const { hcl, conformance } = tf(`
version: launch/v1
name: my-app
runtime: node
requires:
  - type: postgres
    set_env:
      DATABASE_URL: $url
commands:
  start: "node server.js"
`);
		expect(hcl).toContain('resource "aws_db_instance" "my_app_postgres"');
		expect(hcl).toContain('engine = "postgres"');
		expect(hcl).toContain('resource "aws_db_subnet_group" "main"');
		// set_env DATABASE_URL resolves to an interpolated connection string.
		expect(hcl).toMatch(
			/postgres:\/\/launchfile:\$\{random_password\.my_app_postgres_pw\.result\}@\$\{aws_db_instance\.my_app_postgres\.address\}/,
		);
		expect(
			conformance.mapped.some(
				(m) =>
					m.field === "requires:postgres" && m.target === "aws_db_instance",
			),
		).toBe(true);
	});

	it("maps redis to aws_elasticache_cluster", () => {
		const { hcl } = tf(`
version: launch/v1
name: my-app
runtime: node
requires: [redis]
commands:
  start: "node server.js"
`);
		expect(hcl).toContain('resource "aws_elasticache_cluster" "my_app_redis"');
		expect(hcl).toContain('resource "aws_elasticache_subnet_group" "main"');
	});

	it("logs a gap (not a crash) for an unmappable resource type", () => {
		const { conformance } = tf(`
version: launch/v1
name: my-app
runtime: node
requires: [cassandra]
commands:
  start: "node server.js"
`);
		const gap = conformance.gaps.find((g) => g.field === "requires:cassandra");
		expect(gap).toBeDefined();
		expect(gap?.severity).toBe("workaround");
	});
});

describe("translate — provides → ALB", () => {
	it("fronts exposed components with an ALB, target group, and listener", () => {
		const { hcl, conformance } = tf(`
version: launch/v1
name: web
runtime: node
provides:
  - protocol: http
    port: 3000
    exposed: true
commands:
  start: "node server.js"
`);
		expect(hcl).toContain('resource "aws_lb" "main"');
		expect(hcl).toContain('resource "aws_lb_target_group" "web_default"');
		expect(hcl).toContain('resource "aws_lb_listener" "web_default"');
		expect(conformance.mapped.some((m) => m.target === "aws_lb (ALB)")).toBe(
			true,
		);
	});

	it("does not emit an ALB when nothing is exposed", () => {
		const { hcl } = tf(`
version: launch/v1
name: worker
runtime: node
commands:
  start: "node worker.js"
`);
		expect(hcl).not.toContain('resource "aws_lb" "main"');
	});

	it("uses the component health path for the target group check", () => {
		const { hcl } = tf(`
version: launch/v1
name: web
runtime: node
provides:
  - protocol: http
    port: 3000
    exposed: true
health:
  path: /healthz
commands:
  start: "node server.js"
`);
		expect(hcl).toContain('path = "/healthz"');
	});
});

describe("translate — storage → EBS", () => {
	it("creates an EBS volume and attachment per storage path", () => {
		const { hcl, conformance } = tf(`
version: launch/v1
name: app
runtime: node
storage:
  data:
    path: /var/lib/app
commands:
  start: "node server.js"
`);
		expect(hcl).toContain('resource "aws_ebs_volume" "app_default_data"');
		expect(hcl).toContain(
			'resource "aws_volume_attachment" "app_default_data"',
		);
		expect(conformance.mapped.some((m) => m.field === "storage:data")).toBe(
			true,
		);
	});
});

describe("translate — env → SSM (12-Factor III)", () => {
	it("writes env vars to SSM parameters", () => {
		const { hcl } = tf(`
version: launch/v1
name: app
runtime: node
env:
  LOG_LEVEL:
    default: info
commands:
  start: "node server.js"
`);
		expect(hcl).toContain(
			'resource "aws_ssm_parameter" "app_default_LOG_LEVEL"',
		);
		expect(hcl).toContain('value = "info"');
	});

	it("marks generated secrets as SecureString backed by random resources", () => {
		const { hcl } = tf(`
version: launch/v1
name: app
runtime: node
env:
  SESSION_SECRET:
    generator: secret
    sensitive: true
commands:
  start: "node server.js"
`);
		expect(hcl).toContain('type = "SecureString"');
		// D-47: generator: secret → 32 random bytes, hex-encoded (64 chars).
		// random_bytes keeps the value sensitive in state; .hex is the output.
		expect(hcl).toMatch(/resource "random_bytes" "\w+" \{\s*\n\s*length = 32/);
		expect(hcl).toContain(".hex}");
	});
});

describe("translate — unsupplied required env (PROVIDERS.md rule 8, D-52)", () => {
	const required = `
version: launch/v1
name: app
runtime: node
env:
  API_KEY:
    required: true
    sensitive: true
  SITE_URL:
    required: true
  HAS_DEFAULT:
    required: true
    default: fine
  GENERATED:
    required: true
    generator: secret
commands:
  start: "node server.js"
`;

	it("emits no SSM parameter for a required var the file does not supply", () => {
		const { hcl } = tf(required);
		expect(hcl).not.toContain("app_default_API_KEY");
		expect(hcl).not.toContain("app_default_SITE_URL");
	});

	it("never invents a value for it", () => {
		const { hcl } = tf(required);
		expect(hcl).not.toContain("PLACEHOLDER");
		expect(hcl).not.toContain("http://localhost");
	});

	it("reports each one as a gap, blocker when sensitive", () => {
		const { conformance } = tf(required);
		const apiKey = conformance.gaps.find((g) => g.field === "env.API_KEY");
		const siteUrl = conformance.gaps.find((g) => g.field === "env.SITE_URL");
		expect(apiKey?.severity).toBe("blocker");
		expect(siteUrl?.severity).toBe("workaround");
	});

	it("still emits vars the file supplies via default or generator", () => {
		const { hcl, conformance } = tf(required);
		expect(hcl).toContain('resource "aws_ssm_parameter" "app_default_HAS_DEFAULT"');
		expect(hcl).toContain('resource "aws_ssm_parameter" "app_default_GENERATED"');
		expect(
			conformance.gaps.some((g) => g.field.startsWith("env.HAS_DEFAULT")),
		).toBe(false);
		expect(
			conformance.gaps.some((g) => g.field.startsWith("env.GENERATED")),
		).toBe(false);
	});

	it("treats a set_env binding as supplying the value", () => {
		const { hcl, conformance } = tf(`
version: launch/v1
name: app
runtime: node
requires:
  - type: postgres
    set_env:
      DATABASE_URL: $url
env:
  DATABASE_URL:
    required: true
commands:
  start: "node server.js"
`);
		expect(hcl).toContain('resource "aws_ssm_parameter" "app_default_DATABASE_URL"');
		expect(
			conformance.gaps.some((g) => g.field === "env.DATABASE_URL"),
		).toBe(false);
	});

	it("does NOT treat a binding on an unmappable resource as supplying the value", () => {
		// The injection loop skips resources absent from the context, so a binding
		// on a type this probe cannot provision declares the key without yielding it.
		const { hcl, conformance } = tf(`
version: launch/v1
name: app
runtime: node
requires:
  - type: clickhouse
    set_env:
      CH_URL: $url
env:
  CH_URL:
    required: true
    sensitive: true
commands:
  start: "node server.js"
`);
		expect(hcl).not.toContain("CH_URL");
		const gap = conformance.gaps.find((g) => g.field === "env.CH_URL");
		expect(gap?.severity).toBe("blocker");
	});

	it("does NOT treat a supports-only binding as supplying the value", () => {
		// SPEC.md §Supports: set_env injects only when the optional resource is
		// provisioned. This probe never provisions supports, so the var is unsupplied.
		const { hcl, conformance } = tf(`
version: launch/v1
name: app
runtime: node
supports:
  - type: redis
    set_env:
      CACHE_URL: $url
env:
  CACHE_URL:
    required: true
commands:
  start: "node server.js"
`);
		expect(hcl).not.toContain("app_default_CACHE_URL");
		expect(conformance.gaps.some((g) => g.field === "env.CACHE_URL")).toBe(true);
	});

	it("still reports it when the component gaps for an unrelated reason", () => {
		// An image-only component returns before env translation; the operator's
		// environment obligation survives that early return.
		const { conformance } = tf(`
version: launch/v1
name: app
image: nginx:latest
env:
  ADMIN_TOKEN:
    required: true
    sensitive: true
`);
		expect(conformance.gaps.some((g) => g.field === "image")).toBe(true);
		const gap = conformance.gaps.find((g) => g.field === "env.ADMIN_TOKEN");
		expect(gap?.severity).toBe("blocker");
	});

	it("still reports it when the component has no runtime and no start command", () => {
		// The second early return, alongside the image-only one above.
		const { conformance } = tf(`
version: launch/v1
name: app
env:
  ADMIN_TOKEN:
    required: true
    sensitive: true
`);
		expect(conformance.gaps.some((g) => g.field === "runtime")).toBe(true);
		expect(conformance.gaps.some((g) => g.field === "env.ADMIN_TOKEN")).toBe(
			true,
		);
	});

	it("explains in the report why a sensitive var is a blocker", () => {
		const { conformance } = tf(`
version: launch/v1
name: app
runtime: node
env:
  API_KEY:
    required: true
    sensitive: true
commands:
  start: "node server.js"
`);
		const gap = conformance.gaps.find((g) => g.field === "env.API_KEY");
		expect(gap?.reason).toContain("publicly known constant credential");
	});
});

describe("translate — RFC C / D-40 (specialization ignored, not errored)", () => {
	it("records the Dockerfile as ignored and still builds from the contract", () => {
		const { hcl, conformance } = tf(`
version: launch/v1
name: app
runtime: node
build:
  dockerfile: ./Dockerfile
  target: prod
commands:
  start: "node server.js"
`);
		// The Dockerfile is ignored; the EC2 instance is still emitted.
		expect(hcl).toContain('resource "aws_instance" "app_default"');
		expect(
			conformance.ignored.some(
				(i) => i.field === "build.dockerfile/target/args",
			),
		).toBe(true);
		// And it is NOT an error/gap.
		expect(conformance.gaps.some((g) => g.field.startsWith("build"))).toBe(
			false,
		);
	});

	it("gaps a prebuilt image with no portable contract", () => {
		const { conformance } = tf(`
version: launch/v1
name: app
image: nginx:latest
provides:
  - protocol: http
    port: 80
    exposed: true
`);
		expect(conformance.gaps.some((g) => g.field === "image")).toBe(true);
	});
});

describe("translate — multi-component ordering", () => {
	it("maps depends_on to a terraform dependency between instances", () => {
		const { hcl, conformance } = tf(`
version: launch/v1
name: stack
components:
  backend:
    runtime: node
    provides:
      - protocol: http
        port: 3000
    commands:
      start: "node api.js"
  frontend:
    runtime: node
    depends_on:
      - component: backend
        condition: healthy
    provides:
      - protocol: http
        port: 3001
        exposed: true
    commands:
      start: "node web.js"
`);
		expect(hcl).toContain("depends_on = [aws_instance.stack_backend]");
		expect(
			conformance.mapped.some((m) => m.field === "depends_on:backend"),
		).toBe(true);
	});
});

describe("translate — $components named endpoints (D-6)", () => {
	it("resolves <endpoint>.<prop> for every declared endpoint, exposed or not", () => {
		const { hcl } = tf(`
version: launch/v1
name: stack
components:
  backend:
    runtime: node
    provides:
      - name: http
        protocol: http
        port: 3000
        exposed: true
      - name: metrics
        protocol: http
        port: 9090
        exposed: false
    commands:
      start: "node api.js"
  frontend:
    runtime: node
    provides:
      - protocol: http
        port: 3001
        exposed: true
    env:
      METRICS_URL:
        default: $components.backend.metrics.url
      METRICS_PORT:
        default: $components.backend.metrics.port
      TLS_PORT:
        default: $components.backend.https.port
    commands:
      start: "node web.js"
`);
		// The instance binds every port its component declares, so the sibling
		// reaches a named endpoint at the same private IP on its own port. D-27
		// governs the load balancer, not the VPC.
		expect(hcl).toContain(
			'name = "/launchfile/stack/frontend/METRICS_URL"\n  type = "String"\n  value = "http://${aws_instance.stack_backend.private_ip}:9090"',
		);
		expect(hcl).toContain(
			'name = "/launchfile/stack/frontend/METRICS_PORT"\n  type = "String"\n  value = "9090"',
		);
		// An endpoint nobody declared resolves to empty, never to the primary port.
		expect(hcl).toContain(
			'name = "/launchfile/stack/frontend/TLS_PORT"\n  type = "String"\n  value = ""',
		);
	});

	it("keeps the declared listener on a bound endpoint — this provider activates no certificate (D-61 rule 5, D-66 rule 3)", () => {
		const { hcl } = tf(`
version: launch/v1
name: stack
components:
  backend:
    runtime: node
    provides:
      - name: web
        protocol: http
        port: 3000
        exposed: true
        tls: server-cert
    supports:
      - name: server-cert
        type: certificate
        set_env:
          CERT_FILE: $cert_file
    commands:
      start: "node api.js"
  frontend:
    runtime: node
    provides:
      - protocol: http
        port: 3001
        exposed: true
    env:
      WEB_URL:
        default: $components.backend.web.url
      WEB_PROTOCOL:
        default: $components.backend.web.protocol
    commands:
      start: "node web.js"
`);
		// The binding is reported unmapped, never activated, so the effective
		// listener equals the declared one and the named form says so.
		expect(hcl).toContain(
			'name = "/launchfile/stack/frontend/WEB_URL"\n  type = "String"\n  value = "http://${aws_instance.stack_backend.private_ip}:3000"',
		);
		expect(hcl).toContain(
			'name = "/launchfile/stack/frontend/WEB_PROTOCOL"\n  type = "String"\n  value = "http"',
		);
	});
});

describe("host capabilities — grant/refuse (D-44, PROVIDERS.md §11)", () => {
	const mk = (extra: string) =>
		readLaunch(
			`version: launch/v1\nname: dockge\nruntime: node\ncommands:\n  start: node server.js\n${extra}`,
		);
	const gapsOf = (launch: Parameters<typeof translate>[0]) =>
		translate(launch).conformance.gaps.map((g) => `${g.severity}:${g.field}`);

	it("grades a required capability as a blocker", () => {
		expect(gapsOf(mk("requires:\n  - host: { container_runtime: docker }\n"))).toContain(
			"blocker:requires:host.container_runtime",
		);
	});

	it("grades the entry form and the legacy block at the same severity", () => {
		const entry = gapsOf(mk("requires:\n  - host: { container_runtime: docker }\n"));
		const legacy = gapsOf(mk("host:\n  docker: required\n"));
		const sev = (g: string[]) => g.filter((x) => x.startsWith("blocker:")).length;
		expect(sev(entry)).toBe(sev(legacy));
	});

	it("grades an optional capability as nice-to-have, not a blocker", () => {
		const gaps = gapsOf(mk("supports:\n  - host: { container_runtime: any }\n"));
		expect(gaps).toContain("nice-to-have:supports:host.container_runtime");
		expect(gaps.some((g) => g.startsWith("blocker:"))).toBe(false);
	});

	it("does not report a capability as a missing managed-service mapping", () => {
		const gaps = gapsOf(mk("requires:\n  - host: { container_runtime: docker }\n"));
		expect(gaps).not.toContain("workaround:requires:host");
	});

	it("reports the legacy block on an image-only component too", () => {
		// emitComponent used to return at the image-without-runtime branch before
		// any host check, so this reported only workaround:image. Image-only is
		// the shape of the apps that ask for a socket, so the privilege surface
		// was invisible for exactly the motivating cases. Fails on main.
		const launch = readLaunch(
			"version: launch/v1\nname: dockge\nimage: louislam/dockge:1\nhost:\n  docker: required\n",
		);
		expect(gapsOf(launch)).toContain("blocker:host.docker");
	});

	it("grades image-only identically across both spellings", () => {
		const img = (decl: string) =>
			gapsOf(
				readLaunch(
					`version: launch/v1\nname: dockge\nimage: louislam/dockge:1\n${decl}`,
				),
			).filter((g) => g.startsWith("blocker:")).length;
		expect(img("host:\n  docker: required\n")).toBe(
			img("requires:\n  - host: { container_runtime: docker }\n"),
		);
	});

	it("reports the privilege surface even for an image-only component", () => {
		// emitComponent returns early for image-without-runtime, which is exactly
		// the shape of the apps that request a runtime socket (Dockge, Portainer).
		const launch = readLaunch(
			"version: launch/v1\nname: dockge\nimage: louislam/dockge:1\nrequires:\n  - host: { container_runtime: docker }\n",
		);
		expect(gapsOf(launch)).toContain("blocker:requires:host.container_runtime");
	});
});

describe("translate — https-origin (D-60 rule 5)", () => {
	const APP = `
version: launch/v1
name: vaultwarden
image: vaultwarden/server:latest
provides:
  - name: web
    protocol: http
    port: 80
    exposed: true
`;

	it("reports a required entry unmapped, as a blocker", () => {
		const { hcl, conformance } = tf(
			`${APP}requires:\n  - type: https-origin\n    endpoint: web\n`,
		);
		const gap = conformance.gaps.find(
			(g) => g.field === "requires:https-origin",
		);
		expect(gap).toBeDefined();
		expect(gap!.severity).toBe("blocker");
		expect(gap!.reason).toContain("endpoint 'web'");
		// Emitted nothing for it: no managed resource, and no certificate
		// invented to make the declaration look satisfied.
		expect(hcl).not.toContain("aws_acm_certificate");
	});

	it("reports a supports entry unmapped, as nice-to-have", () => {
		const { conformance } = tf(
			`${APP}supports:\n  - type: https-origin\n    endpoint: web\n`,
		);
		const gap = conformance.gaps.find(
			(g) => g.field === "supports:https-origin",
		);
		expect(gap).toBeDefined();
		expect(gap!.severity).toBe("nice-to-have");
	});

	it("does not grade it as a missing managed-service mapping", () => {
		const { conformance } = tf(
			`${APP}requires:\n  - type: https-origin\n    endpoint: web\n`,
		);
		expect(
			conformance.gaps.some((g) =>
				g.reason.includes("no managed AWS service mapping"),
			),
		).toBe(false);
	});
});

describe("translate — certificate binding (D-61 rule 5)", () => {
	const APP = `
version: launch/v1
name: gitea
image: gitea/gitea:latest
provides:
  - name: web
    protocol: http
    port: 3000
    exposed: true
    tls: server-cert
supports:
  - name: server-cert
    type: certificate
    set_env:
      GITEA__server__CERT_FILE: $cert_file
      GITEA__server__KEY_FILE: $key_file
`;

	it("reports the entry unmapped, naming the listener it binds", () => {
		const { hcl, conformance } = tf(APP);
		const gap = conformance.gaps.find(
			(g) => g.field === "supports:certificate",
		);
		expect(gap).toBeDefined();
		expect(gap!.severity).toBe("nice-to-have");
		expect(gap!.reason).toContain("'web'");
		expect(gap!.reason).toContain("'server-cert'");
		// Nothing invented to make the declaration look satisfied, and no ALM
		// certificate conjured: terminating at the ALB is a different
		// arrangement, not this entry (D-61 rule 4).
		expect(hcl).not.toContain("aws_acm_certificate");
	});

	it("does not grade it as a missing managed-service mapping", () => {
		const { conformance } = tf(APP);
		expect(
			conformance.gaps.some(
				(g) =>
					g.field === "supports:certificate" &&
					g.reason.includes("no managed AWS service mapping"),
			),
		).toBe(false);
	});
});

describe("translate — $app.endpoints.<name>.* (D-63 rule 4, #487)", () => {
	const GITEA = `
version: launch/v1
name: gitea
runtime: go
commands:
  start: "gitea web"
provides:
  - name: web
    protocol: http
    port: 3000
    exposed: true
  - name: ssh
    protocol: tcp
    port: 22
    exposed: true
env:
  ROOT_URL:
    default: $app.url
  WEB_URL:
    default: $app.endpoints.web.url
  SSH_DOMAIN:
    default: $app.endpoints.ssh.host
  SSH_PORT:
    default: $app.endpoints.ssh.port
`;

	it("resolves every per-endpoint property to nothing — the primary's included — never a value from the ALB", () => {
		const { hcl } = tf(GITEA);
		for (const key of ["WEB_URL", "SSH_DOMAIN", "SSH_PORT"]) {
			expect(hcl).toMatch(
				new RegExp(`resource "aws_ssm_parameter" "gitea_default_${key}" \\{[^}]*value = ""`),
			);
		}
		expect(hcl).toContain('resource "aws_ssm_parameter" "gitea_default_ROOT_URL"');
		expect(hcl).toContain("${aws_lb.main.dns_name}");
	});

	it("reports each referenced endpoint on the conformance record, once", () => {
		const { conformance } = tf(GITEA);
		const gaps = conformance.gaps.filter((g) => g.field.startsWith("$app.endpoints."));
		expect(gaps.map((g) => g.field)).toEqual(["$app.endpoints.web", "$app.endpoints.ssh"]);
		expect(gaps[1]!.severity).toBe("workaround");
		expect(gaps[1]!.reason).toContain('resolves ""');
		expect(gaps[1]!.component).toBe("default");
	});

	it("stays silent for a file that references no per-endpoint property", () => {
		const { conformance } = tf(GITEA.replace(/\$app\.endpoints\.\w+\.\w+/g, "$app.url"));
		expect(conformance.gaps.some((g) => g.field.startsWith("$app.endpoints."))).toBe(false);
	});
});

// D-49 requires a minted value to survive; Terraform cannot migrate state across
// a resource-type change, so re-minting a pre-D-47 `random_password` secret as
// `random_bytes` would destroy it. Preserve it, or refuse — never rotate silently.
describe("translate — minted secrets survive a provider upgrade (D-49)", () => {
	const appSecret = `
version: launch/v1
name: app
runtime: node
secrets:
  session:
    generator: secret
env:
  SESSION_SECRET:
    default: $secrets.session
commands:
  start: "node server.js"
`;

	const envSecret = `
version: launch/v1
name: app
runtime: node
env:
  SESSION_SECRET:
    generator: secret
    sensitive: true
commands:
  start: "node server.js"
`;

	// Two minted secrets in one stack: re-keying one must leave the other
	// exactly as it was — preserved, or still refused — never re-minted.
	const twoSecrets = `
version: launch/v1
name: app
runtime: node
secrets:
  session:
    generator: secret
  cookie:
    generator: secret
env:
  SESSION_SECRET:
    default: $secrets.session
  COOKIE_SECRET:
    default: $secrets.cookie
commands:
  start: "node server.js"
`;

	function refusalOf(fn: () => unknown): SecretRotationError {
		try {
			fn();
		} catch (err) {
			if (err instanceof SecretRotationError) return err;
			throw err;
		}
		return expect.unreachable("translate must refuse");
	}

	function withPrior(
		yaml: string,
		generators: Record<string, string>,
		source: PriorStack["source"] = {
			kind: "state",
			path: "/stack/terraform.tfstate",
		},
	) {
		return translate(readLaunch(yaml), {
			priorStack: {
				generators: generators as PriorStack["generators"],
				source,
			},
		});
	}

	it("keeps an app-wide secret already minted as random_password", () => {
		const { hcl, preservedSecrets } = withPrior(appSecret, {
			lf_secret_session: "random_password",
		});
		expect(hcl).toContain('resource "random_password" "lf_secret_session"');
		expect(hcl).not.toContain('resource "random_bytes" "lf_secret_session"');
		expect(hcl).toContain(`\${random_password.lf_secret_session.result}`);
		expect(preservedSecrets).toEqual(["random_password.lf_secret_session"]);
	});

	it("emits the preserved resource byte-for-byte as the pre-D-47 block", () => {
		const { hcl } = withPrior(appSecret, {
			lf_secret_session: "random_password",
		});
		expect(hcl).toContain(
			'resource "random_password" "lf_secret_session" {\n  length = 32\n  special = false\n}',
		);
	});

	it("never writes a preserved value as a literal into the HCL", () => {
		// The resource stays and Terraform keeps the value in its own state; the
		// generated .tf is committed to a repo and is not a secret store.
		const { hcl } = withPrior(appSecret, {
			lf_secret_session: "random_password",
		});
		const blockBody = hcl.slice(
			hcl.indexOf('resource "random_password" "lf_secret_session"'),
		);
		expect(blockBody.slice(0, blockBody.indexOf("}"))).not.toMatch(
			/result|value|override/,
		);
	});

	it("keeps a component env secret already minted as random_password", () => {
		const { hcl, preservedSecrets } = withPrior(envSecret, {
			app_default_SESSION_SECRET_gen: "random_password",
		});
		expect(hcl).toContain(
			'resource "random_password" "app_default_SESSION_SECRET_gen"',
		);
		expect(hcl).toContain(".result}");
		expect(preservedSecrets).toEqual([
			"random_password.app_default_SESSION_SECRET_gen",
		]);
	});

	it("records the preserved secret as a gap — it is not the D-47 output", () => {
		const { conformance } = withPrior(appSecret, {
			lf_secret_session: "random_password",
		});
		const gap = conformance.gaps.find((g) => g.field === "secrets.session");
		expect(gap?.severity).toBe("workaround");
		expect(gap?.reason).toContain("D-49");
		expect(gap?.suggestion).toContain(
			"terraform state rm 'random_password.lf_secret_session'",
		);
		expect(gap?.suggestion).not.toContain("main.tf");
	});

	it("tells the operator to --rekey the one address when the record came from main.tf", () => {
		// With no state file, `state rm` clears nothing translate reads.
		// The advice names the file and the flag that skips only this record —
		// never "move main.tf aside", which would erase every other record too.
		const { conformance } = withPrior(
			appSecret,
			{ lf_secret_session: "random_password" },
			{ kind: "hcl", path: "/stack/main.tf" },
		);
		const gap = conformance.gaps.find((g) => g.field === "secrets.session");
		expect(gap?.suggestion).toContain(
			"terraform state rm 'random_password.lf_secret_session'",
		);
		expect(gap?.suggestion).toContain(
			"--rekey 'random_password.lf_secret_session'",
		);
		expect(gap?.suggestion).toContain("/stack/main.tf is the record");
		expect(gap?.suggestion).not.toContain("aside");
	});

	it("maps the secret to the resource it actually emitted", () => {
		const preserved = withPrior(appSecret, {
			lf_secret_session: "random_password",
		});
		expect(
			preserved.conformance.mapped.find((m) => m.field === "secrets.session")
				?.target,
		).toBe("random_password");
		const fresh = translate(readLaunch(appSecret));
		expect(
			fresh.conformance.mapped.find((m) => m.field === "secrets.session")
				?.target,
		).toBe("random_bytes");
	});

	it("mints a new secret under D-47 — the fix is not retroactive to the shape", () => {
		// A stack that exists but has never held this secret.
		const { hcl, preservedSecrets } = withPrior(appSecret, {
			lf_secret_other: "random_password",
		});
		expect(hcl).toMatch(
			/resource "random_bytes" "lf_secret_session" \{\s*\n\s*length = 32/,
		);
		expect(preservedSecrets).toEqual([]);
	});

	it("leaves an already-conforming secret alone", () => {
		const { hcl, preservedSecrets } = withPrior(appSecret, {
			lf_secret_session: "random_bytes",
		});
		expect(hcl).toContain('resource "random_bytes" "lf_secret_session"');
		expect(preservedSecrets).toEqual([]);
	});

	it("refuses when the minted value cannot be preserved, naming the variable", () => {
		const uuidNow = `
version: launch/v1
name: app
runtime: node
secrets:
  session:
    generator: uuid
commands:
  start: "node server.js"
`;
		expect(() =>
			withPrior(uuidNow, { lf_secret_session: "random_password" }),
		).toThrow(SecretRotationError);

		const e = refusalOf(() =>
			withPrior(uuidNow, { lf_secret_session: "random_password" }),
		);
		expect(e.conflicts).toEqual([
			{
				site: { app: "app", variable: "session" },
				name: "lf_secret_session",
				address: "random_password.lf_secret_session",
				had: "random_password",
				wants: "random_uuid",
			},
		]);
		expect(e.message).toContain("Refusing to translate app");
		expect(e.message).toContain("session");
		expect(e.message).toContain(
			"terraform state rm 'random_password.lf_secret_session'",
		);
		expect(e.message).toContain("read from: /stack/terraform.tfstate");
		expect(e.message).not.toContain("main.tf");
		expect(e.message).not.toContain("--rekey");
		expect(e.message).toContain("Nothing was written.");
		expect(e.source).toEqual({
			kind: "state",
			path: "/stack/terraform.tfstate",
		});
	});

	it("names the component when the refusal is a component env var", () => {
		const uuidEnv = `
version: launch/v1
name: app
runtime: node
components:
  web:
    runtime: node
    env:
      NODE_ID:
        generator: uuid
    commands:
      start: "node server.js"
`;
		const e = refusalOf(() =>
			withPrior(uuidEnv, { app_web_NODE_ID_gen: "random_bytes" }),
		);
		expect(e.conflicts.map((c) => c.site)).toEqual([
			{ app: "app", component: "web", variable: "NODE_ID" },
		]);
		expect(e.message).toContain("component web");
		expect(e.message).toContain("NODE_ID");
	});

	it("names every conflicting secret in the one refusal, not only the first", () => {
		// Both were minted as uuids and both now declare generator: secret. A
		// refusal that named only session would leave cookie to be rotated
		// silently once session was dealt with.
		const e = refusalOf(() =>
			withPrior(twoSecrets, {
				lf_secret_session: "random_uuid",
				lf_secret_cookie: "random_uuid",
			}),
		);
		expect(e.conflicts.map((c) => c.address).sort()).toEqual([
			"random_uuid.lf_secret_cookie",
			"random_uuid.lf_secret_session",
		]);
		expect(e.message).toContain("destroy 2 secrets");
		expect(e.message).toContain("variable:  session");
		expect(e.message).toContain("variable:  cookie");
		expect(e.message).toContain(
			"terraform state rm 'random_uuid.lf_secret_session' 'random_uuid.lf_secret_cookie'",
		);
	});

	it("re-keys after `terraform state rm`: the refusal's own steps reach the D-47 output", () => {
		const out = mkdtempSync(join(tmpdir(), "lf-aws-rekey-"));
		const state = (resources: Array<Record<string, string>>) =>
			writeFileSync(
				join(out, "terraform.tfstate"),
				JSON.stringify({ version: 4, serial: 1, lineage: "x", resources }),
			);
		const launch = readLaunch(appSecret);

		// Step 0: the stack minted this secret as a uuid; `generator: secret`
		// would change its type, so translate refuses and writes nothing.
		state([
			{ mode: "managed", type: "random_uuid", name: "lf_secret_session" },
		]);
		writeFileSync(
			join(out, "main.tf"),
			'resource "random_uuid" "lf_secret_session" {\n}\n',
		);
		expect(() =>
			translate(launch, { priorStack: readPriorStack(out) }),
		).toThrow(SecretRotationError);

		// Step 1: the operator removes the resource from state. The old main.tf
		// is still there, and must not make the refusal repeat.
		state([]);
		const { hcl, preservedSecrets } = translate(launch, {
			priorStack: readPriorStack(out),
		});
		expect(hcl).toContain('resource "random_bytes" "lf_secret_session"');
		expect(preservedSecrets).toEqual([]);
	});

	it("re-keys one of two preserved secrets after `terraform state rm` and keeps the other", () => {
		const out = mkdtempSync(join(tmpdir(), "lf-aws-rekey-two-"));
		const state = (resources: Array<Record<string, string>>) =>
			writeFileSync(
				join(out, "terraform.tfstate"),
				JSON.stringify({ version: 4, serial: 1, lineage: "x", resources }),
			);
		const launch = readLaunch(twoSecrets);
		const password = (name: string) => ({
			mode: "managed",
			type: "random_password",
			name,
		});

		state([password("lf_secret_session"), password("lf_secret_cookie")]);
		const kept = translate(launch, { priorStack: readPriorStack(out) });
		expect(kept.preservedSecrets.sort()).toEqual([
			"random_password.lf_secret_cookie",
			"random_password.lf_secret_session",
		]);

		// The operator follows the steps for session only.
		state([password("lf_secret_cookie")]);
		const { hcl, preservedSecrets } = translate(launch, {
			priorStack: readPriorStack(out),
		});
		expect(hcl).toContain('resource "random_bytes" "lf_secret_session"');
		expect(hcl).toContain('resource "random_password" "lf_secret_cookie"');
		expect(preservedSecrets).toEqual(["random_password.lf_secret_cookie"]);
	});

	it("re-keys from main.tf alone: the refusal's own steps reach the D-47 output", () => {
		// No state file — a remote backend, or apply run elsewhere — so
		// the record comes from the main.tf written last time. `state rm` on the
		// remote state changes nothing here; the printed steps must still finish.
		const out = mkdtempSync(join(tmpdir(), "lf-aws-rekey-hcl-"));
		const hcl = join(out, "main.tf");
		writeFileSync(hcl, 'resource "random_uuid" "lf_secret_session" {\n}\n');
		const launch = readLaunch(appSecret);

		const refusal = refusalOf(() =>
			translate(launch, { priorStack: readPriorStack(out) }),
		);
		expect(refusal.source).toEqual({ kind: "hcl", path: hcl });
		expect(refusal.message).toContain(`read from: ${hcl}`);
		expect(refusal.message).toContain(
			"1. terraform state rm 'random_uuid.lf_secret_session'",
		);
		expect(refusal.message).toContain(
			"2. re-run `launchfile-aws translate` with --rekey 'random_uuid.lf_secret_session'",
		);
		expect(refusal.message).toContain(`${hcl} is the record`);
		expect(refusal.message).not.toContain("aside");

		// Step 1 happens against a state file this directory does not hold.
		// Step 2: the operator re-runs with --rekey, as told. main.tf stays.
		const fresh = translate(launch, {
			priorStack: readPriorStack(out, {
				rekey: ["random_uuid.lf_secret_session"],
			}),
		});
		expect(fresh.hcl).toContain('resource "random_bytes" "lf_secret_session"');
		expect(fresh.preservedSecrets).toEqual([]);
	});

	it("re-keys a preserved secret from main.tf alone by the gap's own steps", () => {
		const out = mkdtempSync(join(tmpdir(), "lf-aws-rekey-hcl-"));
		const hcl = join(out, "main.tf");
		writeFileSync(
			hcl,
			'resource "random_password" "lf_secret_session" {\n  length = 32\n  special = false\n}\n',
		);
		const launch = readLaunch(appSecret);

		const kept = translate(launch, { priorStack: readPriorStack(out) });
		expect(kept.preservedSecrets).toEqual([
			"random_password.lf_secret_session",
		]);
		const gap = kept.conformance.gaps.find(
			(g) => g.field === "secrets.session",
		);
		expect(gap?.suggestion).toContain(
			"--rekey 'random_password.lf_secret_session'",
		);

		const fresh = translate(launch, {
			priorStack: readPriorStack(out, {
				rekey: ["random_password.lf_secret_session"],
			}),
		});
		expect(fresh.hcl).toContain('resource "random_bytes" "lf_secret_session"');
		expect(fresh.preservedSecrets).toEqual([]);
	});

	it("re-keys one preserved secret from main.tf and keeps the other preserved", () => {
		// main.tf is the only record of both. The steps for session must not
		// clear cookie's record with it.
		const out = mkdtempSync(join(tmpdir(), "lf-aws-rekey-hcl-two-"));
		const hcl = join(out, "main.tf");
		const passwordBlock = (name: string) =>
			`resource "random_password" "${name}" {\n  length = 32\n  special = false\n}\n`;
		writeFileSync(
			hcl,
			passwordBlock("lf_secret_session") + passwordBlock("lf_secret_cookie"),
		);
		const launch = readLaunch(twoSecrets);

		const kept = translate(launch, { priorStack: readPriorStack(out) });
		expect(kept.preservedSecrets.sort()).toEqual([
			"random_password.lf_secret_cookie",
			"random_password.lf_secret_session",
		]);
		const gap = kept.conformance.gaps.find(
			(g) => g.field === "secrets.session",
		);
		expect(gap?.suggestion).toContain(
			"--rekey 'random_password.lf_secret_session'",
		);
		expect(gap?.suggestion).not.toContain("cookie");

		const next = translate(launch, {
			priorStack: readPriorStack(out, {
				rekey: ["random_password.lf_secret_session"],
			}),
		});
		expect(next.hcl).toContain('resource "random_bytes" "lf_secret_session"');
		expect(next.hcl).toContain('resource "random_password" "lf_secret_cookie"');
		expect(next.preservedSecrets).toEqual(["random_password.lf_secret_cookie"]);
	});

	it("re-keys one of two refused secrets from main.tf and still refuses the other", () => {
		const out = mkdtempSync(join(tmpdir(), "lf-aws-rekey-hcl-two-"));
		const hcl = join(out, "main.tf");
		writeFileSync(
			hcl,
			'resource "random_uuid" "lf_secret_session" {\n}\nresource "random_uuid" "lf_secret_cookie" {\n}\n',
		);
		const launch = readLaunch(twoSecrets);

		const both = refusalOf(() =>
			translate(launch, { priorStack: readPriorStack(out) }),
		);
		expect(both.conflicts.map((c) => c.address).sort()).toEqual([
			"random_uuid.lf_secret_cookie",
			"random_uuid.lf_secret_session",
		]);
		expect(both.message).toContain(
			"--rekey 'random_uuid.lf_secret_session' --rekey 'random_uuid.lf_secret_cookie'",
		);

		// The operator re-keys session only: cookie is still refused, by name.
		const remaining = refusalOf(() =>
			translate(launch, {
				priorStack: readPriorStack(out, {
					rekey: ["random_uuid.lf_secret_session"],
				}),
			}),
		);
		expect(remaining.conflicts.map((c) => c.address)).toEqual([
			"random_uuid.lf_secret_cookie",
		]);

		// Both named, as the first refusal printed them: a fresh D-47 mint.
		const fresh = translate(launch, {
			priorStack: readPriorStack(out, {
				rekey: ["random_uuid.lf_secret_session", "random_uuid.lf_secret_cookie"],
			}),
		});
		expect(fresh.hcl).toContain('resource "random_bytes" "lf_secret_session"');
		expect(fresh.hcl).toContain('resource "random_bytes" "lf_secret_cookie"');
		expect(fresh.preservedSecrets).toEqual([]);
	});

	it("lets a port change type — D-49 exempts an allocation", () => {
		const { hcl } = withPrior(appSecret, {
			lf_secret_session: "random_integer",
		});
		expect(hcl).toContain('resource "random_bytes" "lf_secret_session"');
	});

	it("leaves the RDS master password alone — a resource credential, not D-47 output", () => {
		const withDb = `
version: launch/v1
name: app
runtime: node
requires:
  - type: postgres
env:
  SESSION_SECRET:
    generator: secret
commands:
  start: "node server.js"
`;
		// The RDS password is itself a random_password in the prior stack; it is not
		// a generator: value, so the preserve/refuse rule must not touch it.
		const { hcl, preservedSecrets } = withPrior(withDb, {
			app_postgres_pw: "random_password",
			app_default_SESSION_SECRET_gen: "random_bytes",
		});
		expect(hcl).toContain('resource "random_password" "app_postgres_pw"');
		expect(hcl).toContain("length = 24");
		expect(preservedSecrets).toEqual([]);
	});
});

describe("translate — fields of an untranslated component (PROVIDERS.md §10 rule 8, D-51)", () => {
	const declaredFields = `
commands:
  start: "nginx -g 'daemon off;'"
  build: "make"
  release: "make migrate"
env:
  LOG_LEVEL:
    default: info
health: /healthz
restart: always
storage:
  data:
    path: /var/lib/app
provides:
  - protocol: http
    port: 8080
schedule: "0 * * * *"
`;

	it("records one workaround row per declared field of an image-only component", () => {
		const { conformance } = tf(`
version: launch/v1
name: app
image: nginx:latest
${declaredFields}`);
		expect(conformance.gaps.some((g) => g.field === "image")).toBe(true);
		for (const field of [
			"commands.start",
			"commands.build",
			"commands.release",
			"env",
			"health",
			"restart",
			"storage:data",
			"provides:http:8080",
			"schedule",
		]) {
			const rows = conformance.gaps.filter((g) => g.field === field);
			expect(rows, field).toHaveLength(1);
			expect(rows[0]?.severity, field).toBe("workaround");
			expect(rows[0]?.component, field).toBe("default");
		}
		expect(conformance.mapped).toEqual([]);
	});

	it("records depends_on per component when the dependent is image-only", () => {
		const { conformance } = tf(`
version: launch/v1
name: stack
components:
  db-migrate:
    runtime: node
    commands:
      start: "node migrate.js"
  web:
    image: nginx:latest
    depends_on:
      - db-migrate
`);
		const row = conformance.gaps.find(
			(g) => g.field === "depends_on:db-migrate",
		);
		expect(row?.severity).toBe("workaround");
		expect(row?.component).toBe("web");
	});

	it("records no row for a field the file does not declare", () => {
		const { conformance } = tf(`
version: launch/v1
name: app
image: nginx:latest
`);
		expect(conformance.gaps.map((g) => g.field)).toEqual(["image"]);
	});

	it("records the rows on the no-runtime branch a build.dockerfile component takes", () => {
		const { conformance } = tf(`
version: launch/v1
name: app
build:
  dockerfile: Dockerfile
env:
  LOG_LEVEL:
    default: info
restart: on-failure
schedule: "*/5 * * * *"
`);
		expect(conformance.gaps.some((g) => g.field === "runtime")).toBe(true);
		for (const field of ["env", "restart", "schedule"]) {
			const row = conformance.gaps.find((g) => g.field === field);
			expect(row?.severity, field).toBe("workaround");
		}
		expect(conformance.gaps.some((g) => g.field === "health")).toBe(false);
	});

	it("does not repeat a row already recorded above the early return", () => {
		const { conformance } = tf(`
version: launch/v1
name: app
image: nginx:latest
host:
  docker: required
requires:
  - host:
      privileged: true
env:
  ADMIN_TOKEN:
    required: true
    sensitive: true
`);
		const fields = conformance.gaps.map((g) => g.field);
		expect(fields.filter((f) => f === "host.docker")).toHaveLength(1);
		expect(fields.filter((f) => f === "requires:host.privileged")).toHaveLength(
			1,
		);
		expect(fields.filter((f) => f === "env.ADMIN_TOKEN")).toHaveLength(1);
		expect(fields.filter((f) => f.startsWith("env"))).toEqual([
			"env.ADMIN_TOKEN",
			"env",
		]);
	});

	it("keeps the translated path unchanged: schedule stays nice-to-have there", () => {
		const { conformance } = tf(`
version: launch/v1
name: app
runtime: node
commands:
  start: "node server.js"
schedule: "0 * * * *"
`);
		const rows = conformance.gaps.filter((g) => g.field === "schedule");
		expect(rows).toHaveLength(1);
		expect(rows[0]?.severity).toBe("nice-to-have");
	});
});

describe("translate — health", () => {
	const exposed = (health: string) => `
version: launch/v1
name: my-app
runtime: node
commands:
  start: "node server.js"
provides:
  - protocol: http
    port: 3000
    exposed: true
${health}`;

	it("maps health.path to the ALB health_check", () => {
		const { hcl, conformance } = tf(exposed("health:\n  path: /healthz\n"));
		expect(hcl).toMatch(/health_check[\s\S]*path\s*=\s*"\/healthz"/);
		expect(conformance.mapped.some((m) => m.field === "health")).toBe(true);
		expect(conformance.gaps.some((g) => g.field === "health")).toBe(false);
	});

	it("probes / and records a gap for a start_period-only health block", () => {
		const { hcl, conformance } = tf(exposed("health:\n  start_period: 30s\n"));
		expect(hcl).toMatch(/health_check[\s\S]*path\s*=\s*"\/"/);
		expect(hcl).toContain('matcher = "200-399"');
		expect(conformance.mapped.some((m) => m.field === "health")).toBe(false);
		const gap = conformance.gaps.find((g) => g.field === "health");
		expect(gap?.severity).toBe("workaround");
		expect(gap?.reason).toBe(
			'health declares no path, so the ALB target group probes HTTP "/" (matcher 200-399) instead',
		);
	});

	it("records a gap, not a mapping, for a command-only health block", () => {
		const { hcl, conformance } = tf(
			exposed('health:\n  command: "curl -f localhost:3000/ready"\n'),
		);
		expect(hcl).toContain('resource "aws_lb_target_group"');
		expect(hcl).toMatch(/health_check[\s\S]*path\s*=\s*"\/"/);
		expect(conformance.mapped.some((m) => m.field === "health")).toBe(false);
		const gap = conformance.gaps.find((g) => g.field === "health");
		expect(gap?.reason).toContain("health.command");
		expect(gap?.reason).toContain("/");
	});

	it("keeps the path when both path and command are declared", () => {
		const { hcl, conformance } = tf(
			exposed('health:\n  path: /up\n  command: "true"\n'),
		);
		expect(hcl).toContain('"/up"');
		expect(conformance.mapped.some((m) => m.field === "health")).toBe(true);
		expect(conformance.gaps.some((g) => g.field === "health")).toBe(false);
	});

	it("probes / and records a gap for an empty health.path", () => {
		const { hcl, conformance } = tf(exposed('health:\n  path: ""\n'));
		expect(hcl).toMatch(/health_check[\s\S]*path\s*=\s*"\/"/);
		expect(hcl).not.toMatch(/path\s*=\s*""/);
		expect(conformance.mapped.some((m) => m.field === "health")).toBe(false);
		const gap = conformance.gaps.find((g) => g.field === "health");
		const absent = tf(exposed("health:\n  start_period: 30s\n"));
		const absentGap = absent.conformance.gaps.find((g) => g.field === "health");
		expect(gap?.reason).toContain('"/"');
		expect(gap?.reason).toBe(absentGap?.reason);
	});

	it("treats the empty health shorthand like an empty path", () => {
		const { hcl, conformance } = tf(exposed('health: ""\n'));
		expect(hcl).toMatch(/health_check[\s\S]*path\s*=\s*"\/"/);
		expect(hcl).not.toMatch(/path\s*=\s*""/);
		expect(conformance.mapped.some((m) => m.field === "health")).toBe(false);
		const gap = conformance.gaps.find((g) => g.field === "health");
		expect(gap?.reason).toContain('"/"');
	});

	it("names the / it emits when health.path is empty beside a command", () => {
		const { hcl, conformance } = tf(
			exposed(
				'health:\n  path: ""\n  command: "curl -f localhost:3000/ready"\n',
			),
		);
		expect(hcl).toMatch(/health_check[\s\S]*path\s*=\s*"\/"/);
		expect(hcl).not.toMatch(/path\s*=\s*""/);
		expect(conformance.mapped.some((m) => m.field === "health")).toBe(false);
		const gap = conformance.gaps.find((g) => g.field === "health");
		expect(gap?.reason).toContain("health.command");
		expect(gap?.reason).toContain('"/"');
	});

	it("records a gap for health on a non-exposed worker", () => {
		const { hcl, conformance } = tf(`
version: launch/v1
name: worker
runtime: node
commands:
  start: "node worker.js"
health: /healthz
`);
		expect(hcl).not.toContain('resource "aws_lb_target_group"');
		expect(hcl).not.toContain("/healthz");
		expect(conformance.mapped.some((m) => m.field === "health")).toBe(false);
		const gap = conformance.gaps.find((g) => g.field === "health");
		expect(gap?.severity).toBe("nice-to-have");
		expect(gap?.reason).toBe(
			"default has no ALB target group, so no health check runs for it.",
		);
	});

	it("records one health row for an exposed component that stops before compute", () => {
		const { hcl, conformance } = tf(`
version: launch/v1
name: my-app
image: ghcr.io/example/app:1
provides:
  - protocol: http
    port: 3000
    exposed: true
health: /healthz
`);
		expect(hcl).not.toContain('resource "aws_lb_target_group"');
		expect(conformance.mapped.some((m) => m.field === "health")).toBe(false);
		const rows = conformance.gaps.filter((g) => g.field === "health");
		expect(rows).toHaveLength(1);
		expect(rows[0]?.severity).toBe("workaround");
		expect(rows[0]?.reason).toContain("stops at the `image` gap");
	});
});

describe("translate — command slots and the component environment (PROVIDERS.md §10 item 14)", () => {
	const SLOTS = `
runtime: node
commands:
  build: "npm ci"
  release: "printenv DB_URL"
  start: "printenv DB_URL"
`;

	it("reports release and start as gaps, naming the component, when it resolves a variable", () => {
		const { conformance } = tf(`
version: launch/v1
name: app
${SLOTS}
requires:
  - type: postgres
    set_env:
      DB_URL: $url
env:
  DB_URL: { default: from-env }
`);
		for (const field of ["commands.release", "commands.start"]) {
			const rows = conformance.gaps.filter((g) => g.field === field);
			expect(rows, field).toHaveLength(1);
			expect(rows[0]?.severity, field).toBe("workaround");
			expect(rows[0]?.component, field).toBe("default");
			expect(rows[0]?.reason, field).toContain("without the component's environment");
			expect(conformance.mapped.some((m) => m.field === field), field).toBe(false);
		}
		// The prepare slot is outside the duty.
		expect(conformance.mapped.some((m) => m.field === "commands.build")).toBe(true);
	});

	it("maps release and start when the component resolves no variable", () => {
		const { conformance } = tf(`
version: launch/v1
name: app
${SLOTS}`);
		const mapped = conformance.mapped.map((m) => m.field);
		expect(mapped).toContain("commands.release");
		expect(mapped).toContain("commands.start");
		expect(conformance.gaps.some((g) => g.field.startsWith("commands."))).toBe(false);
	});
});
