# Docker Provider — Working Context

> For project-wide context, see [../../CLAUDE.md](../../CLAUDE.md)

## What's Here

A Launchfile provider that runs apps via Docker Compose. Generates a docker-compose.yml from a Launchfile and manages the lifecycle with `docker compose`.

## Philosophy

- **Image-first, build-capable** — uses `image:` when present; components with `build:` are built via `docker compose build` (contexts resolve against the project directory; git-URL contexts pass through). Building in Docker is the sandboxed path for untrusted sources — nothing from the repo executes on the host
- **Artifact-context commands only** — runs `commands.release` (one-shot `compose run --rm` before `up`, deploy-failing), `commands.start`, and `bootstrap`; ignores source-mode commands (`install`, `dev` — D-38)
- **Zero-install** — works via `npx launchfile up ghost`
- **100% cleanable** — `down --destroy` removes all containers, volumes, and networks
- **Catalog-friendly** — accepts app slugs, URLs, or local Launchfile paths

## Timeout defaults (PROVIDERS.md §10.10)

Budgets applied when a command declares no `timeout:`, plus the health-gate budget on `up`, which follows each service's emitted `healthcheck:` and never drops below the floor:

| Stage               | Default                                                                                            |
|---------------------|----------------------------------------------------------------------------------------------------|
| `release`           | 10m                                                                                                |
| `bootstrap`         | 2m                                                                                                 |
| health gate on `up` | per service: max(120s, start_period + retries × (interval + timeout)) from the emitted healthcheck |

An unparseable declared `timeout` is surfaced, never silently replaced: `release` fails the deploy, `bootstrap` reports the failure to the invoker. An unparseable `health` duration fails compose generation, naming the component and field.

Each service is gated on its own budget, so a fast-failing service fails `up` on its own deadline instead of waiting out a slow sibling's window. The failure message names every stuck service with the budget it got.

When the health-gate budget expires, `up` fails and **the containers are left running** so you can inspect what never came up — `launchfile status`, `launchfile logs`, and `launchfile down` all still reach them. Run `launchfile down --destroy` to clear a failed deployment.

## Commands

```bash
bun install        # Install dependencies
bun test           # Run all tests (vitest)
bun run typecheck  # Type-check without emitting
```

This package is a library consumed by the unified `launchfile` CLI (`packages/launchfile`). End users run `npx launchfile up ghost`, not this package directly.

## Architecture

- `cli.ts` — CLI entry point, parses commands and flags
- `provider.ts` — Main orchestration (up, down, status, logs, list)
- `compose-generator.ts` — Launchfile → docker-compose.yml translation
- `release.ts` — Pre-`up` release one-shots via `compose run --rm` (deploy-failing)
- `source-resolver.ts` — Resolves slugs, URLs, or paths to Launchfile YAML
- `port-allocator.ts` — Finds available host ports for container bindings
- `state.ts` — Persists state at `~/.launchfile/docker/{slug}/`
- `secrets-namespace.ts` — Which persisted values are addressable as `$secrets.<name>`, and the migration that splits a pre-#237 state file
- `prereqs.ts` — Checks Docker and docker compose availability
- `shell.ts` — Shell execution helper

## State Location

`~/.launchfile/docker/{slug}/` contains:
- `docker-compose.yml` — generated compose file
- `state.json` — declared-secret values, backing-service passwords (`resourcePasswords`, a namespace of its own so no value in it resolves as `$secrets.<name>`), ports, timestamps

## Dependencies

- `@launchfile/sdk` — Parsing, validation, expression resolution
- `yaml` — YAML serialization for compose output

## Logging Trust Model

**pino-pretty trust model:** values from Launchfile YAML (slug, image, component names) are rendered verbatim by pino-pretty to stderr. ANSI escapes or embedded newlines in a crafted value could forge terminal log lines. NDJSON file output is safe (JSON-escaped).

**Redaction depth:** `redact.paths` covers the top level and one level deep via `*.field`. pino/fast-redact has no arbitrary-depth wildcard — `**.field` is a literal key, not a deep match. For secrets nested deeper, enumerate concrete paths (e.g., `config.db.password`) or add a custom censor function. The `REDACT_CONFIG` constant is exported from `logger.ts` and the logger tests import it directly so regressions can't slip past a drifted test-only copy.

## Command interpretation

Release commands run via `docker compose run --rm -T <service> sh -c "<command>"`, so shell
features work as written (SPEC.md § Command interpretation, PROVIDERS.md §10.11). This
requires a shell in the image — a release on a distroless or scratch image fails with a
surfaced `sh: not found`, which is the conformant outcome rather than a silent partial run.

`bootstrap` still argv-splits and does not honor §10.11. Tracked in #185.
