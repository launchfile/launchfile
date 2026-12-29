---
"@launchfile/sdk": patch
---

`launchfile validate` names a path that exists in the file when the file declares no `components:` block (#356). The `env:` bare-reference warning now says `env.DB_HOST`, and a deprecation's `path` now says `host.docker`; both used to start with `components.default.`, which the author never wrote. A file that declares components, even one named `default`, keeps the full `components.<name>.` form. A script that matches `components.default.` in the `deprecations` array of `--json` output needs the shorter path.
