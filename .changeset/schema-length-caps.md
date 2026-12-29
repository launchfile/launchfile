---
"@launchfile/sdk": patch
---

The JSON Schema shipped in the package states the length caps the parser already enforces: `maxLength` on every capped string and `maxItems: 64` on `keywords` (#439). Parsing is unchanged. A tool that validates against the schema alone now rejects the same over-long values `readLaunch` does.
