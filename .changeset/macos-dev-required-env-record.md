---
"@launchfile/macos-dev": minor
"launchfile": patch
---

An unsupplied `required:` variable now refuses a native launch with a `LaunchError` instead of exiting the process (#663, D-52). `launchUp` throws the newly exported `UnsuppliedRequiredEnvError`, whose failure record is in phase `resolve` and names each blocking component and variable, never a value. `launchfile up --native` writes that record, prints the same message as before and exits 1, so `launchfile diagnose` reports the refusal instead of an older, unrelated failure. The standalone `launch up` prints the same message and exits 1 as before.
