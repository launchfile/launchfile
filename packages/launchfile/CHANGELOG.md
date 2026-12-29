# launchfile

## 0.16.0

### Patch Changes

- [#830](https://github.com/launchfile/launchfile/pull/830) [`3cf487a`](https://github.com/launchfile/launchfile/commit/3cf487ae0ec611dae2f6a8e2b854be150673a4d5) Thanks [@launchfile-steward](https://github.com/apps/launchfile-steward)! - An unsupplied `required:` variable now refuses a native launch with a `LaunchError` instead of exiting the process ([#663](https://github.com/launchfile/launchfile/issues/663), D-52). `launchUp` throws the newly exported `UnsuppliedRequiredEnvError`, whose failure record is in phase `resolve` and names each blocking component and variable, never a value. `launchfile up --native` writes that record, prints the same message as before and exits 1, so `launchfile diagnose` reports the refusal instead of an older, unrelated failure. The standalone `launch up` prints the same message and exits 1 as before.

- [#832](https://github.com/launchfile/launchfile/pull/832) [`adacaf3`](https://github.com/launchfile/launchfile/commit/adacaf36a34c13b6566d437b2f9e3ea0cf0d5976) Thanks [@launchfile-steward](https://github.com/apps/launchfile-steward)! - `--no-color` and `NO_COLOR` now turn off the coloured `[<component>]` log prefixes of `launchfile up --native` and `launchfile dev`, and the prefixes are plain when stdout is not a terminal, so `launchfile up --native > run.log` writes no escape codes ([#710](https://github.com/launchfile/launchfile/issues/710)). `launchUp` accepts a `noColor` option.
- Updated dependencies [[`b2eb718`](https://github.com/launchfile/launchfile/commit/b2eb718ad54de5077701576a705462b74f22fae1), [`5f6375a`](https://github.com/launchfile/launchfile/commit/5f6375a7b835fcd4556fe6e664d4cebf5ed36449), [`41983de`](https://github.com/launchfile/launchfile/commit/41983de0d5cbd606f6585769d763a9aa550df426)]:
  - @launchfile/docker@0.16.0
  - @launchfile/sdk@0.16.0

## 0.15.0

### Minor Changes

- [#609](https://github.com/launchfile/launchfile/pull/609) [`d4924b2`](https://github.com/launchfile/launchfile/commit/d4924b2c777a830b91697fe5f20e064c5e28cd68) Thanks [@launchfile-steward](https://github.com/apps/launchfile-steward)! - **Breaking:** `@launchfile/docker`, `@launchfile/macos-dev` and `launchfile` now declare an `exports` map that exposes only the package root. Deep imports such as `@launchfile/macos-dev/dist/provider.js` no longer resolve and fail with `ERR_PACKAGE_PATH_NOT_EXPORTED`. Import from the package root instead: `import { ... } from "@launchfile/macos-dev"`. If you need something that the root does not export, open an issue asking for it to be made public. The map offers only the `import` condition, so load these packages with `import`, not CommonJS `require()`.

- [#708](https://github.com/launchfile/launchfile/pull/708) [`1035de8`](https://github.com/launchfile/launchfile/commit/1035de80dca13974eb4bfcb587639056b82596eb) Thanks [@launchfile-steward](https://github.com/apps/launchfile-steward)! - The macOS native provider now captures launch failures, so `launchfile diagnose` answers for `up --native` the way it already did for Docker ([#44](https://github.com/launchfile/launchfile/issues/44), part 2).
  
  A failing native launch throws a `LaunchError` tagged with the D-48 slot it failed in — `prereq`, `resolve`, `parse`, `provision`, `prepare`, `release`, `run` — carrying the redacted command, exit code, output tails, and the component log tails from `.launchfile/logs/`. The CLI persists it and `launchfile diagnose` reads it back from another shell. The `health` record a failed health gate already wrote is now filed under the project-directory key described below, and carries the component log tails too.
  
  **Two failures that previously printed a message and exited now throw instead**: a missing prerequisite and a missing `Launchfile`. Both still print their original message and still exit 1, and they now leave a record. Because they travel through the CLI's top-level handler, stderr gains two more lines: a `Captured. Run launchfile diagnose for the full context.` hint, and an `Error:` restatement of the message. For a missing prerequisite, that restatement collapses the itemized list into one semicolon-joined line.
  
  Records for a native launch are keyed by **project directory**, not by app name. The provider runs one instance per directory and refuses `--name`, so two checkouts of one app are two deployments and keep separate diagnoses. A successful `up` supersedes the record for that directory, and `down --destroy` removes it.
  
  Values a Launchfile declares `sensitive: true` (D-18) and values an operator supplies for a `required:` variable (D-52) are now registered with the native provider's redactor before any command runs. Without that, the first thing this capture would have done is write a plaintext credential to disk (CWE-532).
  
  `@launchfile/sdk` exports `sourceErrorKey`, the single derivation of a record key from a source string — the provider that writes a record and the CLI that later reads or clears it now share one implementation. `@launchfile/docker` keeps identical behaviour; its `dockerErrorKey` delegates to the shared helper.

### Patch Changes

- [#705](https://github.com/launchfile/launchfile/pull/705) [`cc139aa`](https://github.com/launchfile/launchfile/commit/cc139aae47cd970cc6f394ea689c61499a6b0326) Thanks [@launchfile-steward](https://github.com/apps/launchfile-steward)! - A URL source is no longer stored with its credentials. `@launchfile/sdk` adds `canonicalSourceUrl(url)`, which removes userinfo and credential query parameters (`CREDENTIAL_QUERY_KEYS`: `token`, `access_token`, `private_token`, `auth`, `key`, `password`, `secret`, `sig`, `signature` and others, matched case-insensitively) and keeps the scheme, host, port, path, other query parameters and the `#<ref>` fragment.
  
  The docker provider records `sourceUrl` in this form and the D-55 foreign-source guard compares canonical forms, so the same source fetched with a rotated token is no longer refused. A state file holding a raw URL still matches and is rewritten on the next `up`. The CLI keys a URL deployment in `index.json` by the canonical form, and lookups match older rows that hold the raw URL.
  
  Behavior change: `loadDockerSource` and `DockerUpResult.sourceUrl` now return the canonical form, never the credential-bearing URL. A caller that used the stored `sourceUrl` to fetch again must supply the credential itself.

- [#703](https://github.com/launchfile/launchfile/pull/703) [`a301faf`](https://github.com/launchfile/launchfile/commit/a301faf38151e7505952277a00c79949ade6d5d8) Thanks [@launchfile-steward](https://github.com/apps/launchfile-steward)! - `launchfile up --native --detach` and `launchfile dev --detach` now return once the app has started ([#597](https://github.com/launchfile/launchfile/issues/597)). The processes keep running in the background with their pids recorded, and `launchfile down` stops them from any shell. Without `--detach` the native provider stays in the foreground as before. `DockerUpOpts.detach` is removed: the Docker provider never read it, because it always runs `docker compose up -d`. `launchfile --help` now lists `--detach`, `--quiet`, `--no-color` and `--schema-path`, and a test fails when a declared flag is missing from it.

- [#685](https://github.com/launchfile/launchfile/pull/685) [`9c813fc`](https://github.com/launchfile/launchfile/commit/9c813fc2234a45ebae621e73580d9ad0afade24e) Thanks [@launchfile-steward](https://github.com/apps/launchfile-steward)! - The CLI now escapes argv text in its unknown-flag and unknown-command refusals ([#545](https://github.com/launchfile/launchfile/issues/545)). ANSI escapes and other control characters are removed, and a newline or tab prints as `\n` or `\t`, so each refusal stays one stderr line and a hostile argument cannot forge output or rewrite the terminal. A bare `--` is still refused, now with `` no such flag: `--` has an empty flag name ``. Exit codes are unchanged.

- [#697](https://github.com/launchfile/launchfile/pull/697) [`0cb726c`](https://github.com/launchfile/launchfile/commit/0cb726c3068aabe46d3fd15188b657e798a45f1f) Thanks [@launchfile-steward](https://github.com/apps/launchfile-steward)! - `launchfile up <url>` records the deployment under the URL itself instead of `catalog:<url>` ([#613](https://github.com/launchfile/launchfile/issues/613)). `launchfile list` and the "Multiple deployments match" message now show a URL deployment's source without a `catalog:` prefix. Index rows already written as `catalog:<url>` need no migration: they match the next `up` of the same URL, which rewrites the row.

- [#665](https://github.com/launchfile/launchfile/pull/665) [`2aa8017`](https://github.com/launchfile/launchfile/commit/2aa8017966832aa0f1e4ecd603349fa67089ea1f) Thanks [@launchfile-steward](https://github.com/apps/launchfile-steward)! - `launchfile up` writes a failure record for a D-52 unsupplied-`required:` refusal before it prints the refusal and exits 1 ([#242](https://github.com/launchfile/launchfile/issues/242)). `launchfile diagnose` then shows the refusal — phase `resolve`, the unsupplied component and variable names — as the current failure; the record is superseded by the next failure and cleared by a successful `up`, like every other record.

- [#662](https://github.com/launchfile/launchfile/pull/662) [`d0ded2c`](https://github.com/launchfile/launchfile/commit/d0ded2c10b2cadb4d9e188195f40ac39682272de) Thanks [@launchfile-steward](https://github.com/apps/launchfile-steward)! - `~/.launchfile/deployments/` and each per-deployment directory are set to `0o700` on every write, and `index.json` is written atomically at `0o600` (a fresh temp file renamed over the old one), so a pre-existing world-readable index or directory is tightened rather than left as found (CWE-276, [#408](https://github.com/launchfile/launchfile/issues/408)). The atomic write also stops two concurrent `launchfile` commands from tearing the index. The helpers are shared with the launch-error records in `state/errors.ts`.

- [#645](https://github.com/launchfile/launchfile/pull/645) [`7592478`](https://github.com/launchfile/launchfile/commit/7592478d2d9e56d56b0fa3f556717411d32c2699) Thanks [@launchfile-steward](https://github.com/apps/launchfile-steward)! - `launchfile up --native` now fails when a component's process exits before it comes up, instead of printing "All components started" and exiting 0. The error names each component and its exit code, or the signal that killed it. A component with `health:` fails if its process exits before the check passes, exit 0 included. A component without `health:` fails if it exits non-zero within 2s. Components that did start stay running and are recorded, so `launchfile status` and `launchfile down` still reach them.
- Updated dependencies [[`cc139aa`](https://github.com/launchfile/launchfile/commit/cc139aae47cd970cc6f394ea689c61499a6b0326), [`a301faf`](https://github.com/launchfile/launchfile/commit/a301faf38151e7505952277a00c79949ade6d5d8), [`1e11670`](https://github.com/launchfile/launchfile/commit/1e11670e36adc0abcd4f9960a9e7f1383e00c11f), [`6f10a03`](https://github.com/launchfile/launchfile/commit/6f10a03358ddcd049a29b2c1318d595a88c4128e), [`ba86c26`](https://github.com/launchfile/launchfile/commit/ba86c26a7b1afe4112a2b966249bef5cb370b150), [`8c6fac5`](https://github.com/launchfile/launchfile/commit/8c6fac5d4542cdd9d6878d53b1643a6800bd07be), [`11efd8d`](https://github.com/launchfile/launchfile/commit/11efd8dd1fb8bfd429c8a829642bc1e6c45cc913), [`f40c3e7`](https://github.com/launchfile/launchfile/commit/f40c3e7b505c6cd0e18946aa9d99b767afad6f1d), [`f89ef8e`](https://github.com/launchfile/launchfile/commit/f89ef8ebac9d38caf1994202dc61e185d426af9b), [`e040d83`](https://github.com/launchfile/launchfile/commit/e040d833f4dd72bdbe913f9d47857229381e1020), [`c075a6a`](https://github.com/launchfile/launchfile/commit/c075a6a7000e091e1415765455dfd4ba54cf3454), [`472b3a0`](https://github.com/launchfile/launchfile/commit/472b3a01e2e39e5a46b739581064fbdbf88d400e), [`d0ded2c`](https://github.com/launchfile/launchfile/commit/d0ded2c10b2cadb4d9e188195f40ac39682272de), [`d4924b2`](https://github.com/launchfile/launchfile/commit/d4924b2c777a830b91697fe5f20e064c5e28cd68), [`2aa8017`](https://github.com/launchfile/launchfile/commit/2aa8017966832aa0f1e4ecd603349fa67089ea1f), [`2aa8017`](https://github.com/launchfile/launchfile/commit/2aa8017966832aa0f1e4ecd603349fa67089ea1f), [`6c27a10`](https://github.com/launchfile/launchfile/commit/6c27a108527fc46156805493c4986ec3fa04d631), [`e13e0c6`](https://github.com/launchfile/launchfile/commit/e13e0c621a03ac177e790d745eb6643e6310bfb0), [`891688d`](https://github.com/launchfile/launchfile/commit/891688d91926851403994b0c35c4237709bb2662), [`1035de8`](https://github.com/launchfile/launchfile/commit/1035de80dca13974eb4bfcb587639056b82596eb), [`9b60298`](https://github.com/launchfile/launchfile/commit/9b602981c8dcc9a6af516e6c89023cbdfc4194d3), [`bc1c4f1`](https://github.com/launchfile/launchfile/commit/bc1c4f1faec25ff61c3d96cd7c0d626cd1c8d3fa), [`dca274b`](https://github.com/launchfile/launchfile/commit/dca274b2de2d359aad3d785f82296783c59a1dd1), [`420eca8`](https://github.com/launchfile/launchfile/commit/420eca84b4294623fcf33f477b8ace9ee2733dd5), [`10e7262`](https://github.com/launchfile/launchfile/commit/10e7262cf254816e233e5fde1f1f0bab9c47b2c4), [`11efd8d`](https://github.com/launchfile/launchfile/commit/11efd8dd1fb8bfd429c8a829642bc1e6c45cc913), [`4143948`](https://github.com/launchfile/launchfile/commit/414394866633a2c6f7f829d9ea4c8e460732fe5c)]:
  - @launchfile/sdk@0.15.0
  - @launchfile/docker@0.15.0

## 0.14.0

### Patch Changes

- Updated dependencies [[`6ec891b`](https://github.com/launchfile/launchfile/commit/6ec891bdfea097e436eb4c68f7dfe0d491830c22), [`3632d48`](https://github.com/launchfile/launchfile/commit/3632d48ba09532cdf11908dbb23103c5a2a07a57), [`91ca1a8`](https://github.com/launchfile/launchfile/commit/91ca1a84acfcfca20bcd4ba0c73e6fd5492b7692), [`dff6745`](https://github.com/launchfile/launchfile/commit/dff67458457392e6d9b6ab15a2651ebbc2dbb412), [`2c7d895`](https://github.com/launchfile/launchfile/commit/2c7d895ea3033f77857b8458c0d095a111787f5e)]:
  - @launchfile/sdk@0.14.0
  - @launchfile/docker@0.14.0

## 0.13.0

### Minor Changes

- [#352](https://github.com/launchfile/launchfile/pull/352) [`295b883`](https://github.com/launchfile/launchfile/commit/295b8837043c756db662d7cce7dde137d9a33027) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - Wire the D-41 component selector through to the providers as `--components <name>[,<name>…]` on `launchfile up` / `launchfile dev` and on the macOS provider's own `launch up`. Both providers already resolved a selector into the D-41 start-set through the SDK's `selectionClosure`; no entry point ever passed one, so every `up` started the whole app. The names are forwarded verbatim, so an unknown one still gets the provider's existing `Cannot select:` refusal. The flag is comma-separated and repeatable; omitting it starts every component, exactly as before.
  
  `--component` (singular) stays `bootstrap`'s single-component limiter. The CLI's flag table is global, so a verb that does not read a selector would still consume its value and drop it. The verbs a selector can apply to now refuse the spelling they do not implement: `up`/`dev` refuse `--component`, `bootstrap` refuses `--components`, and `down`/`status` refuse both rather than acting on every component while the operator named one. The remaining verbs (`logs`, `diagnose`, `list`, `validate`, `inspect`, `schema`) still parse either spelling and ignore it.

### Patch Changes

- [#527](https://github.com/launchfile/launchfile/pull/527) [`a47c3d3`](https://github.com/launchfile/launchfile/commit/a47c3d38135fdc8811cebb07f3c54f4e0a61a93d) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - `launchfile up --native` now registers the deployment as `unhealthy` when the macOS provider's health gate fails, the same row the docker branch writes for its gate. The provider leaves the app processes running on that path, so `status` and `down` need the row to reach them; a failure before any process exists still records nothing.
- Updated dependencies [[`c4a8761`](https://github.com/launchfile/launchfile/commit/c4a87617d0b80764afbe6815df1e5552263f24c3), [`3418a57`](https://github.com/launchfile/launchfile/commit/3418a57d7fffd5a6a90b94f064795dae34913c72), [`45fba1a`](https://github.com/launchfile/launchfile/commit/45fba1ab9bb618f8336d7cf11107adef735c8ad6), [`c27dfb9`](https://github.com/launchfile/launchfile/commit/c27dfb9f2be782e1116323816562ce71a86cd251), [`95df039`](https://github.com/launchfile/launchfile/commit/95df0392bdf474842cca95e6d9715c13a21e7c64), [`2e8a8ab`](https://github.com/launchfile/launchfile/commit/2e8a8ab8018fb21c10cd882ab4f59688d0bd9626), [`a2c4b18`](https://github.com/launchfile/launchfile/commit/a2c4b1882d97b3ddbc442d180fcc6e69512a585f)]:
  - @launchfile/docker@0.13.0
  - @launchfile/sdk@0.13.0

## 0.12.0

### Patch Changes

- Updated dependencies [[`036fac1`](https://github.com/launchfile/launchfile/commit/036fac13ecd17b56982710ce15d74ad6c6569bbe), [`036fac1`](https://github.com/launchfile/launchfile/commit/036fac13ecd17b56982710ce15d74ad6c6569bbe)]:
  - @launchfile/docker@0.12.0
  - @launchfile/sdk@0.12.0

## 0.11.0

### Patch Changes

- [#530](https://github.com/launchfile/launchfile/pull/530) [`fb49a83`](https://github.com/launchfile/launchfile/commit/fb49a83c2fd0f854fb92ba43ac158bef76a1e085) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - `launchfile` now refuses a long flag it does not declare — on every verb,
  before anything runs. `launchfile up . --storagex vol=/srv/vol` used to launch
  normally with exit 0, the typo'd flag silently dropped and the token after it
  read as the target; it now exits 1 with `no such flag --storagex — did you mean
  --storage?` on stderr. The suggestion names the one nearest declared flag when
  exactly one fits and is omitted otherwise; the CLI never auto-corrects. A
  script that passed a stray flag and relied on exit 0 now fails. Single-dash
  aliases (`-d`, `-f`) are unchanged.
- Updated dependencies [[`abf6852`](https://github.com/launchfile/launchfile/commit/abf68525f653f9fd4f369e35661de5d452b857aa), [`02e2921`](https://github.com/launchfile/launchfile/commit/02e29217bffd0ee4b1e81781678263d85bfcf41a)]:
  - @launchfile/sdk@0.11.0
  - @launchfile/docker@0.11.0

## 0.10.0

### Minor Changes

- [#399](https://github.com/launchfile/launchfile/pull/399) [`927a211`](https://github.com/launchfile/launchfile/commit/927a2119a1940e18a7d481d7d5c237539e03ccc8) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - `launchfile up --url <public-url>` — the operator spelling of D-58's
  publication channel
  
  An operator running behind their own Caddy, nginx, or tunnel supplies the
  public URL of the app's primary endpoint on the command line, and `$app.*`
  resolves from it instead of the provider's own routing answer. The flag reaches
  `appUrl` on both providers, so `up`, `up --native`, and `dev` all take it.
  
  The value is passed through untouched: the SDK's `normalizeAppUrl` stays the
  only implementation of validation and normalization, and a refused value stops
  the deploy with the provider's message — never a degraded or guessed `$app.*`.
  Omit the flag and behavior is unchanged.

### Patch Changes

- [#490](https://github.com/launchfile/launchfile/pull/490) [`45eca18`](https://github.com/launchfile/launchfile/commit/45eca1823642d21e40d30e3e15093f4fc3c1452a) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - Fixed boolean CLI flags silently ignoring a `--flag=<value>` spelling. `launchfile bootstrap <app> --reveal=false` printed the sensitive capture it looked like it was suppressing, and `launchfile up . --dry-run=true` ran a real deploy — neither helper behind those flags reads the text after `=`, so the value meant nothing in one direction or the other. The CLI now names every bare boolean flag in one table and refuses the valued spelling before it dispatches a command: `--reveal takes no value, e.g. --reveal`, exit code 1. The `--flag=<value>` form still works for the flags that take a value (`--name`, `--component`, `--schema-path`, `--storage`).

- [#394](https://github.com/launchfile/launchfile/pull/394) [`a399ba3`](https://github.com/launchfile/launchfile/commit/a399ba365a2c7a3fe3b349d43810d3ff329e77c2) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - Sanitize file-derived text at `validate`'s diagnostic boundaries. Every lint warning (`checkResourceProperties`, the unknown-storage-key check, D-24/D-40/D-43/D-44/D-50 checks) embeds strings taken verbatim from the parsed Launchfile — resource types, storage keys, component names — and so do the `host capabilities requested:` and `operator-supplied storage:` summary lines `validate` prints. A crafted key containing a newline or an ANSI escape sequence could inject a spoofed line or terminal control codes into that output (CWE-117) when validating an untrusted third-party Launchfile.
  
  `sdk/src/errors.ts` now exports `stripControlInline`, applied where lint warnings are joined into `ValidateResult.warnings`, at every file-derived value `cmdValidate` prints (`name`, `components`, `requires`, `host capabilities requested:`, `operator-supplied storage:`, and each `deprecated:` line's path), and on the validation-failure lines `formatZodErrors` builds from a Zod issue path — a component name is an unconstrained map key, so it reaches the error path verbatim. It builds on the existing `stripControl` (ANSI-escape and control-character stripping) and additionally escapes any embedded backslash, tab or newline into its visible two-character form, so a diagnostic that must render as one line always does and a reader can tell a real newline from the two characters `\n` — `stripControl` alone keeps `\t`/`\n` literal, which is correct for its own multi-line command-output-tail use but not for a single-line diagnostic.
  
  `formatZodErrors`'s other two branches go through `stripControl` instead. A `yaml` parse error quotes the offending source line verbatim (the library's `prettyErrors` default), so a syntax error in a hostile file put that file's own bytes — ANSI escapes included — into the same `console.error` loop, in `cmdInspect` as well as `cmdValidate`. That quoted snippet is legitimately multi-line, so escapes and control characters go while the `\n`/`\t` laying out the caret stay.
  
  `ValidateResult` now documents where the boundary sits: `warnings` and `errors` are sanitized diagnostics, while `name`, `components`, `requires`, `hostCapabilities`, `operatorStorage` and `deprecations[].path` hold the document's strings verbatim for programmatic callers, which sanitize themselves before printing. No behavior change for any well-formed document.
- Updated dependencies [[`ab3e359`](https://github.com/launchfile/launchfile/commit/ab3e359e70f00fe9758855b33cc99506e1736dc2), [`ab3e359`](https://github.com/launchfile/launchfile/commit/ab3e359e70f00fe9758855b33cc99506e1736dc2), [`6c01af7`](https://github.com/launchfile/launchfile/commit/6c01af72d20d27430ceff8316732b19ea1eed319), [`f00e67e`](https://github.com/launchfile/launchfile/commit/f00e67ecd203846ab5ac461adb5644c4dfc4f0ea), [`795f96b`](https://github.com/launchfile/launchfile/commit/795f96bcae6d37cfe3157ff6739e5d8630d582ce), [`e0087ae`](https://github.com/launchfile/launchfile/commit/e0087ae612d70c075302e10eefb2dc2f23a3a748), [`6e3cf29`](https://github.com/launchfile/launchfile/commit/6e3cf29f15d2b03df1063551b849d770ee6cc7c1), [`a264017`](https://github.com/launchfile/launchfile/commit/a26401714640f779b4131f4e3b8555b25d728459), [`f40e7b6`](https://github.com/launchfile/launchfile/commit/f40e7b68d99f61d777455f0f79e4ab94d2cf1519), [`3587317`](https://github.com/launchfile/launchfile/commit/35873173251a6a8e9f97d5fae592fa7fd998bf7d), [`31dbac2`](https://github.com/launchfile/launchfile/commit/31dbac2a4c58dc50c4d4959facf6ff0b3aefa1e3), [`1123da3`](https://github.com/launchfile/launchfile/commit/1123da37959a0fbebca27c112ed6e8ebd8dc0bff), [`d2039b2`](https://github.com/launchfile/launchfile/commit/d2039b22ce1ed3fb5fc2fb7f2cb427d3582e4269), [`d2039b2`](https://github.com/launchfile/launchfile/commit/d2039b22ce1ed3fb5fc2fb7f2cb427d3582e4269), [`1796de9`](https://github.com/launchfile/launchfile/commit/1796de9ae8d42f920cca6a4326de9e2ed981fe2f), [`1796de9`](https://github.com/launchfile/launchfile/commit/1796de9ae8d42f920cca6a4326de9e2ed981fe2f), [`39df9db`](https://github.com/launchfile/launchfile/commit/39df9db10c64b7fded71e9afd74c08c7a8614285), [`a399ba3`](https://github.com/launchfile/launchfile/commit/a399ba365a2c7a3fe3b349d43810d3ff329e77c2)]:
  - @launchfile/docker@0.10.0
  - @launchfile/sdk@0.10.0

## 0.9.0

### Minor Changes

- [#484](https://github.com/launchfile/launchfile/pull/484) [`b5022ae`](https://github.com/launchfile/launchfile/commit/b5022aed608e2ccd65857fb9a045337faeb94830) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - `launchfile bootstrap --reveal` prints the captures an app marks `sensitive` ([#464](https://github.com/launchfile/launchfile/issues/464)).
  
  Masking stays the default: a sensitive capture prints as `***` followed by one line naming the flag. `--reveal` is a bare boolean — no alias, no value, no terminal heuristic — and reveals every sensitive capture of that one run on either provider. It changes what the terminal prints only; the provider registers the value with its redactor either way, so it never reaches a log, a state file, or the failure record `diagnose` shows.

### Patch Changes

- Updated dependencies [[`b5022ae`](https://github.com/launchfile/launchfile/commit/b5022aed608e2ccd65857fb9a045337faeb94830), [`b5022ae`](https://github.com/launchfile/launchfile/commit/b5022aed608e2ccd65857fb9a045337faeb94830), [`e74e0b3`](https://github.com/launchfile/launchfile/commit/e74e0b32ef61d854e878bbfec8afd9cd52c2e6a0)]:
  - @launchfile/docker@0.9.0
  - @launchfile/sdk@0.9.0

## 0.8.0

### Patch Changes

- Updated dependencies [[`fc92434`](https://github.com/launchfile/launchfile/commit/fc9243433293ac0c2061d25f6c83b352985c023f), [`fc92434`](https://github.com/launchfile/launchfile/commit/fc9243433293ac0c2061d25f6c83b352985c023f), [`dc8a759`](https://github.com/launchfile/launchfile/commit/dc8a75968f56be9811d9feda38ceb640e453be9b), [`dc8a759`](https://github.com/launchfile/launchfile/commit/dc8a75968f56be9811d9feda38ceb640e453be9b)]:
  - @launchfile/docker@0.8.0
  - @launchfile/sdk@0.8.0

## 0.7.1

### Patch Changes

- [#326](https://github.com/launchfile/launchfile/pull/326) [`3c02b37`](https://github.com/launchfile/launchfile/commit/3c02b377e610e92660d2fc70534d29c66116efa6) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - Stop compiling and publishing tests with the CLI. `packages/launchfile` built with plain `tsc`, so `src/__tests__/*.test.ts` landed in `dist/` and — via the `dist/**/*.js` files allowlist — in the npm tarball: 20 of `launchfile@0.7.0`'s 54 published files are compiled test artifacts. That same `dist/__tests__` tree also made Vitest collect every suite twice (20 test files instead of 10), doubling the work each CI run does. The package now builds with a `tsconfig.build.json` that excludes `src/**/__tests__/**` — byte-for-byte the config `@launchfile/docker` and `@launchfile/macos-dev` use, while `@launchfile/sdk` and `@launchfile/aws` build the same way with their own exclude lists. No runtime behavior changes.
- Updated dependencies [[`d0774c0`](https://github.com/launchfile/launchfile/commit/d0774c05785c2b09138849ff1c9b55325b94e960)]:
  - @launchfile/docker@0.7.1

## 0.7.0

### Minor Changes

- [#315](https://github.com/launchfile/launchfile/pull/315) [`78e654d`](https://github.com/launchfile/launchfile/commit/78e654dee040d6eb2e1aa18bb850b219de777996) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - `@launchfile/macos-dev` implements the D-50 operator-supplied storage channel ([#296](https://github.com/launchfile/launchfile/issues/296)), the last of the three surfaces D-50's conformance paragraph named. `provisionStorage` previously `mkdir`ed every declared volume and never read `volume.content`, so a `storage.<name>.content: operator` volume was created empty and the app started against it — the silent success the marker exists to catch.
  
  **`launchfile up --native --storage <volume>=<path>` now works** where it previously exited with "not yet supported". All four D-50 states hold: a supplied path becomes the volume's path, a marked volume with no path fails the launch naming the flag that satisfies it, a supplied path that is absent or unreadable fails the launch and is never created, and an unmarked volume keeps its `.launchfile/storage/<component>/<name>` path byte-for-byte. Because this provider runs processes on the host, the grant is the path injected as `$storage.<name>.path` (D-39) rather than a mount. The refusal lands before state, directories, resources, ports, runtimes or processes exist, so `--dry-run` refuses too. `launchfile env` reports the bound path from provider state, not a `.launchfile/` path the app never read.
  
  **A Launchfile with a `content: operator` volume that ran under the native provider before now fails until its paths are supplied.** That is the point of the change: what those runs produced was an empty directory standing in for the operator's content.
  
  `@launchfile/sdk` gains `indexOperatorStoragePaths` — D-50 rule 1's key rule, previously implemented separately in the docker provider and the catalog harness — along with `UnboundOperatorStorageError`, `MissingOperatorStoragePathError`, `StorageBind` and `UnboundOperatorVolume`, moved from `@launchfile/docker` so one caller-side catch covers every provider that raises them.
  
  `@launchfile/docker` reads both from the SDK instead of defining them. Its public API, refusal messages, warning text and generated compose are unchanged.

### Patch Changes

- Updated dependencies [[`78e654d`](https://github.com/launchfile/launchfile/commit/78e654dee040d6eb2e1aa18bb850b219de777996), [`0a94497`](https://github.com/launchfile/launchfile/commit/0a9449773fb5efca4f1c90ea647785de76354beb)]:
  - @launchfile/sdk@0.7.0
  - @launchfile/docker@0.7.0

## 0.6.0

### Patch Changes

- Updated dependencies [[`b6e6e09`](https://github.com/launchfile/launchfile/commit/b6e6e099ecaee591207a7cb5981a3d07ed171875)]:
  - @launchfile/docker@0.6.0

## 0.5.0

### Patch Changes

- Updated dependencies [[`e25c4dc`](https://github.com/launchfile/launchfile/commit/e25c4dcdcd1dc067c897d2e7a446e9b6bf731578)]:
  - @launchfile/docker@0.5.0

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

### Patch Changes

- Updated dependencies [[`fff0fe0`](https://github.com/launchfile/launchfile/commit/fff0fe0b94ddfe88bc99b7ecd0d25cbc18f19e42), [`7cc2bdb`](https://github.com/launchfile/launchfile/commit/7cc2bdbeb4efab65fa5bb613aa440195c84ec5ac), [`c9404d9`](https://github.com/launchfile/launchfile/commit/c9404d9bce10d27fd67d5d74e0667459ea31a1aa), [`7e8abc5`](https://github.com/launchfile/launchfile/commit/7e8abc56b4479f1f6cf587793004c33265c44f06), [`19ecdfc`](https://github.com/launchfile/launchfile/commit/19ecdfc864dadf5e436600e2d0637659225bcd47), [`7e8abc5`](https://github.com/launchfile/launchfile/commit/7e8abc56b4479f1f6cf587793004c33265c44f06), [`7e8abc5`](https://github.com/launchfile/launchfile/commit/7e8abc56b4479f1f6cf587793004c33265c44f06), [`840b643`](https://github.com/launchfile/launchfile/commit/840b64306d5231abff3f20e584ed5b1e0e2dc1f9), [`7e8abc5`](https://github.com/launchfile/launchfile/commit/7e8abc56b4479f1f6cf587793004c33265c44f06)]:
  - @launchfile/docker@0.4.0
  - @launchfile/sdk@0.4.0

## 0.3.0

### Minor Changes

- [#115](https://github.com/launchfile/launchfile/pull/115) [`6248fad`](https://github.com/launchfile/launchfile/commit/6248fadedb23ef08b4caa2e9bc4b60824ae0abfd) Thanks [@launchfile-steward](https://github.com/apps/launchfile-steward)! - Resolve `$app.url` (and the rest of the `$app.*` set) on the public `npx launchfile up` path. An app that references its own public URL — e.g. `$app.url` in an `env` value — now resolves correctly when launched via the Docker provider, not only in local dev.

### Patch Changes

- Updated dependencies [[`6248fad`](https://github.com/launchfile/launchfile/commit/6248fadedb23ef08b4caa2e9bc4b60824ae0abfd)]:
  - @launchfile/sdk@0.3.0
  - @launchfile/docker@0.3.0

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

### Patch Changes

- [#19](https://github.com/launchfile/launchfile/pull/19) [`11f4bdd`](https://github.com/launchfile/launchfile/commit/11f4bddca847993b12894649e2125187f7bff6cf) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - ## Features

  - **sdk**: `$app.*` resolver context (D-33) — platform-injected app properties (`$app.url`, `$app.host`, `$app.port`) now resolve alongside `$resources` in Launchfile expressions.
  - **sdk**: pipe transforms for encoding (D-32) — secrets and refs can be piped through `|base64`, e.g. `${secrets.app-key|base64}`, required for Laravel-style `APP_KEY` formats.
  - **docker provider**: populates `$app.*` in the resolver context so docker-compose generation can reference app properties (D-33).
  - **macos-dev provider**: populates `$app.*` in the resolver context so local macOS runs can reference app properties (D-33).

  ## Alignment

  All four packages release together at 0.2.0 via the linked group in `.changeset/config.json`. `@launchfile/macos-dev` catches up from 0.1.4 and the CLI advances from 0.1.9. Internal dependency ranges (sdk, docker) are pinned to `^0.2.0` in every consumer.

- Updated dependencies [[`b016d5a`](https://github.com/launchfile/launchfile/commit/b016d5afd0761332406ed7aba81828a51fb5e334), [`11f4bdd`](https://github.com/launchfile/launchfile/commit/11f4bddca847993b12894649e2125187f7bff6cf)]:
  - @launchfile/sdk@0.2.0
  - @launchfile/docker@0.2.0

## 0.1.9

### Patch Changes

- [`cfc48c1`](https://github.com/launchfile/launchfile/commit/cfc48c1f2ace3074c14252127b44f9c3b2f93a55) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - Fixed missing dist/ in published package — CLI binary was not included in 0.1.8.

## 0.1.8

### Patch Changes

- [`ab08260`](https://github.com/launchfile/launchfile/commit/ab08260f963ebc44a54148398b8992b63919dbda) Thanks [@ziadsawalha](https://github.com/ziadsawalha)! - Added SDK public API re-exports to the `launchfile` package so `import { readLaunch, LaunchSchema } from "launchfile"` works as documented. CLI version is now read from package.json automatically.

  Docker provider now resolves catalog slugs from the local directory during development, falling back to GitHub when published.

- Updated dependencies [[`ab08260`](https://github.com/launchfile/launchfile/commit/ab08260f963ebc44a54148398b8992b63919dbda), [`ab08260`](https://github.com/launchfile/launchfile/commit/ab08260f963ebc44a54148398b8992b63919dbda)]:
  - @launchfile/sdk@0.1.8
  - @launchfile/docker@0.1.8
