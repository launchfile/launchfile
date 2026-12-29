---
"@launchfile/sdk": minor
"@launchfile/docker": patch
"@launchfile/aws": patch
"@launchfile/macos-dev": patch
---

`$components.<name>.url` takes its scheme from the sibling's effective protocol (#391, D-66 rule 3). An `https` listener gives `https://`, a `ws` listener gives `ws://`, and a `tcp`, `udp` or `grpc` listener has no `url`, so the reference resolves to the empty string. Before, docker, aws and macos-dev wrote `http://` for every protocol, such as `http://db:5432` for a postgres component. Docker already gave `https://` under an active certificate and still does. `host` and `port` do not change. A file that reads `url` from a `tcp`, `udp` or `grpc` sibling should build the address from `$components.<name>.host` and `$components.<name>.port`.

`@launchfile/sdk` exports the shared helper, `primaryEndpointProperties(entry, host, activeCertificates?, port?)`.
