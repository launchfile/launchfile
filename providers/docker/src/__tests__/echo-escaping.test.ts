/**
 * Every refusal the `launchfile` CLI prints from this provider echoes argv or
 * saved state escaped (#695): a newline prints as `\n` and an ANSI escape is
 * removed, so a hostile value cannot forge a line or rewrite the terminal.
 */

import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readLaunch } from "@launchfile/sdk";
import { describe, expect, it } from "vitest";
import { dockerBootstrap } from "../bootstrap.js";
import { foreignSourceMessage } from "../provider.js";
import { resolveSource } from "../source-resolver.js";
import { composeProject, instanceSlug } from "../state.js";

const HOSTILE: [string, string][] = [
	["foo\nX", "foo\\nX"],
	["\x1b[2J", ""],
];

async function rejection(run: () => unknown): Promise<string> {
	try {
		await run();
	} catch (err) {
		return (err as Error).message;
	}
	throw new Error("expected a refusal");
}

describe.each(HOSTILE)("a hostile value %j", (bad, shown) => {
	it("prints an instance label escaped", async () => {
		const message = await rejection(() => instanceSlug("app", bad));
		expect(message).toBe(
			`Invalid instance name "${shown}". Use lowercase letters, digits, and hyphens, starting with a letter or digit.`,
		);
	});

	it("prints a saved slug escaped", async () => {
		const message = await rejection(() => composeProject(bad));
		expect(message.startsWith(`Invalid slug "${shown}". Expected`)).toBe(true);
		expect(message).not.toContain("\n");
		expect(message).not.toContain("\x1b");
	});

	it("prints both sources of a foreign-source refusal escaped", () => {
		const message = foreignSourceMessage({
			slug: "app",
			project: "launchfile-app",
			existingSource: `/srv/${bad}`,
			currentSource: `/home/${bad}`,
			existingIsLocal: true,
		});
		const lines = message.split("\n");
		expect(lines[1]).toBe(`  Existing source: /srv/${shown}`);
		expect(lines[2]).toBe(`  This source:     /home/${shown}`);
		expect(message).not.toContain("\x1b");
	});

	it("prints a local directory with no Launchfile escaped", async () => {
		const parent = mkdtempSync(join(tmpdir(), "lf-695-"));
		const dir = join(parent, bad);
		mkdirSync(dir);
		const message = await rejection(() => resolveSource(dir));
		expect(message.split("\n")).toHaveLength(1);
		expect(message).toContain(`No Launchfile found in ${parent}/${shown}.`);
		expect(message).not.toContain("\x1b");
	});

	it("prints a URL that fails to fetch escaped", async () => {
		// A space in the host fails URL parsing, so nothing reaches the network.
		const message = await rejection(() => resolveSource(`https://a b${bad}`));
		expect(
			message.startsWith(
				`Failed to fetch Launchfile from https://a b${shown}: `,
			),
		).toBe(true);
		expect(message).not.toContain("\n");
		expect(message).not.toContain("\x1b");
	});

	it("prints a saved slug with no docker state escaped", async () => {
		const launch = readLaunch(
			"version: launch/v1\nname: app\nimage: alpine:3.20\n",
		);
		const message = await rejection(() =>
			dockerBootstrap({ launch, slug: `lf-695-${bad}` }),
		);
		expect(message).toBe(
			`No docker state found for "lf-695-${shown}". Run \`launchfile up\` first.`,
		);
	});
});
