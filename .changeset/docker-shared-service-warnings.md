---
"@launchfile/docker": patch
---

`up` with a component selection now prints the `config.extensions` and named-database warnings for a backing service that two components share, whichever of them is selected (#359). Before, the warning appeared only when the selection included the first component that requires the service, although the service started either way. `launchToCompose` returns `serviceDependencies`, the compose services each component depends on.
