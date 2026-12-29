---
"@launchfile/docker": minor
---

The health gate on `up` now gives each service the time its own healthcheck needs: `max(120s, start_period + retries × (interval + timeout))`, read from the healthcheck the provider writes (#574). Before, every service got a flat 120 seconds, so `launchfile up posthog` could fail while the app was still inside the window its Launchfile declares. A service with no healthcheck still gets 120 seconds. Each service has its own deadline, and the failure message names every service that ran out of time with its budget.

`launchToCompose` returns the emitted durations as `healthWindows`. `healthBudgetMs`, `HealthOutcome`, `StuckService` and `HealthWindow` are exported. `HEALTH_TIMEOUT_MS` keeps its value and is now the floor.

A `health` duration outside the Launchfile grammar, such as `1m30s`, now fails compose generation and names the component and field. Docker accepted that value before, although SPEC.md does not.
