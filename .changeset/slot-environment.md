---
"@launchfile/macos-dev": patch
"@launchfile/aws": patch
---

Every command runs with the component's resolved environment, or the provider reports that it does not (#778, PROVIDERS.md §10 item 14). On macOS, `health.command` now receives the component's `env:`, `set_env` and `PORT`; it saw only the environment `up` was started from. `bootstrap` now resolves `$storage.<name>.path` in `env:` values to the volume's path instead of an empty string. The AWS conformance report now lists `commands.release` and `commands.start` as gaps for a component that resolves a variable, because its values go to SSM Parameter Store and nothing on the instance reads them. They were listed as mapped.
