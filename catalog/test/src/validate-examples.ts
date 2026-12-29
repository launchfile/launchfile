#!/usr/bin/env bun
/**
 * Check every YAML file under `spec/examples/` against the published JSON
 * Schema at `spec/schema/launchfile.schema.json`.
 *
 * The SDK's Zod schema strips unknown keys and the published schema rejects
 * them, so an example can parse and still be rejected by the schema editors
 * load.
 *
 * Usage: bun run src/validate-examples.ts
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parse } from "yaml";
import { PUBLISHED_SCHEMA_PATH, compilePublishedSchema } from "./validate-catalog.ts";

const EXAMPLES_DIR = "spec/examples";

export interface ExamplesReport {
	/** Number of example files checked. */
	files: number;
	/** One line per problem, each starting with a repo-relative path. */
	failures: string[];
}

export function validateExamples(repoRoot: string): ExamplesReport {
	const dir = join(repoRoot, EXAMPLES_DIR);
	const names = existsSync(dir)
		? readdirSync(dir, { recursive: true, encoding: "utf8" })
				.filter((name) => /\.ya?ml$/.test(name))
				.sort()
		: [];
	if (names.length === 0) {
		return { files: 0, failures: [`${EXAMPLES_DIR}/: no .yaml or .yml file found to check`] };
	}

	const check = compilePublishedSchema(
		JSON.parse(readFileSync(join(repoRoot, PUBLISHED_SCHEMA_PATH), "utf8")) as object,
	);
	const failures: string[] = [];
	for (const name of names) {
		const file = `${EXAMPLES_DIR}/${name}`;
		let data: unknown;
		try {
			data = parse(readFileSync(join(dir, name), "utf8"));
		} catch (err) {
			failures.push(`${file}: not valid YAML: ${err instanceof Error ? err.message : String(err)}`);
			continue;
		}
		const result = check(data);
		if (!result.valid) failures.push(...result.errors.map((error) => `${file}: ${error}`));
	}
	return { files: names.length, failures };
}

function main(): void {
	const { files, failures } = validateExamples(resolve(import.meta.dirname, "../../.."));
	for (const failure of failures) process.stderr.write(`ERROR  ${failure}\n`);
	process.stdout.write(
		`${files} example(s) checked against ${PUBLISHED_SCHEMA_PATH}, ${failures.length} failure(s)\n`,
	);
	if (failures.length > 0) process.exit(1);
}

if (import.meta.main) main();
