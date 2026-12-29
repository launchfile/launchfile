import { describe, it, expect } from "vitest";
import { createSocket } from "node:dgram";
import { createServer } from "node:net";
import { allocatePort, allocatePorts } from "../port-allocator.js";

/** Hold a real listener on `port` for the duration of `fn`. */
async function occupying<T>(
	port: number,
	fn: () => Promise<T>,
	address = "127.0.0.1",
): Promise<T> {
	const server = createServer();
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(port, address, resolve);
	});
	try {
		return await fn();
	} finally {
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
}

/** Hold a real UDP socket on a free port and pass that port to `fn`. */
async function occupyingUdp<T>(
	address: string,
	fn: (port: number) => Promise<T>,
): Promise<T> {
	const socket = createSocket("udp4");
	await new Promise<void>((resolve, reject) => {
		socket.once("error", reject);
		socket.bind(0, address, resolve);
	});
	try {
		return await fn(socket.address().port);
	} finally {
		await new Promise<void>((resolve) => socket.close(() => resolve()));
	}
}

/** A port nothing holds: bound once by the OS on the wildcard address, then released. */
async function freePort(): Promise<number> {
	const server = createServer();
	await new Promise<void>((resolve) => server.listen(0, "0.0.0.0", resolve));
	const address = server.address();
	if (address === null || typeof address === "string") throw new Error("no port");
	await new Promise<void>((resolve) => server.close(() => resolve()));
	return address.port;
}

describe("allocatePort", () => {
	it("returns a port in the expected range", async () => {
		const port = await allocatePort("test-app", new Set());
		expect(port).toBeGreaterThanOrEqual(10_000);
		expect(port).toBeLessThan(20_000);
	});

	it("is deterministic for the same key", async () => {
		const port1 = await allocatePort("my-app", new Set());
		const port2 = await allocatePort("my-app", new Set());
		expect(port1).toBe(port2);
	});

	it("avoids ports already in use", async () => {
		const port1 = await allocatePort("collision-test", new Set());
		const port2 = await allocatePort("collision-test", new Set([port1]));
		expect(port2).not.toBe(port1);
	});

	it("produces different ports for different keys", async () => {
		const port1 = await allocatePort("app-a", new Set());
		const port2 = await allocatePort("app-b", new Set());
		// Not guaranteed but overwhelmingly likely for different inputs
		expect(port1).not.toBe(port2);
	});
});

describe("allocatePorts", () => {
	it("allocates ports for all components", async () => {
		const components = {
			backend: { provides: [{ port: 3000 }] },
			frontend: { provides: [{ port: 3001 }] },
		};
		const ports = await allocatePorts(components, "test-app");
		expect(ports.backend).toBeDefined();
		expect(ports.frontend).toBeDefined();
		expect(ports.backend).not.toBe(ports.frontend);
	});

	it("prefers the declared port if free", async () => {
		const components = {
			api: { provides: [{ port: 4567 }] },
		};
		const ports = await allocatePorts(components, "test-app");
		expect(ports.api).toBe(4567);
	});

	it("reuses saved ports when available", async () => {
		const components = {
			api: { provides: [{ port: 3000 }] },
		};
		const saved = { api: 9876 };
		const ports = await allocatePorts(components, "test-app", saved);
		expect(ports.api).toBe(9876);
	});
});

describe("allocatePorts — the exposed endpoint anchors the port (D-27, P-5)", () => {
	it("allocates the first exposed: true entry, not provides[0]", async () => {
		const anchor = await freePort();
		const components = {
			api: {
				provides: [
					{ port: 9000 },
					{ port: anchor, exposed: true },
				],
			},
		};
		const ports = await allocatePorts(components, "anchor-test");
		expect(ports.api).toBe(anchor);
	});

	it("keeps provides[0] when nothing is exposed", async () => {
		const components = {
			worker: { provides: [{ port: 9000 }] },
		};
		const ports = await allocatePorts(components, "anchor-test");
		expect(ports.worker).toBe(9000);
	});

	it("falls through to the deterministic allocator when the anchor port is taken", async () => {
		const components = {
			api: {
				provides: [
					{ port: 9000 },
					{ port: 8080, exposed: true },
				],
			},
		};
		const ports = await occupying(8080, () => allocatePorts(components, "anchor-test"));
		// Not the anchor (taken), and not provides[0] either — the anchor being
		// unavailable does not hand the port back to the internal endpoint.
		expect(ports.api).not.toBe(8080);
		expect(ports.api).not.toBe(9000);
		expect(ports.api).toBeGreaterThanOrEqual(10_000);
		expect(ports.api).toBeLessThan(20_000);
	});
});

describe("allocatePorts — a port is free only on loopback and the wildcard address (#704, P-5)", () => {
	it("skips a declared tcp port held on the wildcard address", async () => {
		const port = await freePort();
		const ports = await occupying(
			port,
			() => allocatePorts({ api: { provides: [{ port, exposed: true }] } }, "wildcard-test"),
			"0.0.0.0",
		);
		expect(ports.api).not.toBe(port);
	});

	it("skips a saved tcp port held on the wildcard address", async () => {
		const port = await freePort();
		const ports = await occupying(
			port,
			() => allocatePorts({ api: { provides: [{ port: 3000 }] } }, "wildcard-test", { api: port }),
			"0.0.0.0",
		);
		expect(ports.api).not.toBe(port);
	});

	it("skips a udp port held on loopback or on the wildcard address", async () => {
		for (const address of ["127.0.0.1", "0.0.0.0"]) {
			await occupyingUdp(address, async (port) => {
				const ports = await allocatePorts(
					{ wg: { provides: [{ port, protocol: "udp", exposed: true }] } },
					"udp-test",
				);
				expect(ports.wg).not.toBe(port);
			});
		}
	});

	it("keeps a tcp port whose number only a udp socket holds", async () => {
		await occupyingUdp("0.0.0.0", async (port) => {
			const ports = await allocatePorts(
				{ api: { provides: [{ port, protocol: "http", exposed: true }] } },
				"udp-test",
			);
			expect(ports.api).toBe(port);
		});
	});

	it("keeps the saved port of a component whose own process is still running", async () => {
		const port = await freePort();
		const ports = await occupying(
			port,
			() =>
				allocatePorts(
					{ api: { provides: [{ port: 3000 }] } },
					"own-port-test",
					{ api: port },
					new Set(["api"]),
				),
			"0.0.0.0",
		);
		expect(ports.api).toBe(port);
	});
});
