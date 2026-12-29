/**
 * Argument helpers for the unified CLI.
 *
 * A tiny declared-flag table rather than a full parser (#248): `getPositional`
 * must know which flags consume the next token, or a flag's value is read as a
 * positional — `launchfile up --name foo` would target `foo` instead of the
 * cwd. Exported separately from cli.ts so the parsing rules are testable
 * without spawning the CLI.
 */

import { stripControlInline } from "@launchfile/sdk";

/** Flags that take a value in the `--flag value` form. */
export const VALUE_FLAGS: ReadonlySet<string> = new Set([
	"name",
	"component",
	"components",
	"schema-path",
	"storage",
	"url",
]);

/**
 * Flags that are bare booleans — present or absent, never `--flag=value`.
 * Every long flag `cli.ts` reads is in exactly one of the two tables, and
 * their union is the allowlist `unknownFlags` checks: a flag in neither is
 * refused before dispatch (#485, #510).
 */
export const BOOLEAN_FLAGS: ReadonlySet<string> = new Set([
	"docker",
	"native",
	"detach",
	"dry-run",
	"destroy",
	"follow",
	"json",
	"quiet",
	"detached",
	"no-color",
	"version",
	"help",
	"reveal",
]);

/**
 * The only single-dash spellings the CLI accepts, each naming exactly one
 * long flag. A short form is never derived from a long flag's first letter:
 * five `BOOLEAN_FLAGS` start with `d`, so a derived `-d` would name `docker`,
 * `detach` and `dry-run` on `up` and `destroy` on `down` from one token
 * (#529). `-f` is documented; `-h` and `-v` collide with nothing and are the
 * universal convention. No other letter is an alias — D-62 already rejects a
 * short `--reveal` as surface with no motivating case — and `unknownFlags`
 * refuses every other single-dash token, so a letter that is not in this
 * table fails loudly rather than launching without the flag the operator
 * meant. The help text lists exactly these aliases.
 */
export const SHORT_FLAGS: ReadonlyMap<string, string> = new Map([
	["f", "follow"],
	["h", "help"],
	["v", "version"],
]);

/**
 * The first boolean flag written as `--flag=value`, or undefined when none is.
 * Neither helper below reads the value after `=`: `flagPresent` counts
 * `--reveal=false` as present and `hasFlag` counts `--dry-run=true` as absent,
 * so the spelling means the opposite of what it says in one direction or the
 * other. The caller rejects it rather than guessing ([D-62]).
 */
export function valuedBooleanFlag(args: readonly string[]): string | undefined {
	for (const arg of args) {
		if (!arg.startsWith("--")) continue;
		const eq = arg.indexOf("=");
		if (eq === -1) continue;
		const flag = arg.slice(2, eq);
		if (BOOLEAN_FLAGS.has(flag)) return flag;
	}
	return undefined;
}

/**
 * Every flag token in argv that no table declares, as typed and in argv
 * order: `--name` and `--name=value` both report `--name`; a single-dash
 * token reports itself (`-d`, `-xyz`). The token after a `VALUE_FLAGS` flag
 * written as `--flag value` is its value and is skipped, the same rule
 * `getPositional` applies, so `--name --typo` and `--name -x` report nothing
 * here (and `--name` then refuses the value). A bare `-` is not judged. The
 * caller refuses the first result and never dispatches — after an unknown
 * flag `getPositional` does not skip, so `up --typo xyz .` would otherwise
 * target `xyz` (#510), and `up -d` would otherwise launch attached while the
 * operator believes they asked to detach (#529).
 */
export function unknownFlags(args: readonly string[]): string[] {
	const unknown: string[] = [];
	for (let i = 0; i < args.length; i++) {
		const arg = args[i]!;
		if (arg.startsWith("--")) {
			const eq = arg.indexOf("=");
			const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
			if (VALUE_FLAGS.has(name)) {
				if (eq === -1) i++;
				continue;
			}
			if (!BOOLEAN_FLAGS.has(name)) unknown.push(`--${name}`);
		} else if (arg.startsWith("-") && arg.length > 1) {
			if (!SHORT_FLAGS.has(arg.slice(1))) unknown.push(arg);
		}
	}
	return unknown;
}

