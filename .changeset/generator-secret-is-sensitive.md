---
"@launchfile/sdk": patch
---

An `env:` entry with `generator: secret` now normalizes to `sensitive: true`, as D-18 states (#457). Before, it stayed unset unless the file also said `sensitive: true`, so a consumer that read `sensitive` alone did not treat the value as a secret. `writeLaunch` leaves the flag out beside `generator: secret`, because the generator implies it. `generator: port` and `generator: uuid` are unchanged.
