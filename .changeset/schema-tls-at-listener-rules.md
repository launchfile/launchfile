---
"@launchfile/sdk": patch
---

The JSON Schema that `launchfile schema` prints now rejects a `provides` entry with `tls:` or `at:` whose `protocol` is `tcp` or `udp`, and one with `at:` that is not `exposed: true` (D-61, D-68, #470). `validate` already rejected these files, so its result does not change. An editor or CI check that uses only the JSON Schema now agrees with it on these rules.