/**
 * The declared long flags a refused single-dash token could have meant:
 * every table entry that starts with its letters, sorted. The caller prints
 * them all so the operator picks — `-d` lists five — and never picks for
 * them (D-67 rule 2).
 */
export function longFormsOf(short: string): string[] {
	return [...VALUE_FLAGS, ...BOOLEAN_FLAGS].filter((flag) => flag.startsWith(short)).sort();
}

/**
 * The one declared flag an unknown name most plausibly meant, or undefined
 * when none fits or several fit equally. A candidate fits when one name is a
 * prefix of the other (`stor` → `storage`, `storage-dir` → `storage`) or the
 * edit distance is at most 2 (`storagex`, `compnent`, `jsonn`). Ties yield
 * nothing: a guess between `--detach` and `--detached` would be the silent
 * correction the refusal exists to avoid.
 */
export function suggestFlag(name: string): string | undefined {
	let best: string | undefined;
	let bestDistance = Number.POSITIVE_INFINITY;
	let tied = false;
	for (const candidate of [...VALUE_FLAGS, ...BOOLEAN_FLAGS]) {
		const distance = editDistance(name, candidate);
		const prefix = candidate.startsWith(name) || name.startsWith(candidate);
		if (!prefix && distance > 2) continue;
		if (distance < bestDistance) {
			best = candidate;
			bestDistance = distance;
			tied = false;
		} else if (distance === bestDistance) {
			tied = true;
		}
	}
	return tied ? undefined : best;
}

/** Levenshtein distance — insertions, deletions and substitutions each cost 1. */
function editDistance(a: string, b: string): number {
	let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
	for (let i = 1; i <= a.length; i++) {
		const current = [i];
		for (let j = 1; j <= b.length; j++) {
			const substitution = previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1);
			current[j] = Math.min(previous[j]! + 1, current[j - 1]! + 1, substitution);
		}
		previous = current;
	}
	return previous[b.length]!;
}

/** True when `--flag` appears, or the one short alias `SHORT_FLAGS` gives it. */
export function hasFlag(args: readonly string[], flag: string): boolean {
	if (args.includes(`--${flag}`)) return true;
	for (const [short, long] of SHORT_FLAGS) {
		if (long === flag && args.includes(`-${short}`)) return true;
	}
	return false;
}

/** True when `--flag` or `--flag=…` appears — exact long form only, no short alias. */
export function flagPresent(args: readonly string[], flag: string): boolean {
	return args.some((arg) => arg === `--${flag}` || arg.startsWith(`--${flag}=`));
}

/** The value of `--flag <value>` or `--flag=<value>`, whichever appears first. */
export function getFlagValue(args: readonly string[], flag: string): string | undefined {
	const inlinePrefix = `--${flag}=`;
	for (let i = 0; i < args.length; i++) {
		const arg = args[i]!;
		if (arg === `--${flag}`) return args[i + 1];
		if (arg.startsWith(inlinePrefix)) return arg.slice(inlinePrefix.length);
	}
	return undefined;
}

/**
 * Every value of a repeatable flag, in order — `--flag <value>` and
 * `--flag=<value>` forms both count. `--storage` (D-50) repeats once per
 * operator-supplied volume.
 */
export function getFlagValues(args: readonly string[], flag: string): string[] {
	const inlinePrefix = `--${flag}=`;
	const values: string[] = [];
	for (let i = 0; i < args.length; i++) {
		const arg = args[i]!;
		if (arg === `--${flag}`) {
			if (args[i + 1] !== undefined) values.push(args[i + 1]!);
		} else if (arg.startsWith(inlinePrefix)) {
			values.push(arg.slice(inlinePrefix.length));
		}
	}
	return values;
}

