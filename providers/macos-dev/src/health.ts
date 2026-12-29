/**
 * Health check polling for components.
 */

import { parseDurationMs, type NormalizedHealth } from "@launchfile/sdk";
import { redactSecrets } from "./redact.js";
import { shellScript } from "./shell.js";

/**
 * Parse a health duration against the ratified grammar (D-48). Throws on an
 * unparseable value — PROVIDERS.md §10.10 forbids silently substituting a
 * default, and the previous local parser did exactly that in the worst
 * possible way: it accepted no `h` unit and returned 0, so a spec-valid
 * `interval: "1h"` became a zero-length poll that could never pass.
 */
export function parseDuration(duration: string): number {
	return parseDurationMs(duration);
}

/**
 * Whether a check can run without a port: only a `command`-only check can. A
 * declared `path` wins over `command` (SPEC.md § health), so any block with a
 * `path`, and the no-check fallback, poll `http://localhost:<port>`.
 */
export function healthCheckNeedsPort(health: NormalizedHealth): boolean {
	return health.path !== undefined || !health.command;
}

/**
 * What a check polls, for the failure message: the operator reading
 * "did not become healthy" needs to know which probe was asked.
 */
export function describeHealthCheck(health: NormalizedHealth, port: number | undefined): string {
	if (health.path === undefined && health.command) return `command \`${redactSecrets(health.command)}\``;
	const host = port === undefined ? "localhost:<unallocated>" : `localhost:${port}`;
	return `GET http://${host}${health.path ?? "/"}`;
}

/**
 * How long a check gets before the component counts as never healthy. A
 * declared `retries` is the file's own window — that many consecutive failures,
 * each costing up to one `timeout` plus one `interval` (SPEC.md § health, the
 * window docker's compose healthcheck gives it). The provider default fills in
 * only when the file declares no `retries`: PROVIDERS.md §10 rule 10 keeps
 * defaults for absent values, never over declared ones. `start_period` is
 * waited in full before the window opens and is not part of it.
 */
export function healthBudgetMs(health: NormalizedHealth, fallbackMs: number): number {
	if (health.retries === undefined) return fallbackMs;
	const interval = parseDuration(health.interval ?? "3s");
	const checkTimeout = parseDuration(health.timeout ?? "5s");
	return health.retries * (interval + checkTimeout);
}

/**
 * Wait for a component to become healthy.
 * Returns true if healthy, false if timed out or if `exited` aborts first.
 * `overallTimeout` is the polling window after `start_period`; callers derive
 * it with `healthBudgetMs`. `exited` is aborted when the component's process
 * exits: a process that is gone will never answer, so the poll stops there
 * instead of spending the rest of the window on a port nothing listens on.
 * `env` is the component's resolved environment; a `command` check runs with it
 * (PROVIDERS.md §10 item 14).
 */
export async function waitForHealthy(
	name: string,
	health: NormalizedHealth,
	port: number,
	overallTimeout: number = 60_000,
	exited?: AbortSignal,
	env?: Record<string, string>,
): Promise<boolean> {
	const startPeriod = parseDuration(health.start_period ?? "0s");
	const interval = parseDuration(health.interval ?? "3s");
	const checkTimeout = parseDuration(health.timeout ?? "5s");

	// Wait for start period
	if (startPeriod > 0) {
		console.log(`  [${name}] Waiting ${health.start_period} start period...`);
		if (!(await sleep(startPeriod, exited))) return gaveUp(name);
	}

	const deadline = Date.now() + overallTimeout;

	while (Date.now() < deadline) {
		if (exited?.aborted) return gaveUp(name);
		try {
			if (health.path !== undefined) {
				const resp = await fetch(`http://localhost:${port}${health.path}`, {
					signal: AbortSignal.timeout(checkTimeout),
				});
				if (resp.ok) {
					console.log(`  [${name}] Healthy`);
					return true;
				}
			} else if (health.command) {
				await shellScript(health.command, { timeout: checkTimeout, silent: true, env });
				console.log(`  [${name}] Healthy`);
				return true;
			} else {
				// No specific check — try connecting to the port
				const resp = await fetch(`http://localhost:${port}/`, {
					signal: AbortSignal.timeout(checkTimeout),
				}).catch(() => null);
				if (resp) return true;
			}
		} catch {
			// Expected — service not ready yet
		}
		if (!(await sleep(interval, exited))) return gaveUp(name);
	}

	console.error(`  [${name}] Health check timed out after ${overallTimeout}ms`);
	return false;
}

/** The poll's answer once the process it polls is gone. */
function gaveUp(name: string): false {
	console.error(`  [${name}] Process exited before its health check passed`);
	return false;
}

/** Resolves true after `ms`, or false as soon as `abort` fires. */
function sleep(ms: number, abort?: AbortSignal): Promise<boolean> {
	return new Promise((resolve) => {
		if (abort?.aborted) {
			resolve(false);
			return;
		}
		const done = (slept: boolean): void => {
			clearTimeout(timer);
			abort?.removeEventListener("abort", onAbort);
			resolve(slept);
		};
		const onAbort = (): void => done(false);
		const timer = setTimeout(() => done(true), ms);
		abort?.addEventListener("abort", onAbort);
	});
}
