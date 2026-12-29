/**
 * The dotted path a diagnostic prints for a field of a component.
 *
 * A file with no `components:` block normalizes into one component named
 * `default`, which its author never wrote. The reader records that component
 * here, so a diagnostic prints a path that exists in the file. The record is
 * kept beside the normalized model rather than on it, so the model a caller
 * reads, compares or serializes carries no extra field.
 */

import type { NormalizedComponent } from "./types.js";

const synthesized = new WeakSet<NormalizedComponent>();

/** Record that the reader created this component from top-level fields. Returns it. */
export function markSynthesized(
	component: NormalizedComponent,
): NormalizedComponent {
	synthesized.add(component);
	return component;
}

/**
 * `env.DB_HOST` for a component the reader created from top-level fields,
 * `components.<name>.env.DB_HOST` for one the file declares.
 */
export function componentPath(
	name: string,
	component: NormalizedComponent,
	field: string,
): string {
	return synthesized.has(component) ? field : `components.${name}.${field}`;
}
