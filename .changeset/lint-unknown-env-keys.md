---
"@launchfile/sdk": minor
---

`launchfile validate` warns when an object-form `env:` entry carries a key the format does not define, such as `exmaple:` (#438). The schema drops such a key without an error, so the file looked clean and the key had no effect. The warning names the variable, the key and the known keys. It covers top-level and per-component `env:`, and it does not change `valid` or the exit code. New export: `lintUnknownEnvKeys(raw)`, which mirrors `lintUnknownStorageKeys(raw)`.
