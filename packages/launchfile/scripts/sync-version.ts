/**
 * Writes src/version.ts from package.json. The root `ci:version` script runs
 * it after `changeset version`, so a release PR bumps both files together.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const { version } = JSON.parse(readFileSync(resolve(root, "package.json"), "utf-8")) as {
	version: string;
};

writeFileSync(
	resolve(root, "src", "version.ts"),
	`/**
 * The CLI's own version. Generated from package.json by
 * scripts/sync-version.ts; do not edit by hand.
 *
 * A constant, not a read of package.json: a \`bun build --compile\` binary has no
 * package.json beside it.
 */
export const VERSION = ${JSON.stringify(version)};
`,
);
