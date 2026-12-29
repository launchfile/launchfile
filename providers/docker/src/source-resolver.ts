/**
 * Resolves a source argument (slug, path, or URL) to Launchfile YAML.
 *
 * Supported inputs:
 * - "ghost" → fetch from GitHub catalog
 * - "./Launchfile" or "/path/to/Launchfile" → read from disk
 * - "https://..." → fetch from URL
 */

import { readFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { existsSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { stripControlInline } from "@launchfile/sdk";
import { redactSecrets } from "./redact.js";

export interface ResolvedSource {
	yaml: string;
	slug: string;
	source: "local" | "catalog" | "url";
	/** Project directory for local sources — `build:` contexts resolve against this */
	dir?: string;
	/** Absolute path to the Launchfile for local sources — persisted so
	 * post-launch ops can re-read it without depending on cwd (#25). */
	path?: string;
	/** Original URL for `url` sources, so it can be re-fetched later. */
	url?: string;
}

// Security: cap remote Launchfile size to prevent memory exhaustion.
// No legitimate Launchfile should approach this limit.
const MAX_REMOTE_SIZE = 256 * 1024; // 256 KB

const CATALOG_RAW_BASE =
	"https://raw.githubusercontent.com/launchfile/launchfile/main/catalog";

/** Slug pattern: lowercase letters, digits, hyphens — no slashes or dots */
const SLUG_PATTERN = /^[a-z][a-z0-9-]*$/;

export async function resolveSource(input: string): Promise<ResolvedSource> {
	// URL — starts with http:// or https://
	if (input.startsWith("http://") || input.startsWith("https://")) {
		return fetchFromUrl(input);
	}

	// Local path — contains a slash or dot, or the file exists
	if (input.includes("/") || input.includes(".") || existsSync(resolve(input))) {
		return readLocal(input);
	}

	// Catalog slug
	if (SLUG_PATTERN.test(input)) {
		return fetchFromCatalog(input);
	}

	throw new Error(
		`Cannot resolve "${stripControlInline(input)}". Expected a catalog slug (e.g., "ghost"), a file path, or a URL.`,
	);
}

async function readLocal(path: string): Promise<ResolvedSource> {
	let resolved = resolve(path);
	// Accept a project directory — look for the Launchfile inside it.
	if (existsSync(resolved) && statSync(resolved).isDirectory()) {
		const inDir = join(resolved, "Launchfile");
		if (!existsSync(inDir)) {
			throw new Error(
				`No Launchfile found in ${stripControlInline(resolved)}. Create a file named "Launchfile" (no extension) or pass its path directly.`,
			);
		}
		resolved = inDir;
	}
	// Node's one-line fs message repeats the path the operator typed.
	const yaml = await readFile(resolved, "utf8").catch((err: Error) => {
		throw new Error(stripControlInline(err.message), { cause: err });
	});
	const slug = inferSlug(resolved, yaml);
	return { yaml, slug, source: "local", dir: dirname(resolved), path: resolved };
}

/**
 * Find local catalog directory (exists in the monorepo, not when published).
 * Layout: providers/docker/src/ → ../../../catalog
 */
function findLocalCatalog(): string | null {
	const here = dirname(fileURLToPath(import.meta.url));
	const candidate = join(here, "..", "..", "..", "catalog");
	return existsSync(candidate) ? candidate : null;
}

async function fetchFromCatalog(slug: string): Promise<ResolvedSource> {
	// Try local catalog first (monorepo / development)
	const localCatalog = findLocalCatalog();
	if (localCatalog) {
		for (const dir of ["apps", "drafts"]) {
			const path = join(localCatalog, dir, slug, "Launchfile");
			if (existsSync(path)) {
				const yaml = await readFile(path, "utf8");
				return { yaml, slug, source: "catalog" };
			}
		}
	}

	// Fall back to remote catalog (GitHub)
	for (const dir of ["apps", "drafts"]) {
		const url = `${CATALOG_RAW_BASE}/${dir}/${slug}/Launchfile`;
		const response = await fetch(url);
		if (response.ok) {
			const yaml = await response.text();
			if (yaml.length > MAX_REMOTE_SIZE) {
				throw new Error(`Catalog Launchfile "${slug}" exceeds maximum size (${MAX_REMOTE_SIZE} bytes)`);
			}
			return { yaml, slug, source: "catalog" };
		}
	}

	throw new Error(
		`App "${slug}" not found in the Launchfile catalog. Browse available apps at https://launchfile.io/apps/`,
	);
}

async function fetchFromUrl(url: string): Promise<ResolvedSource> {
	// Every message below is built from `shown`, never `url`: the URL may carry
	// userinfo credentials, and D-18 masks sensitive values wherever they are
	// shown. The returned `url` stays raw; the provider records and compares
	// only its canonical form (`canonicalSourceUrl`, D-55).
	// `shown` is also escaped, so a newline or terminal escape in the URL cannot
	// forge a line of output.
	const shown = stripControlInline(redactSecrets(url));
	let response: Response;
	try {
		response = await fetch(url);
	} catch (err) {
		// Node's fetch rejects a URL with userinfo and echoes the whole URL in
		// its message, so the cause is re-worded rather than attached.
		const reason = err instanceof Error ? err.message : String(err);
		throw new Error(
			`Failed to fetch Launchfile from ${shown}: ${stripControlInline(redactSecrets(reason))}`,
		);
	}
	if (!response.ok) {
		throw new Error(
			`Failed to fetch Launchfile from ${shown}: ${response.status} ${response.statusText}`,
		);
	}

	const yaml = await response.text();
	if (yaml.length > MAX_REMOTE_SIZE) {
		throw new Error(`Remote Launchfile exceeds maximum size (${MAX_REMOTE_SIZE} bytes)`);
	}
	const slug = inferSlugFromUrl(url, yaml);
	return { yaml, slug, source: "url", url };
}

/** Reasonable ceiling for a slug-like string. Anything longer is rejected
 * outright; legitimate app names don't approach this. Bounding input length
 * also removes CodeQL's polynomial-regex concern about unbounded user input
 * flowing into regex work. */
const MAX_SLUG_INPUT = 256;

/**
 * Normalize a candidate slug to SLUG_PATTERN or return null if unsalvageable.
 * Lowercases, collapses non-[a-z0-9-] runs to single hyphens, strips leading
 * non-letters and trailing dashes. Single-pass O(n) — no chained regex
 * replaces over attacker-controlled input. The extracted name may come from
 * a crafted Launchfile YAML, and the slug flows into filesystem paths.
 */
function normalizeSlug(raw: string): string | null {
	if (raw.length === 0 || raw.length > MAX_SLUG_INPUT) return null;

	let out = "";
	let pendingDash = false;
	for (let i = 0; i < raw.length; i++) {
		const code = raw.charCodeAt(i);
		// Uppercase A-Z → shift to lowercase
		const c =
			code >= 0x41 && code <= 0x5a ? String.fromCharCode(code + 32) : raw[i]!;
		const isLower = c >= "a" && c <= "z";
		const isDigit = c >= "0" && c <= "9";
		if (isLower || (isDigit && out.length > 0)) {
			if (pendingDash && out.length > 0) out += "-";
			out += c;
			pendingDash = false;
		} else if (out.length > 0) {
			// Collapse any run of non-slug chars (including literal '-') into one
			// pending dash, emitted only when the next accepted char appears.
			pendingDash = true;
		}
		// Leading non-letter: skip entirely (pendingDash stays false)
	}

	return SLUG_PATTERN.test(out) ? out : null;
}

function inferSlug(filePath: string, yaml: string): string {
	// Try to extract name from YAML content
	const nameMatch = yaml.match(/^name:\s*(.+)$/m);
	if (nameMatch?.[1]) {
		const candidate = nameMatch[1].trim().replace(/['"]/g, "");
		const normalized = normalizeSlug(candidate);
		if (normalized) return normalized;
	}
	// Fall back to parent directory name
	const dir = basename(resolve(filePath, ".."));
	if (dir && dir !== ".") {
		const normalized = normalizeSlug(dir);
		if (normalized) return normalized;
	}
	return "app";
}

function inferSlugFromUrl(url: string, yaml: string): string {
	// Try to extract from URL path (e.g., /apps/ghost/Launchfile)
	// SLUG_PATTERN embedded in the regex, so this branch is already safe.
	const pathMatch = url.match(/\/apps\/([a-z][a-z0-9-]*)(?:\/|$)/);
	if (pathMatch?.[1]) {
		return pathMatch[1];
	}
	// Fall back to YAML name (also goes through normalization)
	return inferSlug(url, yaml);
}
