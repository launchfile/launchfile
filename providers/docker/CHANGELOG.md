# @launchfile/docker

## 0.16.0

### Minor Changes

- [#674](https://github.com/launchfile/launchfile/pull/674) [`b2eb718`](https://github.com/launchfile/launchfile/commit/b2eb718ad54de5077701576a705462b74f22fae1) Thanks [@launchfile-steward](https://github.com/apps/launchfile-steward)! - A declared primary whose component is refused resolves the empty `$app.*` address whatever refused it (D-72, D-76, [#588](https://github.com/launchfile/launchfile/issues/588)). One refusal set (`refusedComponents`, exported) is decided before `$app.*` from the publication context, the supplied resources and the certificate plan; the compose generator applies it per component, and `planBootstraps` and `planReleases` compute it from the same inputs (they now accept `resources`). Before, only a `requires:` `https-origin` entry whose scheme check failed emptied the address, so a primary refused for a host capability, a certificate, an unprovisionable type, an object-store bucket name no S3 server accepts (D-64, [#761](https://github.com/launchfile/launchfile/issues/761)) or an uncovered use handed surviving siblings the supplied URL — an origin nothing answers at. A component with no `image` or `build` that also meets a refusal cause is now refused rather than skipped (D-76 rule 4). `declaredPrimaryEndpoint` now takes the refusal set in place of `appUrl`. `bootstrap` and `release` now pass the active certificate bindings to `$app.*` resolution, as `up` does, so `$app.scheme`, `$app.url` and `$app.tls` agree on all three verbs (D-63 rule 2). With a host capability grant policy (`hostCapabilities`), the set reads the policy's answers: a required capability it refuses, or a grant that cannot apply, empties a refused primary's `$app.*`, and a granted one refuses nothing; `planBootstraps` and `planReleases` accept the same policy.

- [#755](https://github.com/launchfile/launchfile/pull/755) [`5f6375a`](https://github.com/launchfile/launchfile/commit/5f6375a7b835fcd4556fe6e664d4cebf5ed36449) Thanks [@launchfile-steward](https://github.com/apps/launchfile-steward)! - `ComposeOpts.resourcePorts` runs a provisioned `postgres`, `mysql` or `mariadb` on a container port other than the engine default ([#568](https://github.com/launchfile/launchfile/issues/568)). The engine listens on the chosen port, its healthcheck probes that port, and the `port` and `url` properties publish it, so a run on a non-default port fails an entry that ignores `$port`. Each value must be an integer from 1 to 65535; anything else throws `InvalidResourcePortError`. Without the option the generated compose file is unchanged.

### Patch Changes

- Updated dependencies [[`41983de`](https://github.com/launchfile/launchfile/commit/41983de0d5cbd606f6585769d763a9aa550df426)]:
  - @launchfile/sdk@0.16.0

## 0.15.0

### Minor Changes

- [#703](https://github.com/launchfile/launchfile/pull/703) [`a301faf`](https://github.com/launchfile/launchfile/commit/a301faf38151e7505952277a00c79949ade6d5d8) Thanks [@launchfile-steward](https://github.com/apps/launchfile-steward)! - `launchfile up --native --detach` and `launchfile dev --detach` now return once the app has started ([#597](https://github.com/launchfile/launchfile/issues/597)). The processes keep running in the background with their pids recorded, and `launchfile down` stops them from any shell. Without `--detach` the native provider stays in the foreground as before. `DockerUpOpts.detach` is removed: the Docker provider never read it, because it always runs `docker compose up -d`. `launchfile --help` now lists `--detach`, `--quiet`, `--no-color` and `--schema-path`, and a test fails when a declared flag is missing from it.

- [#774](https://github.com/launchfile/launchfile/pull/774) [`8c6fac5`](https://github.com/launchfile/launchfile/commit/8c6fac5d4542cdd9d6878d53b1643a6800bd07be) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - Let a caller grant host capabilities through a policy (D-44, PROVIDERS.md §11).
  
  `launchToCompose` takes a new `hostCapabilities` option: a policy that answers one request per capability entry (`requires` entries, each key of the legacy `host:` block, and `supports` entries). It returns either a reason to refuse, or the compose service fields that grant the entry (`cap_add`, `cap_drop`, `security_opt`, `sysctls`, `devices`, `volumes`, `user`, `read_only`, `tmpfs`, `pids_limit`, `mem_limit`, `cpus`, `network_mode`, `privileged`) plus the properties the entry's `set_env` reads. A grant lands on that component's service only, never implies `--privileged`, and is reported as a `granted:` line beside the `refused:` lines. A grant is refused with a reason when it would make the compose file invalid (a named volume, or a second mount on a container path the service already mounts), or when it omits a property its entry's `set_env` reads. A `network_mode` grant takes the service off the project network.
  
  Passing a policy is the caller's statement that the operator consented (SPEC.md § Host capabilities require user consent). `launchfile up` passes none.
  
  Without a policy, two things change. A component whose legacy `host:` block sets `filesystem: read-only` or `filesystem: read-write` is now refused like the block's other keys, as PROVIDERS.md §11 requires; it was previously deployed. A legacy `docker: optional` is now noted as an ungranted optional capability, as its migrated `supports` entry is; it was previously silent. Every other refusal and note reads exactly as before.

- [#609](https://github.com/launchfile/launchfile/pull/609) [`d4924b2`](https://github.com/launchfile/launchfile/commit/d4924b2c777a830b91697fe5f20e064c5e28cd68) Thanks [@launchfile-steward](https://github.com/apps/launchfile-steward)! - **Breaking:** `@launchfile/docker`, `@launchfile/macos-dev` and `launchfile` now declare an `exports` map that exposes only the package root. Deep imports such as `@launchfile/macos-dev/dist/provider.js` no longer resolve and fail with `ERR_PACKAGE_PATH_NOT_EXPORTED`. Import from the package root instead: `import { ... } from "@launchfile/macos-dev"`. If you need something that the root does not export, open an issue asking for it to be made public. The map offers only the `import` condition, so load these packages with `import`, not CommonJS `require()`.

- [#665](https://github.com/launchfile/launchfile/pull/665) [`2aa8017`](https://github.com/launchfile/launchfile/commit/2aa8017966832aa0f1e4ecd603349fa67089ea1f) Thanks [@launchfile-steward](https://github.com/apps/launchfile-steward)! - An unsupplied `required:` variable now refuses the launch with a `LaunchError` ([#242](https://github.com/launchfile/launchfile/issues/242), D-52). The refusal carries a failure record in phase `resolve` whose `unsupplied[]` names each blocking component and variable — names only, never a value — so `launchfile diagnose` reports the refusal instead of an older, unrelated failure. The message and the exit code are unchanged. Every value the operator channel supplies for a required variable is registered with the redactor as it arrives, `sensitive: true` or not, so a captured failure cannot carry it (D-18). Breaking: `UnsuppliedRequiredEnvError`'s constructor now takes a second argument, `record: PhaseContext`, the key, slug, app and env names the failure record is filed under.

### Patch Changes

- [#705](https://github.com/launchfile/launchfile/pull/705) [`cc139aa`](https://github.com/launchfile/launchfile/commit/cc139aae47cd970cc6f394ea689c61499a6b0326) Thanks [@launchfile-steward](https://github.com/apps/launchfile-steward)! - A URL source is no longer stored with its credentials. `@launchfile/sdk` adds `canonicalSourceUrl(url)`, which removes userinfo and credential query parameters (`CREDENTIAL_QUERY_KEYS`: `token`, `access_token`, `private_token`, `auth`, `key`, `password`, `secret`, `sig`, `signature` and others, matched case-insensitively) and keeps the scheme, host, port, path, other query parameters and the `#<ref>` fragment.
  
  The docker provider records `sourceUrl` in this form and the D-55 foreign-source guard compares canonical forms, so the same source fetched with a rotated token is no longer refused. A state file holding a raw URL still matches and is rewritten on the next `up`. The CLI keys a URL deployment in `index.json` by the canonical form, and lookups match older rows that hold the raw URL.
  
  Behavior change: `loadDockerSource` and `DockerUpResult.sourceUrl` now return the canonical form, never the credential-bearing URL. A caller that used the stored `sourceUrl` to fetch again must supply the credential itself.

- [#777](https://github.com/launchfile/launchfile/pull/777) [`1e11670`](https://github.com/launchfile/launchfile/commit/1e11670e36adc0abcd4f9960a9e7f1383e00c11f) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - The Docker provider now escapes every `$` it writes into the compose file from Launchfile text, so `docker compose` no longer fills a `$VAR` from the environment of the shell that runs it.
  
  - `commands.start` and `health.command`: a `$VAR` or `${VAR:-default}` now reaches the container's shell as written. It no longer takes the host's value. An author's `$$VAR` still reaches the shell as `$VAR`, so files that already use `$$` behave as before.
  - `env` and `set_env` values, and operator-supplied values for `required:` variables: a `$` left after resolution, such as the `$` from a `$$` escape or a `$` inside a password, now reaches the container as a literal `$`.
  - The elasticsearch backing service's healthcheck now reads the container's `ELASTIC_PASSWORD`. Before, compose replaced it with the host's value, or with an empty string when the host had none, so the check sent the wrong password.
  
  Orchestrators that escape `$` to `$$` in the compose file this provider writes, or in values they hand it for `start`, `health.command` or `env`, must stop doing so. Otherwise the escapes double up and the container receives `$$`.

- [#619](https://github.com/launchfile/launchfile/pull/619) [`6f10a03`](https://github.com/launchfile/launchfile/commit/6f10a03358ddcd049a29b2c1318d595a88c4128e) Thanks [@launchfile-steward](https://github.com/apps/launchfile-steward)! - `up --dry-run` with a component selector names the start-set instead of previewing every component as if it would start ([#403](https://github.com/launchfile/launchfile/issues/403), D-41).
  
  The printed YAML stays the whole project — `down` and `logs` read the persisted compose file later, so a selector never narrows it — and the header now says `(full project file)` under a selector. Beneath the YAML the dry run prints `Selector:`, `Would start:` (the selected components plus their downward `depends_on` closure, including members that publish no port) and `Not started:`. A dry run's address lines read "would be reachable at" rather than "is running at". Without a selector the header is unchanged.
  
  `summaryLines` takes an optional sixth `verb` argument; `selectionLines` is new.

- [#724](https://github.com/launchfile/launchfile/pull/724) [`ba86c26`](https://github.com/launchfile/launchfile/commit/ba86c26a7b1afe4112a2b966249bef5cb370b150) Thanks [@launchfile-steward](https://github.com/apps/launchfile-steward)! - The Docker provider now honours `health.path` over `health.command` when a `health` block declares both, as SPEC.md requires. It previously used `command` and ignored `path`. Blocks that declare only one field are unchanged.

- [#653](https://github.com/launchfile/launchfile/pull/653) [`11efd8d`](https://github.com/launchfile/launchfile/commit/11efd8dd1fb8bfd429c8a829642bc1e6c45cc913) Thanks [@launchfile-steward](https://github.com/apps/launchfile-steward)! - `httpsOriginSatisfied` and `REFUSED_PRIMARY_ADDRESS` now come from `@launchfile/sdk` ([#587](https://github.com/launchfile/launchfile/issues/587)). This provider's `src/app-url.ts` re-exports both unchanged, so its internal imports keep working. Neither name is exported from the `@launchfile/docker` package entry, before or after this change: import them from `@launchfile/sdk`. No behaviour change: the predicate and the address are the same values this provider defined itself.

- [#659](https://github.com/launchfile/launchfile/pull/659) [`f40c3e7`](https://github.com/launchfile/launchfile/commit/f40c3e7b505c6cd0e18946aa9d99b767afad6f1d) Thanks [@launchfile-steward](https://github.com/apps/launchfile-steward)! - A `requires:` `https-origin` entry's declared `uses:` are now graded against the origin's own property map (`{ url }`), the map its wiring reads, instead of a same-keyed `resources` entry the provider ignores ([#589](https://github.com/launchfile/launchfile/issues/589)). The refusal for an uncovered use now gives the same reason the `supports:` mood gives for the same token. Outcome unchanged: `https-origin` registers no uses, so every declared token was already refused.

- [#761](https://github.com/launchfile/launchfile/pull/761) [`f89ef8e`](https://github.com/launchfile/launchfile/commit/f89ef8ebac9d38caf1994202dc61e185d426af9b) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - The `minio` and `s3` backing services now create the bucket their `bucket` property names before the server starts ([#759](https://github.com/launchfile/launchfile/issues/759)). MinIO creates no bucket on its own, so an app that read `$bucket` and used it at once got `NoSuchBucket` until someone created it by hand. A directory under the data path is a bucket, so the service entrypoint runs `mkdir -p /data/<bucket>` and then `minio server /data`; the bucket name is passed as a positional argument, never spliced into the script. `mkdir -p` runs at every start, so a bucket deleted from the volume comes back on the next start; existing `<app>-minio-data` and `<app>-s3-data` volumes are untouched apart from that directory. The bucket is named after the app, and an app name no S3 server accepts as a bucket name — shorter than 3 characters, or ending in a hyphen — now refuses the component before launch (D-64) instead of handing the app a `bucket` it can never use; a resource supplied through the orchestrator channel is not checked, because this provider does not create its bucket.

- [#702](https://github.com/launchfile/launchfile/pull/702) [`e040d83`](https://github.com/launchfile/launchfile/commit/e040d833f4dd72bdbe913f9d47857229381e1020) Thanks [@launchfile-steward](https://github.com/apps/launchfile-steward)! - The `minio` and `s3` backing services now run `pgsty/minio:RELEASE.2026-08-04T00-00-00Z` instead of `minio/minio:latest` ([#585](https://github.com/launchfile/launchfile/issues/585)). MinIO no longer publishes community images, so `minio/minio:latest` no longer resolves and `docker compose up` failed at the pull. `pgsty/minio` is a maintained community fork of MinIO, with the same `MINIO_ROOT_*` environment, `server /data` command and health endpoint. The data path is still `/data`, so existing `<app>-minio-data` and `<app>-s3-data` volumes are mounted unchanged. A volume written by `RELEASE.2025-10-15T17-29-55Z`, the last upstream release, was read by the pinned fork with no migration. Data written by older upstream releases has not been tested: back up those volumes before upgrading. A `version` range on `requires: minio` or `requires: s3` still reports "cannot be checked", because a `RELEASE.<timestamp>` tag names no semver version.

- [#747](https://github.com/launchfile/launchfile/pull/747) [`c075a6a`](https://github.com/launchfile/launchfile/commit/c075a6a7000e091e1415765455dfd4ba54cf3454) Thanks [@launchfile-steward](https://github.com/apps/launchfile-steward)! - `state.json` and the generated compose file are now written through `writePrivateFile`, which tightens the open handle to `0o600` before writing ([#683](https://github.com/launchfile/launchfile/issues/683), CWE-276). `writeFile`'s `mode` option applies only when it creates the file, so a file left at `0o644` by an earlier version kept that mode on every save. Both files sit in a `0o700` state directory, so this is defense in depth.

- [#590](https://github.com/launchfile/launchfile/pull/590) [`472b3a0`](https://github.com/launchfile/launchfile/commit/472b3a01e2e39e5a46b739581064fbdbf88d400e) Thanks [@launchfile-steward](https://github.com/apps/launchfile-steward)! - Default a component that declares `schedule:` and no `restart:` to `restart: "no"` instead of `unless-stopped`. Compose re-runs a service's command on every clean exit under `unless-stopped`, so a one-shot job body (`start: "node scripts/sync.js"`) executed its work again on each restart-backoff cycle while the project reported as healthy. An explicit `restart:` still wins, and a component without `schedule:` or `restart:` still gets `unless-stopped`, with byte-identical compose output. Any `restart` that resolves to `no` is now emitted quoted (`restart: "no"`), including an author's explicit value, so a YAML 1.1 loader reads it as the string, not boolean `false`. The D-51 launch-time warning now names the restart policy, but only when the provider chose it.
  
  The `launchfile up` health gate now polls with `docker compose ps --all` and passes a service whose `restart` resolves to `no` or `on-failure` once it has exited 0, instead of waiting out the 120s budget for a job that already finished. Such a service does not pass on a non-zero exit: the gate keeps polling and names it when the budget runs out. A `restart: "no"` component that exits non-zero beside a running sibling therefore now fails `up`, where it used to drop out of the poll unseen. `ComposeResult` gains `mayExit`, the list of those services.

- [#662](https://github.com/launchfile/launchfile/pull/662) [`d0ded2c`](https://github.com/launchfile/launchfile/commit/d0ded2c10b2cadb4d9e188195f40ac39682272de) Thanks [@launchfile-steward](https://github.com/apps/launchfile-steward)! - The provider state directory `~/.launchfile/docker/<slug>/` is set to `0o700` on every `saveState` and `ensureStateDir`, not only when it is first created. `mkdir`'s `mode` applies at creation only, so a directory left by an earlier version or a looser umask stayed world-readable (CWE-276, [#408](https://github.com/launchfile/launchfile/issues/408)).

- [#694](https://github.com/launchfile/launchfile/pull/694) [`e13e0c6`](https://github.com/launchfile/launchfile/commit/e13e0c621a03ac177e790d745eb6643e6310bfb0) Thanks [@launchfile-steward](https://github.com/apps/launchfile-steward)! - A multi-segment resource reference now reads its whole tail as one key, with no last-segment fallback ([#514](https://github.com/launchfile/launchfile/issues/514)). On `requires: postgres` registering `host`, `$postgres.host` is still `pg-host`, but a mistyped `$postgres.deep.host` resolves `""` (so a `:-default` applies) instead of quietly answering with `host`. A registered dotted key still resolves, and an entry that declares `uses` still throws `UnresolvedUseError` on a path its uses cannot answer. On a supplied resource, `@launchfile/docker` now names such a reference in its existing warning: `set_env references postgres.deep.host, which the supplied resource does not provide — resolved to ""`. No catalog Launchfile uses the form.

- [#708](https://github.com/launchfile/launchfile/pull/708) [`1035de8`](https://github.com/launchfile/launchfile/commit/1035de80dca13974eb4bfcb587639056b82596eb) Thanks [@launchfile-steward](https://github.com/apps/launchfile-steward)! - The macOS native provider now captures launch failures, so `launchfile diagnose` answers for `up --native` the way it already did for Docker ([#44](https://github.com/launchfile/launchfile/issues/44), part 2).
  
  A failing native launch throws a `LaunchError` tagged with the D-48 slot it failed in — `prereq`, `resolve`, `parse`, `provision`, `prepare`, `release`, `run` — carrying the redacted command, exit code, output tails, and the component log tails from `.launchfile/logs/`. The CLI persists it and `launchfile diagnose` reads it back from another shell. The `health` record a failed health gate already wrote is now filed under the project-directory key described below, and carries the component log tails too.
  
  **Two failures that previously printed a message and exited now throw instead**: a missing prerequisite and a missing `Launchfile`. Both still print their original message and still exit 1, and they now leave a record. Because they travel through the CLI's top-level handler, stderr gains two more lines: a `Captured. Run launchfile diagnose for the full context.` hint, and an `Error:` restatement of the message. For a missing prerequisite, that restatement collapses the itemized list into one semicolon-joined line.
  
  Records for a native launch are keyed by **project directory**, not by app name. The provider runs one instance per directory and refuses `--name`, so two checkouts of one app are two deployments and keep separate diagnoses. A successful `up` supersedes the record for that directory, and `down --destroy` removes it.
  
  Values a Launchfile declares `sensitive: true` (D-18) and values an operator supplies for a `required:` variable (D-52) are now registered with the native provider's redactor before any command runs. Without that, the first thing this capture would have done is write a plaintext credential to disk (CWE-532).
  
  `@launchfile/sdk` exports `sourceErrorKey`, the single derivation of a record key from a source string — the provider that writes a record and the CLI that later reads or clears it now share one implementation. `@launchfile/docker` keeps identical behaviour; its `dockerErrorKey` delegates to the shared helper.

- [#712](https://github.com/launchfile/launchfile/pull/712) [`9b60298`](https://github.com/launchfile/launchfile/commit/9b602981c8dcc9a6af516e6c89023cbdfc4194d3) Thanks [@launchfile-steward](https://github.com/apps/launchfile-steward)! - `redactSecrets` masks the values in a URL fragment ([#628](https://github.com/launchfile/launchfile/issues/628), D-18, D-71), with the same rule as a query string: `https://host/cb#access_token=abc&state=xyz` prints as `#access_token=[REDACTED]&state=[REDACTED]`. A fragment with no `=` — a D-43 baseline ref such as `#develop` or `#<sha>` — is unchanged, and so is a `#` outside a URL (a shell comment, a CSS colour). The scan stays linear.

- [#632](https://github.com/launchfile/launchfile/pull/632) [`bc1c4f1`](https://github.com/launchfile/launchfile/commit/bc1c4f1faec25ff61c3d96cd7c0d626cd1c8d3fa) Thanks [@launchfile-steward](https://github.com/apps/launchfile-steward)! - `redactSecrets` masks two more ways a URL carries a credential ([#575](https://github.com/launchfile/launchfile/issues/575), D-18). A userinfo with no password — `https://<token>@host` — is masked whole, and every value in a URL's query string is masked with its name kept, so `?token=abc&v=2` prints as `?token=[REDACTED]&v=[REDACTED]`. Parameters without `=` and scp-style `git@host:a/b` remotes are unchanged. Both patterns keep the bounded, linear-time scan. The docker provider's foreign-source refusal and dry-run warning mask the recorded and current source URLs; the raw URL the D-55 comparison and the state file use is not changed.

- [#701](https://github.com/launchfile/launchfile/pull/701) [`dca274b`](https://github.com/launchfile/launchfile/commit/dca274b2de2d359aad3d785f82296783c59a1dd1) Thanks [@launchfile-steward](https://github.com/apps/launchfile-steward)! - Report a `requires[].version` range a provider cannot show is met, in every reference provider ([#404](https://github.com/launchfile/launchfile/issues/404), D-74). `@launchfile/sdk` exports `checkVersionRange(declared, provided)`, the one range comparison all three providers use: it classifies a declared node-semver range against the version or version family a provider runs as `satisfied`, `unsatisfied`, `undecidable`, `unknown` or `invalid`. `semver` moves from `@launchfile/docker` to `@launchfile/sdk`.
  
  `@launchfile/docker` now calls the shared comparison. Its warnings are unchanged.
  
  `@launchfile/macos-dev` read no `requires[].version` at all. Each resource provisioner now returns `warnings`, and `up` prints them. Postgres, MySQL/MariaDB and Redis ask the running server for its version and compare the range with it; a satisfied range is silent. A `mariadb` range is compared only against a MariaDB server. A `sqlite` range always warns, because the provider creates the file and supplies no SQLite library.
  
  `@launchfile/aws` built `engine_version` by deleting every non-digit from the range, and fell back to `"16"` when nothing was left: `>=9.6` became an exact `9.6`, `^7.0` became `7.0`, `20.x` became `20.`. It now passes a bare dotted version of one to three parts (`16`, `16.4`, `8.0.35`) through unchanged as `engine_version`, emits no `engine_version` for any other range, and records a `requires:<name>.version` workaround gap. This covers postgres, mysql and mariadb. ElastiCache redis ranges are compared with the Redis 7 family its `default.redis7` parameter group fixes. `catalog/apps/hedgedoc` (`>=9.6`) no longer gets a pin to the retired RDS PostgreSQL 9.6. Instead it records the gap in `CONFORMANCE.md`.

- [#633](https://github.com/launchfile/launchfile/pull/633) [`4143948`](https://github.com/launchfile/launchfile/commit/414394866633a2c6f7f829d9ea4c8e460732fe5c) Thanks [@launchfile-steward](https://github.com/apps/launchfile-steward)! - Move the three D-65 conformance rules every provider must agree on — `allocateDbIndexes` (which numbered redis database each `db` use key gets), `namedDatabase` (what a named `database` use's database is called) and `withDatabasePath` (the URL that selects it) — plus the `DbIndexes` type into `@launchfile/sdk`, exported beside the use-key helpers. `@launchfile/docker` and `@launchfile/macos-dev` drop their identical copies and call the SDK's. No emitted value changes: compose files, env files and state records come out the same.
- Updated dependencies [[`cc139aa`](https://github.com/launchfile/launchfile/commit/cc139aae47cd970cc6f394ea689c61499a6b0326), [`2aa8017`](https://github.com/launchfile/launchfile/commit/2aa8017966832aa0f1e4ecd603349fa67089ea1f), [`6c27a10`](https://github.com/launchfile/launchfile/commit/6c27a108527fc46156805493c4986ec3fa04d631), [`e13e0c6`](https://github.com/launchfile/launchfile/commit/e13e0c621a03ac177e790d745eb6643e6310bfb0), [`891688d`](https://github.com/launchfile/launchfile/commit/891688d91926851403994b0c35c4237709bb2662), [`1035de8`](https://github.com/launchfile/launchfile/commit/1035de80dca13974eb4bfcb587639056b82596eb), [`dca274b`](https://github.com/launchfile/launchfile/commit/dca274b2de2d359aad3d785f82296783c59a1dd1), [`420eca8`](https://github.com/launchfile/launchfile/commit/420eca84b4294623fcf33f477b8ace9ee2733dd5), [`10e7262`](https://github.com/launchfile/launchfile/commit/10e7262cf254816e233e5fde1f1f0bab9c47b2c4), [`11efd8d`](https://github.com/launchfile/launchfile/commit/11efd8dd1fb8bfd429c8a829642bc1e6c45cc913), [`4143948`](https://github.com/launchfile/launchfile/commit/414394866633a2c6f7f829d9ea4c8e460732fe5c)]:
  - @launchfile/sdk@0.15.0

## 0.14.0

### Patch Changes

- Updated dependencies [[`6ec891b`](https://github.com/launchfile/launchfile/commit/6ec891bdfea097e436eb4c68f7dfe0d491830c22), [`3632d48`](https://github.com/launchfile/launchfile/commit/3632d48ba09532cdf11908dbb23103c5a2a07a57), [`91ca1a8`](https://github.com/launchfile/launchfile/commit/91ca1a84acfcfca20bcd4ba0c73e6fd5492b7692), [`dff6745`](https://github.com/launchfile/launchfile/commit/dff67458457392e6d9b6ab15a2651ebbc2dbb412), [`2c7d895`](https://github.com/launchfile/launchfile/commit/2c7d895ea3033f77857b8458c0d095a111787f5e)]:
  - @launchfile/sdk@0.14.0

## 0.13.0

### Patch Changes

- [#591](https://github.com/launchfile/launchfile/pull/591) [`c4a8761`](https://github.com/launchfile/launchfile/commit/c4a87617d0b80764afbe6815df1e5552263f24c3) Thanks [@launchfile-steward](https://github.com/apps/launchfile-steward)! - Redact `BootstrapResult.command` before returning it. Both providers echoed the bootstrap command through `redactSecrets` and then returned the same string unscrubbed on a public export, so a resolved `$secrets.*` value or resource password reached any consumer that printed or serialized a bootstrap result. The field now carries the redacted form on both the executed and the unrunnable path; the command the shell actually runs is unchanged, and `captures` is untouched.

- [#560](https://github.com/launchfile/launchfile/pull/560) [`3418a57`](https://github.com/launchfile/launchfile/commit/3418a57d7fffd5a6a90b94f064795dae34913c72) Thanks [@launchfile-steward](https://github.com/apps/launchfile-steward)! - Start ClickHouse with a generated password ([#246](https://github.com/launchfile/launchfile/issues/246)).
  
  The `clickhouse` factory now mints a password under the `clickhouse` key in `resourcePasswords`, the same way the other credentialed backing services do. It sets `CLICKHOUSE_USER=default` and `CLICKHOUSE_PASSWORD` on the server, and reports `password` and a `url` of the form `http://default:<url-encoded password>@<host>:8123`. The image writes these into `users.d` on every start, so an existing ClickHouse volume picks up the password when its container is recreated.
  
  A Launchfile that connects to ClickHouse must now pass the credentials: bind `$user`/`$password`, or use `$url`, which carries them.

- [#524](https://github.com/launchfile/launchfile/pull/524) [`45fba1a`](https://github.com/launchfile/launchfile/commit/45fba1ab9bb618f8336d7cf11107adef735c8ad6) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - `up` and `status` print the supplied publication URL for the primary endpoint ([#386](https://github.com/launchfile/launchfile/issues/386), D-58).
  
  With an `appUrl` set — on this run or recorded by an earlier one — the "is running at" summary and the `status` "Access URLs" list show that URL on the primary endpoint's key, as stored — the same string `$app.url` resolves to. The URL shows when the primary's effective listener is `http` or `https`, or when a declared `https-origin` names it — that entry's `url` is the `https` origin for `ws` and `grpc` listeners too (D-60 rule 4). Any other primary keeps its own form — an `http`/`https` URL asserts nothing about a `tcp` or `udp` listener, or an undeclared `ws`/`grpc` one. Every other key keeps this provider's own `localhost` address (D-58 rule 4). With no URL supplied, output is unchanged.
  
  `DockerState` gains `primaryEndpoint`, the `ports` key `$app.*` reads when the URL prints on it, recorded at `up` so `status` can place the URL without re-deriving the primary from a Launchfile it never loads. `endpointAddress` takes an optional `appUrl` third argument; `summaryLines` an optional fifth `publication` argument; `statusLines` and `printedPrimaryEndpoint` are new. State files without the field load as before.

- [#563](https://github.com/launchfile/launchfile/pull/563) [`c27dfb9`](https://github.com/launchfile/launchfile/commit/c27dfb9f2be782e1116323816562ce71a86cd251) Thanks [@launchfile-steward](https://github.com/apps/launchfile-steward)! - Leave a `supports:` entry of type `https-origin` unfulfilled when it declares a use the supplied origin does not cover, instead of aborting generation ([#536](https://github.com/launchfile/launchfile/issues/536), D-65 rule 4).
  
  The component deploys, the entry's `set_env` bindings are omitted, and a warning names each uncovered use token. A `requires:` entry with the same shortfall still refuses its component (D-64). Output is byte-identical for every Launchfile whose `https-origin` entries declare no `uses:`.

- [#345](https://github.com/launchfile/launchfile/pull/345) [`95df039`](https://github.com/launchfile/launchfile/commit/95df0392bdf474842cca95e6d9715c13a21e7c64) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - Bound the repetitions in the ANSI-stripping and credential-URL patterns, so a long log line can no longer stall the provider that is reading it (CWE-1333).
  
  Two shapes were quadratic. `stripAnsi` in both providers' `bootstrap.ts` carried `\x1b\][^\x07]*\x07`: every `ESC ]` in captured stdout rescanned the whole remainder for a BEL a hostile log never supplies — 40 000 `ESC ]` pairs took 366 ms through `extractCaptures`. `CREDENTIAL_URL` in `@launchfile/macos-dev`'s redactor left the scheme repetition unbounded, so a long run of scheme-legal characters that never reaches `://` rescanned from every offset — 80 000 characters took 895 ms through `redactSecrets`. Both measured under Bun 1.4.0 on an Apple-silicon Mac; bounded, each takes under 1 ms. `@launchfile/docker`'s redactor was already bounded.
  
  The ANSI pattern now also ends an OSC string at ST (`ESC \`) as ECMA-48 requires, not only at BEL. The unbounded class ran past an ST into the next OSC, so an OSC 8 hyperlink lost its link text — and a `commands.*.capture` pattern looking for the URL in that text captured a string with escape bytes still in it. It now captures the URL.
  
  The CSI parameter bound is 64 rather than 32. One SGR that sets a truecolor foreground and background together — `ESC [ 38;2;255;255;255;48;2;240;240;240 m` — carries 33 parameter bytes, and a sequence past the bound is not stripped at all. `@launchfile/sdk` carries the same pattern and takes the same bound, so all three copies stay identical.
  
  The scheme bound excludes no URL: the pattern is unanchored, so against a scheme longer than the bound the match simply starts further into it and the password still redacts.

- [#559](https://github.com/launchfile/launchfile/pull/559) [`2e8a8ab`](https://github.com/launchfile/launchfile/commit/2e8a8ab8018fb21c10cd882ab4f59688d0bd9626) Thanks [@launchfile-steward](https://github.com/apps/launchfile-steward)! - Resolve `$app.*` to the empty address when the component that declares the app's `https-origin` entry is refused ([#494](https://github.com/launchfile/launchfile/issues/494), D-72).
  
  The entry still names the primary after its component is refused (D-60 rule 3), and the primary has no address: `$app.url`, `host`, `port`, `authority` and `scheme` resolve `""` and `tls` resolves `false` — never `http://localhost:<port>` for a service this provider does not generate, and never the supplied URL that failed to satisfy the entry. `$app.endpoints.<primary>.*` reads the same value from the same derivation (D-63 rule 2), and the compose environment, `bootstrap` and `release` agree. Surviving siblings keep their own addresses; `$app.name` is unchanged.
  
  `computeAppContext` and `computeAppProperties` change value in that one case only. Output is byte-identical for every Launchfile whose declaring component launches.

- [#554](https://github.com/launchfile/launchfile/pull/554) [`a2c4b18`](https://github.com/launchfile/launchfile/commit/a2c4b1882d97b3ddbc442d180fcc6e69512a585f) Thanks [@launchfile-steward](https://github.com/apps/launchfile-steward)! - `resolveSource` no longer echoes credentials from a Launchfile URL. When fetching `https://user:token@host/…` fails, the error names the URL with the password shown as `[REDACTED]`. This covers a non-OK response and a rejected fetch, including Node's own "URL includes credentials" error. The `url` returned on success is unchanged.
- Updated dependencies [[`95df039`](https://github.com/launchfile/launchfile/commit/95df0392bdf474842cca95e6d9715c13a21e7c64)]:
  - @launchfile/sdk@0.13.0

## 0.12.0

### Minor Changes

- [#549](https://github.com/launchfile/launchfile/pull/549) [`036fac1`](https://github.com/launchfile/launchfile/commit/036fac13ecd17b56982710ce15d74ad6c6569bbe) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - Launch a component whose `provides` entry declares `at:`, and report the names it answers at ([#547](https://github.com/launchfile/launchfile/issues/547), D-68 rule 5).
  
  A provider sets up the names a published entry declares — routed to the entry's listener with the requested `Host`, resolved in DNS, certified where it terminates TLS — or reports each one it did not set up; a silent launch is non-conformant. This provider publishes the listener's port with nothing in front that routes by host name, so every request that reaches the port reaches the listener with its `Host` intact and only name resolution is left to the operator. It generates the component exactly as it would without `at:` and adds one warning per declaring entry: the entry, the names under the app host (`dash.localhost`, `*.localhost`), the published address requests arrive at (`localhost:18080`), and the operator's options — map the name with a hosts file or DNS, or use a provider that routes host names.
  
  Under a supplied publication URL (`ComposeOpts.appUrl`) the component still launches. The report names the hosts under the supplied host and says that whatever routes that URL must send each name to this endpoint with its `Host` intact. It arrives in the returned `warnings`, so an orchestrator can act on it.
  
  Output is byte-identical for every Launchfile that declares no `at:`.

### Patch Changes

- Updated dependencies [[`036fac1`](https://github.com/launchfile/launchfile/commit/036fac13ecd17b56982710ce15d74ad6c6569bbe)]:
  - @launchfile/sdk@0.12.0

## 0.11.0

### Minor Changes

- [#400](https://github.com/launchfile/launchfile/pull/400) [`abf6852`](https://github.com/launchfile/launchfile/commit/abf68525f653f9fd4f369e35661de5d452b857aa) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - Make the documented `$components.<component>.<endpoint>.<property>` form resolve, and stop an unknown endpoint name resolving to the wrong port.
  
  SPEC.md has listed the four-segment named-endpoint form since D-6 gave `provides` entries a `name`, but no provider registered anything under those names — every provider built one flat `{url, host, port}` record per component from `provides[0]`. The reference did not merely fail: `resolveComponentPath` missed the `<endpoint>.<property>` key and fell back to the last path segment alone, so `$components.web.https.port` answered with the *first* endpoint's port. A sibling wired itself to a live, plausible, wrong port with nothing reported.
  
  - `@launchfile/sdk`: the `components.*` lookup no longer falls back to the last path segment — an endpoint name nobody registered resolves to the empty string (L-4), or to a `${...:-default}`. New `endpointProperties(provides, host)` export builds the flat `<endpoint>.host` / `.port` / `.protocol` (and `.url` when the protocol names a URL scheme) keys a provider registers — from the effective listener when it is handed the active certificate set (D-61); three-segment references such as `$components.backend.url` are unchanged.
  - `@launchfile/docker`, `@launchfile/aws`: register those keys for every declared endpoint at the sibling's in-network address, independent of D-27 publication — `exposed` governs the host boundary, not visibility between siblings. On docker, `<endpoint>.protocol` and `<endpoint>.url` read the effective listener (D-61): an endpoint whose certificate binding is active says `https`, as `$components.<name>.url` already does.
  - `@launchfile/macos-dev`: `buildResolverContext` takes the declared components as an optional seventh argument (after the `$app.endpoints` map and the declared uses) and registers the same keys. This provider allocates one host port per component; when the allocator has moved a component off every port it declares, no declared endpoint can be named at that port, so the component registers its primary keys only.

### Patch Changes

- [#498](https://github.com/launchfile/launchfile/pull/498) [`02e2921`](https://github.com/launchfile/launchfile/commit/02e29217bffd0ee4b1e81781678263d85bfcf41a) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - Check the docker provider's `state.json` at the load boundary instead of casting it, and read the `launchfileHash` it records. A hand-edited state file that lost its `ports` key used to load without complaint and then crash `launchfile status` and `launchfile list` with a TypeError naming neither the file nor the key; `loadState` now checks every field, drops only the malformed ones with a warning naming the state file and the key, defaults `ports` to empty, and keeps unknown keys so a field written by a newer provider version survives a round trip. `up` recompares the recorded Launchfile hash and warns when the file was edited in place — the source guard cannot see that — then continues, so the edit-then-redeploy cycle is unchanged.
- Updated dependencies [[`abf6852`](https://github.com/launchfile/launchfile/commit/abf68525f653f9fd4f369e35661de5d452b857aa)]:
  - @launchfile/sdk@0.11.0

## 0.10.0

### Minor Changes

- [#488](https://github.com/launchfile/launchfile/pull/488) [`ab3e359`](https://github.com/launchfile/launchfile/commit/ab3e359e70f00fe9758855b33cc99506e1736dc2) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - `$app.endpoints.<name>.*` resolves for every named published endpoint, from the one derivation `$app.*` already uses ([#463](https://github.com/launchfile/launchfile/issues/463), D-63).
  
  `computeAppContext(launch, hostPorts, appUrl?, activeCertificates?)` returns `$app.*` and the per-endpoint map together: the primary endpoint is found once, its `publishedAddress()` is `$app.*`, and the same six fields are its `$app.endpoints.<name>` entry, so the two cannot differ. Every other named `exposed: true` endpoint resolves from its own host port and effective listener (D-61 rule 2): an active certificate binding reads `https`; a `tcp`/`udp` endpoint has no origin, so its `url` and `scheme` are `""` and its `tls` is `false` while `host`, `port` and `authority` resolve. The compose generator, `bootstrap` and `release` all read the map, so the three sites agree.
  
  Under a supplied `appUrl` the D-58 rule 4 fence holds: the primary resolves from it and every other named endpoint resolves `""`, with one warning naming each such endpoint the file references. Generated output is unchanged for every Launchfile that references no `$app.endpoints.*` — checked against every tracked catalog file.

- [#349](https://github.com/launchfile/launchfile/pull/349) [`795f96b`](https://github.com/launchfile/launchfile/commit/795f96bcae6d37cfe3157ff6739e5d8630d582ce) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - Warn when postgres `config.extensions` cannot apply. The extensions reach postgres through an init script mounted into `/docker-entrypoint-initdb.d/`, and postgres reads that directory only while it initializes an empty data directory. Since the data directory moved onto the named volume that `launchfile down` preserves, an extension added to a deployment that has already run was never created — the image swapped to `pgvector/pgvector:pg16`, the SQL never ran, and nothing said so until the app's first query failed.
  
  `up` now resolves the volume Compose actually created for that service and, when it exists, warns before starting: it names the service and the declared extensions, states that postgres creates them only at first initialization, and gives both remedies — `launchfile down --destroy` then `launchfile up`, which deletes that service's data, or running the `CREATE EXTENSION` statements by hand, which does not. Detection only: the provider runs no SQL and asks the database nothing, so the warning reports what the provider does, never what the database contains.
  
  `ComposeResult` gains `initOnlyExtensions`, the pure generator's report of which services deliver extensions this way — the same split as `storageBinds`, where the generator names the requirement and the caller checks the host.

- [#511](https://github.com/launchfile/launchfile/pull/511) [`a264017`](https://github.com/launchfile/launchfile/commit/a26401714640f779b4131f4e3b8555b25d728459) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - Refuse a component whose `requires` entry names a type this provider has no factory for, instead of warning and starting it without the resource ([#461](https://github.com/launchfile/launchfile/issues/461), PROVIDERS.md §10 item 5). `launchfile up` on such a file previously printed `Unknown backing service type: <type> — skipped` and launched the component anyway — `catalog/apps/posthog` came up with `KAFKA_HOSTS` unset and reported success. The component is now refused before anything of it is emitted, with a message naming the component, the entry, the type, and both ways out: supply the resource through the provider's supplied-resource channel (D-56), or use a provider that provisions the type. Sibling components still launch. A resource supplied through `ComposeOpts.resources` is checked first and still wins; `supports:` entries are unchanged.
  
  Added a `kafka` backing service (Redpanda `v25.1.12`, one container, no ZooKeeper) exposing `url`, `host` and `port`, so `requires: kafka` provisions a broker gated on its readiness endpoint. `sqlite` remains without a factory and is now refused rather than skipped.

- [#519](https://github.com/launchfile/launchfile/pull/519) [`d2039b2`](https://github.com/launchfile/launchfile/commit/d2039b22ce1ed3fb5fc2fb7f2cb427d3582e4269) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - Cover named repeatable uses ([#516](https://github.com/launchfile/launchfile/issues/516), SPEC.md § Resource uses). Each named redis `db` (`- db: cache`) gets its own numbered database on the per-app instance and registers `db.<name>.url` / `db.<name>.index`; the index allocation is one app-wide rule shared with `@launchfile/macos-dev` — resources in the order their first `db`-declaring entry appears, the bare `db` first within a resource, named `db` uses after it in name order — so the same file yields the same values under both. Each named `database` on postgres, mysql or mariadb is one more database on the provisioned server, `<app database>_<name>`, created by an init script the image reads only while initializing an empty data directory: `up` warns when the volume already exists, the way it does for `config.extensions` (`ComposeResult.initOnlyDatabases`). A name on a use that does not repeat, or a supplied resource whose map lacks a named use's registered keys, refuses the component naming the entry, the token and the name.

- [#515](https://github.com/launchfile/launchfile/pull/515) [`1796de9`](https://github.com/launchfile/launchfile/commit/1796de9ae8d42f920cca6a4326de9e2ed981fe2f) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - Cover a `requires`/`supports` entry's declared `uses` or refuse the component ([#509](https://github.com/launchfile/launchfile/issues/509), SPEC.md § Resource uses, D-56 rule 1). For redis `db` the provider allocates one numbered database per entry on the instance it provisions (index 0 first) and registers `db.url` (`redis://<host>:6379/<index>`) and `db.index`; `pubsub` and `server` are covered by that per-app instance; for postgres, mysql and mariadb `database` registers `database.url` and `database.name`, `server` the instance. A `requires` entry declaring a use this provider cannot cover — a token it does not recognise included — is refused before anything of the component is emitted, with a message naming the component, the entry and the use; a supplied resource (`ComposeOpts.resources`) satisfies such an entry only when its map carries every registered `<use>.<property>` key, and is refused naming the missing keys otherwise. On a `supports` entry the same shortfall leaves the entry unfulfilled with a warning, never refused. A reference to a use the entry does not declare (`$redis.db.url` beside `uses: [pubsub]`) fails generation with `UnresolvedUseError` instead of silently wiring the instance URL. Files that declare no `uses` produce byte-identical output.

### Patch Changes

- [#351](https://github.com/launchfile/launchfile/pull/351) [`6c01af7`](https://github.com/launchfile/launchfile/commit/6c01af72d20d27430ceff8316732b19ea1eed319) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - Fix `launchfile up` reporting `✓ Health check passed` for a container in a crash loop. The health gate decided "this service declares no health check" from an empty `Health` string in `docker compose ps --format json`, but docker reports that same empty string for a service that *does* declare a check whose result is not yet known — which is what a restarting container reports, in windows of roughly 230ms. A 3s poll landing in one of those windows passed the gate, contradicting SPEC.md § Failure semantics ("a component that never becomes healthy fails the invocation").
  
  The provider generates the compose file, so it already knows which services it gave a `healthcheck:` block. `ComposeResult` now carries that fact as `healthchecks` — every emitted compose service name (backing services included) mapped to whether it declares a check — and the gate reads it instead of guessing. A service that declares a check is healthy only when `Health` is `healthy`; a service that declares none is healthy once it is running; a container matching no generated service is never healthy. No grace window and no debounce: unknown means keep waiting, and the 120s budget is unchanged.
  
  The gate names those services in the `docker compose ps` poll. `up -d` leaves the container of a renamed or removed service running as an orphan, and an unscoped poll still reports it under its old service name — a name the gate matches to nothing, so it would wait out the full 120s and then fail naming a component the app no longer has.
  
  An app whose check genuinely passes, and an app declaring no `health:` at all, behave exactly as before.

- [#348](https://github.com/launchfile/launchfile/pull/348) [`f00e67e`](https://github.com/launchfile/launchfile/commit/f00e67ecd203846ab5ac461adb5644c4dfc4f0ea) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - Fix a secret leak in the docker provider's error logging. `logger.ts` configured pino's path-based `redact` but no `serializers.err`, so a caught `Error` logged through `span.logger.error({ err })` on span failure wrote its `message`/`stack` — and any property attached to it, such as `shell.ts`'s `result`/`display` — to stderr and the opt-in NDJSON file with any embedded credential intact (D-18, CWE-532). A new `serializers.err` runs pino's standard error serializer output through the provider's existing `redactSecrets()`, so a credential inside an error's text is masked the same way a `token` field already is. The construction-site scrubs in `shell.ts`/`release.ts` are unchanged — this is a second net for any error site that doesn't build its message through `redactSecrets` first.

- [#405](https://github.com/launchfile/launchfile/pull/405) [`e0087ae`](https://github.com/launchfile/launchfile/commit/e0087ae612d70c075302e10eefb2dc2f23a3a748) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - Report a `requires[].version` constraint the provider cannot meet, instead of dropping it ([#271](https://github.com/launchfile/launchfile/issues/271)). Every backing-service factory pins one image tag — `postgres:16-alpine`, `mysql:8`, `mariadb:11`, `redis:7-alpine`, `mongo:7`, `clickhouse/clickhouse-server:latest` — and no code path read the declared range, so a Launchfile asking for `version: ">=17"` got postgres 16 with no diagnostic. PROVIDERS.md §10 rule 8 requires the gap to be surfaced.
  
  This provider still never selects a version. It compares the declared range against the tag the deployment actually runs — after any `config.extensions` image substitution — and reacts three ways. A tag whose whole version family satisfies the range is honored and stays silent: `>=15` against `postgres:16-alpine` warns nothing, which is what keeps the three shipped catalog entries that declare `version` (hedgedoc, hedgedoc-v2, plausible) quiet. A range the tag can never satisfy warns that it is not satisfied. A range the tag is too coarse to decide (`^16.2` against `16`), a tag with no version (`latest`), and an unparseable range each warn that the constraint could not be checked.
  
  Warnings name the entry by its `name ?? type`, the declared range, and the image this provider runs. They state what the provider does and never predict what the app will do. They go through the existing warning channel, so `up` prints them and the structured log carries them.
  
  `semver` joins the dependencies for the range comparison, matching the version `@launchfile/macos-dev` already uses.

- [#353](https://github.com/launchfile/launchfile/pull/353) [`6e3cf29`](https://github.com/launchfile/launchfile/commit/6e3cf29f15d2b03df1063551b849d770ee6cc7c1) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - Backing-service passwords no longer share a namespace with declared secrets. `state.json` kept both in one `secrets` map: the values for names the Launchfile's top-level `secrets:` block declares, and the passwords this provider mints for the services it starts for `requires:` (`postgres`, `mysql`, `mariadb`, `mongodb`, `elasticsearch`, `minio-access`, `minio-secret`, `s3-access`, `s3-secret`, `rabbitmq`). That map is what `$secrets.<name>` resolves from, and the resolver does not check that a name was declared — so `$secrets.postgres` answered with the database password in any app that requires postgres, whether or not it declared a secret by that name. An app that did declare one collided outright: whichever value was generated first won, and rotating one rotated the "other".
  
  Minted passwords now live in their own `resourcePasswords` state key, and every resolver context — compose generation, `release`, `bootstrap` — is built from the declared names alone. `$secrets.<name>` resolves a declared secret or nothing.
  
  **Existing deployments migrate on the next `up`, and no password is re-minted.** A backing service fixes its password into its data volume at initialization, so each value is *moved* from `secrets` to `resourcePasswords` with its value unchanged, and the service comes back on its existing volume. The moved values keep registering with the redactor, so they stay masked in logs and captured output (D-18).
  
  The one case that keeps a value in both maps is a Launchfile that declares a secret named after a resource type it also requires: the two meanings currently share one value, and separating them would either lock the database out or hand the app a secret it never stored. The migration warns, naming the app and the key, so the declared secret can be rotated deliberately.

- [#354](https://github.com/launchfile/launchfile/pull/354) [`1123da3`](https://github.com/launchfile/launchfile/commit/1123da37959a0fbebca27c112ed6e8ebd8dc0bff) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - macos-dev gains the orchestrator-facing publication channel (D-58)
  
  `launchUp({ appUrl })` supplies the public URL of the app's primary endpoint
  when routing is owned upstream, and `$app.*` resolves from it instead of
  `http://localhost:<port>`. The value is persisted in `.launchfile/state.json`,
  so `env` and `bootstrap` answer with it and a later run that omits the option
  keeps it; supplying a different one replaces it.
  
  `https-origin` (D-60) rides that channel, as it does under `@launchfile/docker`:
  an `https` `appUrl` satisfies a required entry and resolves its `url` to
  `$app.url`; with no URL, or one whose scheme is not `https`, the component is
  refused with the same two reasons docker gives. A declared `https-origin`
  entry also names the app's primary endpoint for `$app.*` (D-60 rule 3).
  
  The SDK now owns D-58's URL contract — `normalizeAppUrl`, `InvalidAppUrlError`,
  `suppliedAppAddress`, and `suppliedAppProperties` — so both providers refuse a
  malformed value with the same message instead of carrying two copies of a spec
  rule. `@launchfile/docker` re-exports the first two and its `publishedAddress`
  derives a supplied URL through `suppliedAppAddress`, so its public API is
  unchanged.
- Updated dependencies [[`ab3e359`](https://github.com/launchfile/launchfile/commit/ab3e359e70f00fe9758855b33cc99506e1736dc2), [`f40e7b6`](https://github.com/launchfile/launchfile/commit/f40e7b68d99f61d777455f0f79e4ab94d2cf1519), [`3587317`](https://github.com/launchfile/launchfile/commit/35873173251a6a8e9f97d5fae592fa7fd998bf7d), [`31dbac2`](https://github.com/launchfile/launchfile/commit/31dbac2a4c58dc50c4d4959facf6ff0b3aefa1e3), [`1123da3`](https://github.com/launchfile/launchfile/commit/1123da37959a0fbebca27c112ed6e8ebd8dc0bff), [`d2039b2`](https://github.com/launchfile/launchfile/commit/d2039b22ce1ed3fb5fc2fb7f2cb427d3582e4269), [`1796de9`](https://github.com/launchfile/launchfile/commit/1796de9ae8d42f920cca6a4326de9e2ed981fe2f), [`39df9db`](https://github.com/launchfile/launchfile/commit/39df9db10c64b7fded71e9afd74c08c7a8614285), [`a399ba3`](https://github.com/launchfile/launchfile/commit/a399ba365a2c7a3fe3b349d43810d3ff329e77c2)]:
  - @launchfile/sdk@0.10.0

## 0.9.0

### Minor Changes

- [#484](https://github.com/launchfile/launchfile/pull/484) [`b5022ae`](https://github.com/launchfile/launchfile/commit/b5022aed608e2ccd65857fb9a045337faeb94830) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - `dockerBootstrap({ reveal })` prints sensitive captures on the operator's explicit request, and every sensitive capture registers with the redactor at extraction ([#464](https://github.com/launchfile/launchfile/issues/464)).
  
  A bootstrap capture declared `sensitive: true` prints masked with a hint naming `launchfile bootstrap --reveal`; `reveal: true` prints the value. Masking is display only: the value is registered with the redactor before any result, failure record, or log line is built — also under `reveal` — so a bootstrap that fails after producing the value no longer carries it raw into the record `launchfile diagnose` prints. Each bootstrap command now leaves one debug log line (component, exit code, captured keys, scrubbed stderr on failure). `release` captures use the same formatter, always masked, and register the same way.

- [#474](https://github.com/launchfile/launchfile/pull/474) [`e74e0b3`](https://github.com/launchfile/launchfile/commit/e74e0b32ef61d854e878bbfec8afd9cd52c2e6a0) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - One derivation of a published endpoint's address ([#473](https://github.com/launchfile/launchfile/issues/473)).
  
  Three places used to mint the address of a host-published endpoint independently, and they had drifted. An entry declaring `protocol: https` with no certificate binding resolved `$app.url` to `http://localhost:<port>` while `status` and `up` printed `https://localhost:<port>` for that same entry — so the app was configured with one origin and the operator was told another. An active certificate binding on a declared-`http` entry drifted the other way.
  
  `publishedAddress(effectiveProtocol, hostPort, appUrl?)` is now the single derivation, exported from the package. It returns the `host`/`port`/`url`/`authority`/`scheme`/`tls` set with the rules already ratified: the scheme is `https` exactly when the listener's **effective** protocol is `https` (D-61 rule 2), `ws` and `grpc` keep the http origin (D-60 rule 4), and a supplied `appUrl` wins outright (D-58 rules 2 and 5). `$app.*`, `endpointAddress`, and the endpoint metadata the compose generator persists all read it, so the primary endpoint's `$app.url` and its printed address are now byte-identical.
  
  The persisted endpoint protocol is the effective one, not the declared one. Output is unchanged for every Launchfile that declares neither `protocol: https` nor `tls:`.

### Patch Changes

- Updated dependencies [[`b5022ae`](https://github.com/launchfile/launchfile/commit/b5022aed608e2ccd65857fb9a045337faeb94830)]:
  - @launchfile/sdk@0.9.0

## 0.8.0

### Minor Changes

- [#468](https://github.com/launchfile/launchfile/pull/468) [`fc92434`](https://github.com/launchfile/launchfile/commit/fc9243433293ac0c2061d25f6c83b352985c023f) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - Activate a certificate binding, or refuse before launch (D-61 rule 5).
  
  Selection is arrival through `ComposeOpts.resources` — the D-56 supplied-resource channel every other optional resource already uses here, keyed by the certificate entry's `name ?? type`. Three states, no fourth:
  
  - **not selected** — the component deploys its declared HTTP baseline, the binding's `set_env` is absent, and the un-granted dependency is noted (D-8);
  - **selected and satisfied** (`cert_file` and `key_file` both supplied) — the binding's `set_env` is written after `env:`, so it wins over a same-named `env:` declaration (PROVIDERS.md §7), and the entry's effective protocol becomes `https`;
  - **selected but unsatisfied**, either property missing — the component is **refused before launch** with a message naming the entry and what is missing. Never a fall back to HTTP.
  
  `$components.<name>.url` and the provider's own `$app.url` now read the **effective** protocol: a sibling of a TLS-active component gets `https://…`. An orchestrator-supplied `appUrl` still wins (D-58 rule 5). Output is byte-identical for every Launchfile that declares no `tls:`.
  
  `key_file` — and every `*_key` / `*_key_file` property name — now registers with the redactor whatever its vocabulary membership. Registering `certificate` moved `key_file` *inside* a vocabulary, which would otherwise have switched its fail-closed redaction off and let private-key paths reach diagnostics (CWE-532). D-56 rule 3 still stands: no path is opened, parsed or probed.

- [#465](https://github.com/launchfile/launchfile/pull/465) [`dc8a759`](https://github.com/launchfile/launchfile/commit/dc8a75968f56be9811d9feda38ceb640e453be9b) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - Satisfy or refuse an `https-origin` entry, and let a declared one fix the app's primary endpoint (D-60).
  
  This provider runs no edge of its own, so the only satisfaction it can offer is an origin the orchestrator already owns, supplied through `ComposeOpts.appUrl` — which for this type IS the supplied-resource channel (D-56), not a second one. With an `https://` value the entry's `url` resolves to it and its `set_env` is wired; with an `http://` one, or none, a `requires:` entry **refuses the component** with a surfaced `refused: …` message naming the entry and the supplied scheme, and a `supports:` entry is left unfulfilled with a note. No branch makes a network request: D-56 rule 3 stands, and the provider does not verify the origin exists.
  
  `computeAppProperties` now resolves `$app.*` from the endpoint an `https-origin` entry names, when the file declares one, instead of from the first published endpoint in declaration order. **Declaration** fixes it, not fulfillment, so `$app.*` does not change value with what the provider can satisfy. `$components.<name>.url` is untouched. Apps that declare no such entry keep the positional answer, byte for byte.
  
  A new export, `declaredPrimaryEndpoint(launch)`, returns that endpoint (component, name, allocation key, container port) or `undefined`.

### Patch Changes

- Updated dependencies [[`fc92434`](https://github.com/launchfile/launchfile/commit/fc9243433293ac0c2061d25f6c83b352985c023f), [`dc8a759`](https://github.com/launchfile/launchfile/commit/dc8a75968f56be9811d9feda38ceb640e453be9b)]:
  - @launchfile/sdk@0.8.0

## 0.7.1

### Patch Changes

- [#328](https://github.com/launchfile/launchfile/pull/328) [`d0774c0`](https://github.com/launchfile/launchfile/commit/d0774c05785c2b09138849ff1c9b55325b94e960) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - Fix a crash at module load when `@launchfile/docker` is imported from a compiled standalone binary. The logger built its destinations with pino's worker-thread transport API, and transport workers resolve their scripts from on-disk `node_modules` at runtime. A consumer built with `bun build --compile` has no `node_modules`, so pino threw before the provider finished loading. The destinations are now built in-process with `pino.multistream`, using `pino-pretty` as a stream and `pino.destination` for the file sink. Output is unchanged: pretty logs to stderr, and NDJSON at mode 0600 under `LAUNCHFILE_LOG_DIR` when that is set. Log records are identical, but pretty-printing and the file write now run on the main thread instead of in a worker thread.

## 0.7.0

### Patch Changes

- [#315](https://github.com/launchfile/launchfile/pull/315) [`78e654d`](https://github.com/launchfile/launchfile/commit/78e654dee040d6eb2e1aa18bb850b219de777996) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - `@launchfile/macos-dev` implements the D-50 operator-supplied storage channel ([#296](https://github.com/launchfile/launchfile/issues/296)), the last of the three surfaces D-50's conformance paragraph named. `provisionStorage` previously `mkdir`ed every declared volume and never read `volume.content`, so a `storage.<name>.content: operator` volume was created empty and the app started against it — the silent success the marker exists to catch.
  
  **`launchfile up --native --storage <volume>=<path>` now works** where it previously exited with "not yet supported". All four D-50 states hold: a supplied path becomes the volume's path, a marked volume with no path fails the launch naming the flag that satisfies it, a supplied path that is absent or unreadable fails the launch and is never created, and an unmarked volume keeps its `.launchfile/storage/<component>/<name>` path byte-for-byte. Because this provider runs processes on the host, the grant is the path injected as `$storage.<name>.path` (D-39) rather than a mount. The refusal lands before state, directories, resources, ports, runtimes or processes exist, so `--dry-run` refuses too. `launchfile env` reports the bound path from provider state, not a `.launchfile/` path the app never read.
  
  **A Launchfile with a `content: operator` volume that ran under the native provider before now fails until its paths are supplied.** That is the point of the change: what those runs produced was an empty directory standing in for the operator's content.
  
  `@launchfile/sdk` gains `indexOperatorStoragePaths` — D-50 rule 1's key rule, previously implemented separately in the docker provider and the catalog harness — along with `UnboundOperatorStorageError`, `MissingOperatorStoragePathError`, `StorageBind` and `UnboundOperatorVolume`, moved from `@launchfile/docker` so one caller-side catch covers every provider that raises them.
  
  `@launchfile/docker` reads both from the SDK instead of defining them. Its public API, refusal messages, warning text and generated compose are unchanged.

- [#316](https://github.com/launchfile/launchfile/pull/316) [`0a94497`](https://github.com/launchfile/launchfile/commit/0a9449773fb5efca4f1c90ea647785de76354beb) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - A backing service's volume is mounted where that service actually stores its data. Every `requires:`-provisioned service was given `<name>-data:/data` regardless of type — correct for redis, minio and s3, wrong for every other type this provider can provision. These images declare their own `VOLUME`, so Docker mounted an anonymous volume at the real data path and the named `<name>-data` volume sat at `/data` holding nothing. `docker compose down` removes the container, and the next `up` builds a new one with a new anonymous volume — so a `requires: postgres` app came back from `up`, `down`, `up` with an empty database, while `down` printed "Data volumes preserved." The paths now used are each image's own declared `VOLUME`: postgres `/var/lib/postgresql/data`, mysql and mariadb `/var/lib/mysql`, mongodb `/data/db`, clickhouse `/var/lib/clickhouse`, rabbitmq `/var/lib/rabbitmq`, elasticsearch `/usr/share/elasticsearch/data` (its image declares none; this is `path.data` under the image's WORKDIR). `memcache` is in-memory and now gets no volume at all instead of an unused one.
  
  **Behavior change:** an app already running a non-redis backing service gets a different compose file, and its containers recreate on the next `up` with the volume mounted at the real data path.
  
  **Data written before this fix is not lost.** Each earlier `up` left it in an anonymous volume that is orphaned, not deleted. Recover it before upgrading. The commands below are the postgres case; every other affected type follows the same three steps — find the dangling volume, mount it into a throwaway container of that service's own image at that type's data path listed above, then dump it with that service's own tool (`mysqldump` for mysql and mariadb, `mongodump` for mongodb, and so on):
  
  ```sh
  docker volume ls -f dangling=true            # find the orphan
  docker run -d --name lf-recover \
    -v <volume-id>:/var/lib/postgresql/data \
    -e POSTGRES_PASSWORD=unused postgres:16-alpine
  docker exec lf-recover pg_dump -U launchfile <app-name> > backup.sql
  docker rm -f lf-recover
  ```
  
  If the deployment declared the `vector` (`pgvector`) or `postgis` extension in `config.extensions`, it ran a dedicated image — `pgvector/pgvector:pg16` or `postgis/postgis:16-3.4` — rather than stock postgres. Use that image in the recovery container, since the data directory belongs to it. Any other extension leaves the service on stock `postgres:16-alpine`, so the command above is already correct as written.
  
  The upgrade itself does not touch the orphaned volume, and neither does `launchfile down --destroy`. That command runs `docker compose down -v --remove-orphans`: `-v` removes the named volumes plus the anonymous volumes attached to the containers being removed, and the orphan is attached to nothing, while `--remove-orphans` removes orphaned containers, not volumes. `docker volume prune` does remove the orphan, because it is dangling — recover it before you prune.
  
  The data path is a required field on each service definition, so a type added later cannot silently inherit a wrong default.
  
  One consequence for postgres: `config.extensions` is applied by an init script that postgres runs only when its data directory is empty. Now that the data directory persists, adding an extension to a deployment that has already run does not apply it. Recreate that service's data volume, or add the extension by hand with `CREATE EXTENSION`.
- Updated dependencies [[`78e654d`](https://github.com/launchfile/launchfile/commit/78e654dee040d6eb2e1aa18bb850b219de777996)]:
  - @launchfile/sdk@0.7.0

## 0.6.0

### Minor Changes

- [#292](https://github.com/launchfile/launchfile/pull/292) [`b6e6e09`](https://github.com/launchfile/launchfile/commit/b6e6e099ecaee591207a7cb5981a3d07ed171875) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - `ComposeOpts.appUrl` / `DockerUpOpts.appUrl`: orchestrator-supplied publication context ([#290](https://github.com/launchfile/launchfile/issues/290)). When routing is owned outside the compose project (reverse proxy, tunnel, edge), the orchestrator can now hand the provider the app's public URL, and `$app.*` — `url`, `host`, `port`, `authority`, `scheme`, `tls` — resolves from it instead of `http://localhost:<hostPort>`, identically across env generation, bootstrap, and release. The value is persisted in state so later verbs and re-runs agree; a different value on a subsequent `up` replaces it and recomputes the derived env, while omitting it preserves what is recorded. A malformed URL (non-http(s) scheme, userinfo, query, fragment, or unparseable) is refused with `InvalidAppUrlError` — never degraded, never a silent localhost fallback. Unset, output is byte-for-byte unchanged. The URL asserts the primary endpoint's public address only.

## 0.5.0

### Minor Changes

- [#293](https://github.com/launchfile/launchfile/pull/293) [`e25c4dc`](https://github.com/launchfile/launchfile/commit/e25c4dcdcd1dc067c897d2e7a446e9b6bf731578) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - `ComposeOpts.resources` lets an orchestrator satisfy a `requires`/`supports` entry with a resource it already owns ([#289](https://github.com/launchfile/launchfile/issues/289)): a property map speaking the standard resource-property vocabulary (D-7/D-46), keyed by the entry's `name ?? type`. A supplied entry wins over the provider's own provisioning — always, including for types the provider has a factory for: no backing service, `depends_on`, volume, or image pull is emitted, the entry's `set_env` resolves against the supplied properties, and a `requires:` type this provider has no factory for becomes satisfiable. Satisfaction is per entry; readiness of the supplied resource is the orchestrator's precondition and the provider does not verify it exists (the D-50/D-52 posture). Gaps warn instead of dropping silently: a supplied key matching no entry, a `set_env`-referenced property the supplied entry lacks (resolves `""`), `requires.config` on a satisfied entry — and a non-host `supports:` entry nothing satisfies, whose bindings previously dropped with no warning at all. Credential-bearing supplied properties are registered with the redactor before anything is generated, classified by name against the D-46 registry: credentials and unknown names register (fail closed), structural properties stay readable in diagnostics.

## 0.4.0

### Minor Changes

- [#193](https://github.com/launchfile/launchfile/pull/193) [`c9404d9`](https://github.com/launchfile/launchfile/commit/c9404d9bce10d27fd67d5d74e0667459ea31a1aa) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - Lifecycle failure semantics + duration grammar (D-48). `validate` now warns on any duration outside the ratified grammar `^(\d+)(ms|s|m|h)$` (`commands.*.timeout`, `health.interval`/`timeout`/`start_period`); the SDK exports `parseDurationMs`/`isValidDuration`/`lintDurations`. The docker provider now executes a declared `release` before `start` as a one-shot `docker compose run --rm` (resources ready first via `depends_on`) and fails the deploy on error. Both providers surface an unparseable duration instead of silently substituting a 120s default: release/prepare fail the deploy/launch, bootstrap reports the failure.
  
  **Release commands now run in a shell.** `@launchfile/docker` previously split a release command on whitespace and executed the first token directly, so `release: "a && b"` ran only `a` and passed `&&` along as a literal argument. The command is now handed to `sh -c` inside the one-shot container, matching `@launchfile/macos-dev` and SPEC.md § Command interpretation. This requires a shell in the image; a release on a distroless or scratch image now fails with a surfaced `sh: not found` rather than silently running part of the command.

- [#287](https://github.com/launchfile/launchfile/pull/287) [`7e8abc5`](https://github.com/launchfile/launchfile/commit/7e8abc56b4479f1f6cf587793004c33265c44f06) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - `--name <label>` isolates a deployment (D-55). An unnamed `up` and each `--name <label>` from the same source are now distinct deployment instances: the effective slug becomes `<base>-<label>` and keys the state directory, compose project, network, volumes, and persisted host ports, so two instances of one app never share or clobber each other's state. The deployment index is keyed by (source, name), and a bare `down`/`status`/`logs` that matches more than one instance lists them instead of guessing. `--name` requires a value, and the macOS native provider refuses the flag rather than pretending to isolate.
  
  **Behavior change:** an `up` that finds existing state recorded from a *different* source (any source type) now refuses to adopt it, with the remedies in the message — previously it silently adopted or clobbered the same-named stack. Re-running `up` from the same source is unaffected.
  
  Also fixes [#248](https://github.com/launchfile/launchfile/issues/248): CLI flag parsing no longer consumes a value flag's argument as the positional target, so `launchfile up --name blue` no longer treats `blue` as the app to deploy.

- [#226](https://github.com/launchfile/launchfile/pull/226) [`19ecdfc`](https://github.com/launchfile/launchfile/commit/19ecdfc864dadf5e436600e2d0637659225bcd47) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - Structured launch failures and `launchfile diagnose` ([#44](https://github.com/launchfile/launchfile/issues/44)). The SDK gains the shared failure vocabulary every provider reports through — `LaunchError`, `LaunchErrorContext`, the slot-keyed `LaunchPhase`/`LaunchSlot` enums, `dispositionForPhase` (the D-48 failure table), `slotForCommand`/`commandForSlot`, `buildLaunchErrorContext`, and the text-sanitizing helpers — all pure, with no I/O. `@launchfile/docker` captures a failing launch into that shape and redacts it at capture, inside the process that still holds the secret registry; it also registers author-declared `sensitive: true` values (D-18) and operator-supplied `required:` values (D-52) before anything is captured, and exports `dockerLaunchError`, `dockerErrorKey`, `declaredEnvKeys`, `registerSensitiveEnv`, and `registerSuppliedEnv`. The CLI persists one record per app at `~/.launchfile/errors/<key>.json` (mode `0600`, in a `0700` directory) and adds **`launchfile diagnose [id|slug]`**, with `--json`, to show why the last launch failed. A record is superseded by the next successful `up` and removed by `down --destroy`. Only env var *names* are ever stored — the record has no field a value can land in.
  
  **`launchfile up` now exits non-zero when a component never becomes healthy.** SPEC.md § Failure semantics has always said that a component which never becomes healthy fails the invocation; `@launchfile/docker` reported the 120s timeout as a warning and returned success anyway. It now fails, naming the components that never passed. A script that treated a slow-to-healthy app as a successful deploy will start seeing a non-zero exit — fix the app's health check, or read `launchfile diagnose`, which reports `phase: health`. A component that declares no health check is unaffected: it counts as healthy once its container is running. The 120s budget itself is unchanged.
  
  **A failed launch that started containers now appears in `launchfile list`.** The deployment index records what exists on the machine, not what succeeded. A health-gate failure is registered with status `unhealthy` — its containers are deliberately left running for inspection — and a `release` or `run` failure with status `unknown`, so `launchfile status`, `logs`, and `down` all reach a deployment that failed to come up, including via the `launchfile status / launchfile logs` the health failure prints. Failures refused before any container exists — `prereq`, `resolve`, `parse`, `provision`, `prepare` — still leave no entry.

- [#287](https://github.com/launchfile/launchfile/pull/287) [`7e8abc5`](https://github.com/launchfile/launchfile/commit/7e8abc56b4479f1f6cf587793004c33265c44f06) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - The D-50 operator-storage channel: repeatable `--storage <volume>=<path>` (and `<component>.<volume>=<path>` when the name is ambiguous) hands a `content: operator` volume its host content at `up` time. `@launchfile/docker` binds the supplied path into the volume, or refuses loudly: a marked volume with no supplied path, or a supplied path that is absent or unreadable on the host, stops the launch before anything starts — the provider never papers over a missing supply by creating an empty volume (D-52's fabrication rule, in storage form). The macOS native provider refuses `--storage`.
  
  **Behavior change:** a Launchfile carrying `content: operator` now refuses to `up` without a supplied path. The marker did not exist before this release, so no existing Launchfile is affected.

- [#275](https://github.com/launchfile/launchfile/pull/275) [`840b643`](https://github.com/launchfile/launchfile/commit/840b64306d5231abff3f20e584ed5b1e0e2dc1f9) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - Stable host mappings for every published endpoint, and D-27-correct publication.
  
  - Every endpoint marked `exposed: true` now gets an explicitly allocated host
    port, persisted in state and reused across restarts — previously only a
    component's first endpoint was mapped and the rest were emitted as bare
    container ports, so Docker re-picked them on every recreate.
  - Endpoints that do not set `exposed: true` are no longer published to the
    host (they stay reachable in-network). This matches the spec: `exposed`
    defaults to `false` (D-27). Previously entries that merely omitted `exposed`
    were published on random host ports. For an existing Launchfile that relied
    on that accidental publication, the visible effect of upgrading is that
    those endpoints stop reaching the host until they are marked
    `exposed: true`; the tested catalog apps that need it are updated alongside
    this release.
  - UDP endpoints are published with the `/udp` protocol suffix instead of
    silently as TCP; `bind` applies per endpoint. Host-port availability is
    tracked per wire protocol, so a tcp and a udp endpoint on the same
    container port (a DNS resolver's shape) share one host port and keep it
    across restarts.
  - `launchfile up` / `status` summaries list every published endpoint with a
    protocol-correct address (no more `http://` links to tcp/udp ports), keyed
    by endpoint name (D-6).
  - `$app.*` now derives from the first component with an `exposed: true`
    endpoint, matching its documented contract — for apps whose first
    provides-bearing component was internal (e.g. a database), `$app.url` now
    points at the actual public component. `@launchfile/macos-dev` adopts the
    same rule, so both providers select the same component as the app's public
    address.
  - An app where no endpoint anywhere sets `exposed: true` now warns that
    nothing is published and the app is not reachable, instead of starting
    silently with `$app.url` empty. Individual internal components stay quiet —
    they are the normal shape for a service behind a gateway.

### Patch Changes

- [#226](https://github.com/launchfile/launchfile/pull/226) [`fff0fe0`](https://github.com/launchfile/launchfile/commit/fff0fe0b94ddfe88bc99b7ecd0d25cbc18f19e42) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - Declared secrets are redacted regardless of length.
  
  The secret registry dropped any value shorter than `MIN_SECRET_LENGTH` (8). That floor is a heuristic against scrubbing short strings that appear by coincidence, and it is right for values the provider *infers* are secret — everything it mints is far longer, so the floor never binds there.
  
  It was wrong for values something *declared* is a secret. An `env:` literal marked `sensitive: true` (D-18) or a value handed over on the operator channel (D-52) is sensitive because the author or operator said so, not because the provider guessed. A six-digit PIN fell under the floor, was never registered, and reached the on-disk launch-error record in plaintext (CWE-532).
  
  `registerDeclaredSecret` applies no length floor and is what `registerSensitiveEnv` and `registerSuppliedEnv` now use. The empty string is still rejected — an empty separator would splice `[REDACTED]` between every character. `registerSecret` and its floor are unchanged for inferred values.

- [#214](https://github.com/launchfile/launchfile/pull/214) [`7cc2bdb`](https://github.com/launchfile/launchfile/commit/7cc2bdbeb4efab65fa5bb613aa440195c84ec5ac) Thanks [@launchfile-steward](https://github.com/apps/launchfile-steward)! - `generator: port` draws from `crypto.getRandomValues` instead of `Math.random()`.
  
  A `generator: port` value can be declared under `secrets:`, where the docker provider stores it in the secrets map, persists it to state and redacts it like any other secret (`compose-generator.ts`). `Math.random()` is not a security primitive, so the port now comes from the same CSPRNG as `generator: secret` and `generator: uuid`. The range is unchanged: 10000–64999, and rejection sampling keeps it uniform.
  
  Closes code-scanning alert [#53](https://github.com/launchfile/launchfile/issues/53) (`js/insecure-randomness`, high).
- Updated dependencies [[`c9404d9`](https://github.com/launchfile/launchfile/commit/c9404d9bce10d27fd67d5d74e0667459ea31a1aa), [`19ecdfc`](https://github.com/launchfile/launchfile/commit/19ecdfc864dadf5e436600e2d0637659225bcd47), [`7e8abc5`](https://github.com/launchfile/launchfile/commit/7e8abc56b4479f1f6cf587793004c33265c44f06), [`7e8abc5`](https://github.com/launchfile/launchfile/commit/7e8abc56b4479f1f6cf587793004c33265c44f06)]:
  - @launchfile/sdk@0.4.0

## 0.3.0

### Minor Changes

- [#115](https://github.com/launchfile/launchfile/pull/115) [`6248fad`](https://github.com/launchfile/launchfile/commit/6248fadedb23ef08b4caa2e9bc4b60824ae0abfd) Thanks [@launchfile-steward](https://github.com/apps/launchfile-steward)! - Resolve `$app.url` (and the rest of the `$app.*` set) on the public `npx launchfile up` path. An app that references its own public URL — e.g. `$app.url` in an `env` value — now resolves correctly when launched via the Docker provider, not only in local dev.

### Patch Changes

- Updated dependencies [[`6248fad`](https://github.com/launchfile/launchfile/commit/6248fadedb23ef08b4caa2e9bc4b60824ae0abfd)]:
  - @launchfile/sdk@0.3.0

## 0.2.0

### Minor Changes

- [#22](https://github.com/launchfile/launchfile/pull/22) [`b016d5a`](https://github.com/launchfile/launchfile/commit/b016d5afd0761332406ed7aba81828a51fb5e334) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - Move capture from the top-level `outputs:` field into a nested `capture:` field on the expanded `commands.*` form, and introduce `commands.bootstrap` as a new lifecycle stage for user-invoked post-start setup. The capture mechanism from D-23 (`pattern` / `description` / `sensitive`) is preserved verbatim — only the placement changes, per D-34's P-10 (source of truth co-located) rationale.

  **Breaking changes:**

  - Removes `outputs?: Record<string, Output>` from the `Launch` and `Component` types and from the corresponding top-level schemas in `LaunchSchema` and `ComponentSchema`.
  - Renames the exported type `OutputSchema` → `CaptureEntrySchema` and the interface `Output` → `CaptureEntry` to match its new role as a reusable capture-entry shape rather than a component-level outputs type.

  Both breaks are legitimate under 0.x semver: zero catalog or example Launchfiles declared `outputs:` at the time of removal, no downstream production usage to preserve, and pre-1.0 is precisely when corrections like this should land cleanly. Launchfiles that previously used `outputs:` should move the block under the command it captures from — e.g. `outputs.admin_password` with the `release` command becomes `commands.release.capture.admin_password`.

  **New features:**

  - `commands.bootstrap` — a new well-known lifecycle stage for user-invoked post-start setup that can only run against a running component (first admin creation, invite link generation, runtime config that depends on `$app.url`). Re-runnable; failures are reported rather than deploy-failing.
  - Nested `capture:` field on any command using the expanded form (`{ command, timeout, capture }`). Available on `release`, `bootstrap`, and any custom command stage.
  - Provider implementations:
    - `@launchfile/macos-dev` exports `launchBootstrap` — runs the command via `spawn({ shell: false })` with argv split, captures stdout, ANSI-strips before matching.
    - `@launchfile/docker` exports `dockerBootstrap` — runs the command via `docker compose exec` with the same safety posture.
  - `launchfile bootstrap [target] [--component <name>]` CLI subcommand that dispatches to the provider-specific implementation.

  See [#16](https://github.com/launchfile/launchfile/issues/16) for the RFC trail and the [DESIGN.md D-34](https://github.com/launchfile/launchfile/blob/main/spec/DESIGN.md#d-34-capture-block-co-located-with-commands-supersedes-d-23-placement) decision record for the full migration rationale.

- [#19](https://github.com/launchfile/launchfile/pull/19) [`11f4bdd`](https://github.com/launchfile/launchfile/commit/11f4bddca847993b12894649e2125187f7bff6cf) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - ## Features

  - **sdk**: `$app.*` resolver context (D-33) — platform-injected app properties (`$app.url`, `$app.host`, `$app.port`) now resolve alongside `$resources` in Launchfile expressions.
  - **sdk**: pipe transforms for encoding (D-32) — secrets and refs can be piped through `|base64`, e.g. `${secrets.app-key|base64}`, required for Laravel-style `APP_KEY` formats.
  - **docker provider**: populates `$app.*` in the resolver context so docker-compose generation can reference app properties (D-33).
  - **macos-dev provider**: populates `$app.*` in the resolver context so local macOS runs can reference app properties (D-33).

  ## Alignment

  All four packages release together at 0.2.0 via the linked group in `.changeset/config.json`. `@launchfile/macos-dev` catches up from 0.1.4 and the CLI advances from 0.1.9. Internal dependency ranges (sdk, docker) are pinned to `^0.2.0` in every consumer.

### Patch Changes

- Updated dependencies [[`b016d5a`](https://github.com/launchfile/launchfile/commit/b016d5afd0761332406ed7aba81828a51fb5e334), [`11f4bdd`](https://github.com/launchfile/launchfile/commit/11f4bddca847993b12894649e2125187f7bff6cf)]:
  - @launchfile/sdk@0.2.0

## 0.1.10

### Patch Changes

- [`d0298ba`](https://github.com/launchfile/launchfile/commit/d0298ba3e630087613e9b6a2ce63e0ba649f9d7d) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - Fixed missing dist/ in Docker provider and SDK packages published in 0.1.8.

- Updated dependencies [[`d0298ba`](https://github.com/launchfile/launchfile/commit/d0298ba3e630087613e9b6a2ce63e0ba649f9d7d)]:
  - @launchfile/sdk@0.1.10

## 0.1.8

### Patch Changes

- [`ab08260`](https://github.com/launchfile/launchfile/commit/ab08260f963ebc44a54148398b8992b63919dbda) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - Added SDK public API re-exports to the `launchfile` package so `import { readLaunch, LaunchSchema } from "launchfile"` works as documented. CLI version is now read from package.json automatically.

  Docker provider now resolves catalog slugs from the local directory during development, falling back to GitHub when published.

- Updated dependencies [[`ab08260`](https://github.com/launchfile/launchfile/commit/ab08260f963ebc44a54148398b8992b63919dbda)]:
  - @launchfile/sdk@0.1.8
