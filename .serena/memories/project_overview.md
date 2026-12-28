# Project overview
Unstyled lets an app bring its own login UI to Keycloak 26. It is a provider and two JAX-RS filters, shipped in one JAR that runs inside Keycloak. The provider serves the login steps as JSON (`json-login-v1`) to a login SPA and hands browsers off to it. The request filter (`ActionTokenRequestFilter`) hands off mailed action-token links. The response filter (`TerminalResponseFilter`) turns a login's last step into `{"redirect"}` or `{"formPost"}` for JSON clients. OIDC and SAML clients talk to Keycloak as usual. `docs/architecture/responsibilities.md` says what Unstyled owns and what belongs to Keycloak or the deployment.

## Pieces
- `keycloak/providers/login-json`: the source of the provider and filters (Java 21, Gradle). `keycloak/providers/unstyled-keycloak-<minor>` builds it once per supported Keycloak minor, with version differences in a `src/compat-<version>` folder that each module selects (26.8 uses `compat-26.7`). `JsonLoginFormsProvider` overrides the `freemarker` LoginFormsProvider. The provider and filters act only where the login theme sets `unstyledJson=true` (the bundled `unstyled` theme does); the client's theme wins over the realm's, except that the action-token filter judges by the realm. `JsonPageRouter` declares the pages a SPA renders (`handoff: "spa"`). For any other page, the realm's page fallback decides: the `unavailable` error (default), or Keycloak's own HTML (`handoff: "browser"`).
- `packages/client`: the TypeScript client helper for login pages; the release workflow publishes it to npm.
- `packages/contract`: the contract's JSON schema and the TypeScript types generated from it (not published).
- `examples/react-login`: a React login page built on the client helper.
- `e2e`: the Playwright suite, its fixtures (login SPA, relying party), the realm imports and the nginx edge config.
- `compose/`: the development and test stack. It is not a production deployment; `docs/production.md` covers that.

## Key docs
- `CONTRIBUTING.md`: setup, repository layout, tests and pull requests.
- `docs/contracts/json-login-v1.md` and `packages/contract/schema/json-login-v1.schema.json`: the JSON contract.
- `docs/architecture/threat-model.md`: the six guarantees, the tests for each, their limits, and what is not covered.
- `docs/architecture/saml-support-matrix.md`: what the SAML tests cover and leave out.
- `docs/configuration.md`: every setting.
