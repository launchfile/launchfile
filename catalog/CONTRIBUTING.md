# Contributing to the Catalog

## Adding a New App

New apps start in `drafts/` and move to `apps/` once they launch. `apps/` holds only
entries verified to launch; see [Promoting a Draft](README.md#promoting-a-draft).

1. Create a directory: `catalog/drafts/<app-name>/`
2. Add a `Launchfile` (no extension) with the app's deployment descriptor
3. Check it statically: `cd catalog/test && bun run validate-catalog`
4. Regenerate the README tables: `cd catalog/test && bun run build-index`. It adds your
   draft to the Proposed Apps table. CI runs `bun run test`, which fails when the tables
   are stale.
5. Open a PR with:
   - The Launchfile and the regenerated `catalog/README.md`
   - A brief description of the app and what services it needs
   - Confirmation that it validates against the schema

If you have launched it with the test harness (`cd catalog/test && bun run src/test-app.ts <app-name>`),
promote it in the same PR instead: `git mv` the directory to `catalog/apps/`, commit the
`metadata.yaml` the harness writes, and regenerate the tables.

Any PR that adds or changes a directory under `catalog/apps/` — a promotion included — must
also regenerate the AWS conformance report and commit `providers/aws/CONFORMANCE.md`. The
report covers every `catalog/apps/**/Launchfile`, and CI fails when it is stale. From a fresh
clone the provider needs the SDK built first:

```bash
cd sdk && bun install && bun run build
cd ../providers/aws && bun install && bun run conformance
```

## Launchfile Template

```yaml
# yaml-language-server: $schema=https://launchfile.dev/schema/v1
version: launch/v1
name: <app-name>

image: <registry>/<image>:<tag>

provides:
  - protocol: http
    port: <port>
    exposed: true

requires:
  - type: postgres
    set_env:
      DATABASE_URL: $url

storage:
  data:
    path: /app/data
    persistent: true

health: /health
```

## Guidelines

- Prefer `set_env` with `$url` for database wiring (covers most cases)
- Add `health` when the app has a health endpoint
- Mark user-provided env vars as `required: true`
- Mark secrets as `sensitive: true`
- For multi-component apps, use `depends_on` with `condition: healthy`
- See [Image references](#image-references) below for choosing an `image:` tag

## Image references

This catalog indexes how third-party apps map onto the Launchfile format. It follows
each upstream project's own release channel — it does not re-publish or freeze
upstream images.

Every rung below asks the same question: **what is the narrowest tag upstream
publishes?** Check the upstream registry's tag list, not only its README. Write the
`image:` reference in this order of preference:

1. **The narrowest stable tag that still receives patches** — a channel upstream
   maintains and moves forward: `neosmemo/memos:stable`, `ghost:5-alpine`,
   `louislam/dockge:1`, `ghcr.io/requarks/wiki:2`. Where upstream maintains more than
   one such channel, take the one its README or install docs recommends.
2. **An exact release**, where upstream publishes no maintained channel —
   `quay.io/hedgedoc/hedgedoc:1.10.8`, `hoppscotch/hoppscotch-backend:2026.7.0`.
   Neither upstream publishes a version channel it maintains — only exact releases
   alongside floating tags like `:latest`. An exact release freezes the app until
   someone re-tests it, so take it only because the alternative is `:latest`.
3. **`:latest`**, only where upstream publishes nothing narrower at all. Say so on the
   line:
   `image: example/app:latest  # upstream publishes no versioned tag`

**Always write a tag.** A bare `image: example/app` silently means `:latest` and hides
the choice from review.

**This order binds new entries and any entry you edit — it is not applied
retroactively.** Most entries already in the catalog sit on `:latest` without the
annotation. They are grandfathered, and there is no sweep. They converge as apps are
re-tested: when you re-test an app, bring its `image:` line up to this order, and add
the annotation if it stays on `:latest`.

Prefer an image published by the upstream project itself — its own `ghcr.io`,
`docker.io` or `quay.io` namespace, or a Docker Official Image — over a third-party
rebuild. Where only a third-party image exists (`ghcr.io/muchobien/pocketbase`,
`lscr.io/linuxserver/*`), that is fine — record it as a top-level `publisher:` line in
`metadata.yaml`:

```yaml
publisher: "third-party rebuild — ghcr.io/muchobien (upstream publishes no image)"
```

Keep it top level. `catalog/test/src/test-app.ts` rebuilds the `images:` and
`test_results:` blocks from scratch and rewrites the file through a YAML round-trip.
A per-image field or a YAML comment does not survive the next
`bun run src/test-app.ts <app>`. Top-level keys do.

`test_env:` and `test_storage:` supply the values and directories the harness
provides as operator — see [`catalog/test/README.md`](test/README.md).

**Do not pin by `@sha256` digest.** A digest freezes an app at the moment its entry
landed, and this catalog has no mechanism to re-pin. Bumping an image is not a one-line
edit: `metadata.yaml` records `images[].size_mb` and `test_results.last_tested`, so a
bump means re-running the app locally and re-measuring. `size_mb` is the compressed
download size from the registry manifest for the recorded platform. It does not depend
on the local Docker setup, so a change means the image changed. A digest nobody
refreshes is a permanently unpatched image — worse than following upstream.

Rung 2 freezes an app the same way, which is exactly why it ranks below rung 1 and
applies only where upstream maintains no channel to follow. A digest freezes every
entry, including the ones upstream still patches.

### What CI checks

The `Catalog` job runs `catalog/test`'s `validate-catalog` script over every
`catalog/{apps,drafts}/*/Launchfile` — static analysis only, nothing is pulled or run.

| Check                                                  | Severity  | Scope                             |
|--------------------------------------------------------|-----------|-----------------------------------|
| Parses against the SDK's schema (`sdk/src/schema.ts`)  | **error** | Every catalog Launchfile          |
| `image:` carries a tag — a bare reference is rejected  | **error** | Every catalog Launchfile          |
| `image:` pins by `@sha256` digest — rejected           | **error** | Every catalog Launchfile          |
| `:latest` with no trailing `#` rationale comment       | warning   | Launchfiles your PR adds or edits |
| `image:` disagrees with a tag `metadata.yaml` measured | warning   | Launchfiles your PR adds or edits |
| Unknown top-level key in `metadata.yaml`               | warning   | Entries your PR adds or edits     |

The warnings are scoped to what you touch because the grandfather clause above is
real: the entries already on `:latest` are not a backlog this job reopens on every
run. Run the same checks locally with `cd catalog/test && bun run validate-catalog`.

## Updating an Existing App

If an app's configuration changes (new env vars, different ports, etc.), update the Launchfile and note what changed in the PR description. Regenerate `providers/aws/CONFORMANCE.md` the same way as for a new app.

## Reporting Gaps

If the Launchfile format can't fully express an app's requirements, document the gap in your PR and we'll track it in [GAPS.md](GAPS.md).
