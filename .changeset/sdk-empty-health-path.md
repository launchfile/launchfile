---
"@launchfile/sdk": patch
"@launchfile/docker": patch
"@launchfile/macos-dev": patch
---

An empty `health.path` reads as absent in every provider (#745). `readLaunch` drops it, so `path: ""` beside a `command` now runs the command on docker and macos-dev; before, both probed the root URL and ignored the command. `health: ""` reads as a declared check with no path, so it still overrides an inherited check. The AWS provider already read an empty path as absent, and its output does not change.
