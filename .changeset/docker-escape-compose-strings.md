---
"@launchfile/docker": patch
---

The Docker provider now escapes `$` in every image, build, port and volume string it writes into the compose file, and in every host capability grant (#780). Before, `docker compose` filled a `$VAR` in one of these strings from the environment of the shell that ran it, or with an empty string. The declared value now reaches Docker unchanged.

A caller that writes `$$` for a literal `$` in a `HostCapabilityGrant`, in `storagePaths` or in `projectDir` must now write `$`. A grant that relied on compose filling in a host variable must read that variable itself.
