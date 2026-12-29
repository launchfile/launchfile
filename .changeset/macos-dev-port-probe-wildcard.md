---
"@launchfile/macos-dev": patch
---

A host port counts as free only when both `127.0.0.1` and `0.0.0.0` accept a bind, and a `udp` endpoint is probed with a UDP socket (#704). The probe tried TCP on `127.0.0.1` alone, so a port that another process held on the wildcard address, as Docker Desktop does for a published container, was handed out again. This is the rule the docker provider applies. A component whose own process is still running keeps its saved port.
