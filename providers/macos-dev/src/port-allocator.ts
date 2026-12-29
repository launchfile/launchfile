/**
 * Deterministic port allocation for Launchfile apps.
 *
 * Ports are derived from a hash of the app name so they're stable across runs
 * and machines. If a port is in use, we scan upward for the next free one.
 */

import { createSocket } from "node:dgram";
import { createServer } from "node:net";

/** Base range for allocated ports */
const PORT_RANGE_START = 10_000;
const PORT_RANGE_SIZE = 10_000;

/** Simple string hash → number in a range */
function hashToRange(input: string, rangeSize: number): number {
	let hash = 0;
	for (let i = 0; i < input.length; i++) {
		hash = (hash * 31 + input.charCodeAt(i)) | 0;
	}
	return Math.abs(hash) % rangeSize;
}

/**
 * The wire protocol a host port is claimed on. Application protocols (http,
 * https, ws, grpc) all ride TCP; only `udp` occupies the UDP side.
 */
type WireProtocol = "tcp" | "udp";

function wireProtocol(protocol?: string): WireProtocol {
	return protocol === "udp" ? "udp" : "tcp";
}

/**
 * macOS lets a socket bind 127.0.0.1 while another process holds the same port
 * on the wildcard address, and the reverse. A port counts as free only when
 * both addresses accept a bind, the same test the docker provider's
 * port-allocator.ts applies (P-5).
 */
const PROBE_ADDRESSES = ["127.0.0.1", "0.0.0.0"] as const;

function canBind(port: number, proto: WireProtocol, address: string): Promise<boolean> {
	if (proto === "udp") {
		return new Promise((resolve) => {
			const socket = createSocket("udp4");
			socket.once("error", () => resolve(false));
			socket.bind(port, address, () => {
				socket.close(() => resolve(true));
			});
		});
	}
	return new Promise((resolve) => {
		const server = createServer();
		server.once("error", () => resolve(false));
		server.once("listening", () => {
			server.close(() => resolve(true));
		});
		server.listen(port, address);
	});
}

async function isPortFree(port: number, proto: WireProtocol): Promise<boolean> {
	for (const address of PROBE_ADDRESSES) {
		if (!(await canBind(port, proto, address))) return false;
	}
	return true;
}

/**
 * Allocate a port for a given key (e.g., "myapp" or "myapp:backend").
 * Uses deterministic hashing for stability, with fallback scan. `protocol` is
 * the `provides` entry's protocol; it selects a TCP or a UDP probe.
 */
export async function allocatePort(
	key: string,
	existingPorts: Set<number>,
	protocol?: string,
): Promise<number> {
	const proto = wireProtocol(protocol);
	const preferred = PORT_RANGE_START + hashToRange(key, PORT_RANGE_SIZE);

	// Try the preferred port first
	if (!existingPorts.has(preferred) && (await isPortFree(preferred, proto))) {
		return preferred;
	}

	// Scan upward for the next free port
	for (let offset = 1; offset < PORT_RANGE_SIZE; offset++) {
		const candidate = PORT_RANGE_START + ((preferred - PORT_RANGE_START + offset) % PORT_RANGE_SIZE);
		if (!existingPorts.has(candidate) && (await isPortFree(candidate, proto))) {
			return candidate;
		}
	}

	throw new Error(`No free port found in range ${PORT_RANGE_START}–${PORT_RANGE_START + PORT_RANGE_SIZE}`);
}

/**
 * Allocate ports for all components in a launch config.
 * Returns a map of component name → port.
 *
 * `running` names the components whose recorded process is still alive. Such a
 * component holds its own saved port, so the port is kept without a probe:
 * probing would read the deployment's own listener as a collision and start a
 * second copy of the app on another port.
 */
export async function allocatePorts(
	components: Record<
		string,
		{ provides?: Array<{ port: number; exposed?: boolean; protocol?: string }> }
	>,
	appName: string,
	savedPorts?: Record<string, number>,
	running?: ReadonlySet<string>,
): Promise<Record<string, number>> {
	const allocated = new Set<number>();
	const result: Record<string, number> = {};

	for (const [name, component] of Object.entries(components)) {
		// D-27: only an `exposed: true` endpoint is reachable from outside the
		// host, so it anchors the single port this provider allocates. Fully
		// internal components keep provides[0]. The docker provider answers
		// $app.* by this same rule (app-url.ts), and this line is what makes the
		// two agree on a file whose first entry is not the exposed one.
		//
		// Residual: this provider runs one host process per component and
		// allocates it one port, so a component declaring several endpoints
		// collapses to the anchor — every non-anchor endpoint is unallocated
		// here. The allocated port also need not equal any declared port: when
		// the preferred one is taken, the fall-through below picks a
		// deterministic free port instead. See #276 for what that costs
		// `$components.<name>.<endpoint>.*` on this provider.
		const anchor =
			component.provides?.find((p) => p.exposed === true) ?? component.provides?.[0];
		const proto = wireProtocol(anchor?.protocol);

		// Reuse the saved port when this deployment's own process holds it or it
		// is still free.
		const saved = savedPorts?.[name];
		if (saved && (running?.has(name) || (await isPortFree(saved, proto)))) {
			result[name] = saved;
			allocated.add(saved);
			continue;
		}

		// Use the component's declared port if free.
		const declaredPort = anchor?.port;
		if (declaredPort && !allocated.has(declaredPort) && (await isPortFree(declaredPort, proto))) {
			result[name] = declaredPort;
			allocated.add(declaredPort);
			continue;
		}

		// Fall back to deterministic allocation
		const port = await allocatePort(`${appName}:${name}`, allocated, anchor?.protocol);
		result[name] = port;
		allocated.add(port);
	}

	return result;
}
