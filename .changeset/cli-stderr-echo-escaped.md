---
"launchfile": patch
"@launchfile/sdk": patch
"@launchfile/docker": patch
"@launchfile/macos-dev": patch
---

CLI errors that repeat a command-line argument, a URL, or a value read back from saved state now escape it (#695, D-73). This covers targets and paths, `--storage`, `--components`, `--name`, `--url` and `--schema-path` values, every field of an ambiguous-deployment listing, and the component and volume names in the unknown-component and operator-storage refusals. ANSI escapes and other control characters are removed, a newline or tab prints as `\n` or `\t`, and a literal backslash prints doubled, so a hostile value cannot forge an output line or rewrite the terminal. Exit codes are unchanged, and messages differ only where a value holds one of those characters.
