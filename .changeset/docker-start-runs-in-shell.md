---
"@launchfile/docker": patch
---

The Docker provider now runs `commands.start` through a POSIX shell, as SPEC.md § Command interpretation requires. It writes the compose `command:` as `["sh", "-c", <start>]`. Before, it wrote a plain string, and compose split that string on whitespace. A start command with `&&`, a pipe, a redirection or a quoted argument lost everything after the first word that compose did not expect (#781).

The image's `ENTRYPOINT` is unchanged. It now receives `sh`, `-c` and the start command as its arguments. An entrypoint script that ends in `exec "$@"` runs the command as before. An image whose entrypoint is the app binary itself, such as `ntfy` or Keycloak's `kc.sh`, receives `sh` as its first argument and fails to start.
