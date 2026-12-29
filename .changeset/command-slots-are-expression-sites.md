---
"@launchfile/sdk": minor
---

Command strings are expression sites, and a shell variable in one is written `$$NAME` (D-next, #779). New: `resolveCommand(command, context)` resolves one `commands.*` value or `health.command` and returns the references a provider must report. `validate` gains two warnings: a reference in a command that can never resolve, with the `$$` spelling (#227), and text after a reference's `|` that names no transform, in any field, such as `$app.url|wc`. `appEndpointReferences` now also returns the `$app.endpoints…` references in command strings. No value resolves differently.
