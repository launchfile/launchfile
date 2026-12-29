import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { PUBLISHED_SCHEMA_PATH } from "./validate-catalog.ts";
import { validateExamples } from "./validate-examples.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");

function fixtureRoot(files: Record<string, string>): string {
	const root = mkdtempSync(join(tmpdir(), "examples-"));
	const schema = readFileSync(join(REPO_ROOT, PUBLISHED_SCHEMA_PATH), "utf8");
	for (const [path, text] of Object.entries({ [PUBLISHED_SCHEMA_PATH]: schema, ...files })) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), text);
	}
	return root;
}

describe("validateExamples", () => {
	it("names the file, the instance path and the schema path of a rejected key", () => {
		const root = fixtureRoot({
			"spec/examples/bad.yaml":
				"name: bad\nstorage:\n  d:\n    path: /d\n    description: undeclared\n",
		});
		const { failures } = validateExamples(root);
		expect(failures).toHaveLength(1);
		expect(failures[0]).toMatch(
			/^spec\/examples\/bad\.yaml: \/storage\/d must NOT have additional properties \(#\/.*additionalProperties\)$/,
		);
	});

	it("reports every error in a file, one line each", () => {
		const root = fixtureRoot({
			"spec/examples/bad.yaml":
				"name: bad\nstorage:\n  d:\n    path: /d\n    unknown_a: 1\n    unknown_b: 2\n",
		});
		expect(validateExamples(root).failures).toHaveLength(2);
	});

	it("searches subdirectories, takes .yaml and .yml, and ignores other files", () => {
		const root = fixtureRoot({
			"spec/examples/a.yaml": "name: a\n",
			"spec/examples/nested/b.yml": "name: b\n",
			"spec/examples/README.md": "# Examples\n",
		});
		expect(validateExamples(root)).toEqual({ files: 2, failures: [] });
	});

	it("fails a file that is not valid YAML", () => {
		const root = fixtureRoot({ "spec/examples/broken.yaml": "name: [unclosed\n" });
		const { files, failures } = validateExamples(root);
		expect(files).toBe(1);
		expect(failures).toHaveLength(1);
		expect(failures[0]).toMatch(/^spec\/examples\/broken\.yaml: not valid YAML: /);
	});

	it.each([
		["has no YAML file", { "spec/examples/README.md": "# Examples\n" }],
		["does not exist", {}],
	])("fails naming spec/examples/ when the directory %s", (_case, files) => {
		const report = validateExamples(fixtureRoot(files));
		expect(report.files).toBe(0);
		expect(report.failures).toHaveLength(1);
		expect(report.failures[0]).toContain("spec/examples/");
	});
});
