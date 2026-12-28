# Security invariants
`docs/architecture/threat-model.md` is the source of truth. Each guarantee lists its tests and its limit. The ones easiest to break by accident:
- The SPA hand-off is `?flow=<path>`, never a full URL. The SPA resolves it against its own origin and checks it again.
- The provider emits no `X-Unstyled-*` header, and the filters strip any that appears on a response they translate.
- A filter that fails leaves Keycloak's response as it was (guarantee 5; the threat model has its limits).

`docs/production.md` lists what Keycloak and the deployment own. `docs/integrator-guide.md` lists the headers the login SPA must send. Unstyled adds no checks for either.
