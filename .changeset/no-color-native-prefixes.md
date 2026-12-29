---
"@launchfile/macos-dev": patch
"launchfile": patch
---

`--no-color` and `NO_COLOR` now turn off the coloured `[<component>]` log prefixes of `launchfile up --native` and `launchfile dev`, and the prefixes are plain when stdout is not a terminal, so `launchfile up --native > run.log` writes no escape codes (#710). `launchUp` accepts a `noColor` option.
