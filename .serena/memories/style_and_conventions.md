# Style and conventions
Java for the provider, TypeScript or JavaScript for the rest; CI scripts are shell. No formatter or linter is configured, so follow the surrounding code.

## General
- Comments, docs and test names describe how things work now. What changed belongs in `CHANGELOG.md`.
- A security-relevant change names the threat-model guarantee it affects in comments and test names (for example "Guarantee 1") and updates `docs/architecture/threat-model.md`.

## TypeScript
- ESM, strict, ES2022, double quotes and semicolons.
- Unit tests are `*.test.ts` (Vitest). In `e2e/`, `*.spec.ts` runs in the `api` project, which sends `Accept: application/json`, and `*.browser.spec.ts` runs in the `chromium` project.

## Java
- Package `io.sofired.unstyled.loginjson`; Gradle Kotlin DSL.
- Page-specific builders (`JsonBasicPageBuilder`, `JsonAuthenticatorPageBuilder`) build the payloads. A page joins the `handoff: "spa"` set in `JsonPageRouter` only together with a builder that emits every field Keycloak's template submits, and end-to-end coverage.
- Where the login theme doesn't set `unstyledJson=true`, Keycloak's behaviour stays unchanged.
- Check Keycloak's behaviour against the running version or its source, not from memory.
