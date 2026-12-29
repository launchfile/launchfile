---
"@launchfile/sdk": patch
---

Inherited `platform`, `host`, and `build.args`/`build.secrets` are now copied per component (#675). Before, every component that inherited one of them from the top level held the same array or object, so changing it on one component changed the others. Which value a component gets is unchanged (D-25).