/**
 * Parse repeated `--storage <key>=<path>` values (D-50) into a key-to-path
 * map. The key half — a volume name, or `component.volume` — passes through
 * as typed: the first-dot split needs the parsed Launchfile's component
 * names, so it happens in the provider. A malformed pair or a duplicate key
 * is rejected with the offending value, never guessed at.
 */
export function parseStoragePairs(values: readonly string[]): Record<string, string> {
	const pairs: Record<string, string> = {};
	for (const value of values) {
		const eq = value.indexOf("=");
		const key = eq === -1 ? "" : value.slice(0, eq);
		const path = eq === -1 ? "" : value.slice(eq + 1);
		if (!key || !path) {
			throw new Error(
				`Invalid --storage value "${stripControlInline(value)}". Expected --storage <volume>=<host-path>, ` +
					"or --storage <component>.<volume>=<host-path> where the volume name is ambiguous.",
			);
		}
		if (pairs[key] !== undefined) {
			throw new Error(
				`Duplicate --storage key "${stripControlInline(key)}". Each volume takes one path; repeat the flag for different volumes.`,
			);
		}
		pairs[key] = path;
	}
	return pairs;
}

/**
 * Parse `--components <name>[,<name>…]` values (D-41) into component names.
 * The repeatable and comma-separated forms compose, so `--components a,b
 * --components c` selects three; blanks and duplicates are dropped.
 *
 * An empty result means "all components" — D-41's "selecting nothing acts on
 * all components" — so `--components ""` starts the same set as omitting the
 * flag, rather than a third, empty one.
 */
export function parseComponentNames(values: readonly string[]): string[] {
	const names: string[] = [];
	for (const value of values) {
		for (const part of value.split(",")) {
			const name = part.trim();
			if (name.length > 0 && !names.includes(name)) names.push(name);
		}
	}
	return names;
}

/**
 * What each selector spelling means, and to which verb it belongs.
 *
 * Tie-break: `selectorRefusal` searches this array in order and the plural is
 * listed first, so when both spellings appear the message names
 * `--components` whatever order they were typed in.
 */
const SELECTOR_OWNERS: ReadonlyArray<readonly [flag: string, meaning: string]> = [
	["components", "selects which components `up`/`dev` start"],
	["component", "limits `bootstrap` to a single component"],
];

/**
 * The refusal a verb owes when a selector spelling appears on it but nothing
 * reads the value, or undefined when neither spelling is present.
 *
 * `VALUE_FLAGS` is global, so `--components web` parses on EVERY verb and
 * `getPositional` skips its value. A verb that never reads it would therefore
 * drop the name and act on every component — `down --destroy --components web`
 * would remove the whole app while the operator named one. Silent acceptance
 * is not an option (D-41, #232).
 */
export function selectorRefusal(
	args: readonly string[],
	verb: string,
	action: string,
): readonly [string, string] | undefined {
	const owner = SELECTOR_OWNERS.find(([flag]) => flagPresent(args, flag));
	if (owner === undefined) return undefined;
	const [flag, meaning] = owner;
	return [
		`--${flag} ${meaning}; \`${verb}\` ${action}.`,
		`Run \`${verb}\` with no selector.`,
	] as const;
}

/**
 * The Nth positional argument: skips flags AND the value token of any
 * `VALUE_FLAGS` flag written in the `--flag value` form (`--flag=value` is a
 * single token and needs no skip).
 */
export function getPositional(args: readonly string[], index: number): string | undefined {
	let pos = 0;
	for (let i = 0; i < args.length; i++) {
		const arg = args[i]!;
		if (arg.startsWith("-")) {
			if (arg.startsWith("--") && VALUE_FLAGS.has(arg.slice(2))) i++;
			continue;
		}
		if (pos === index) return arg;
		pos++;
	}
	return undefined;
}
