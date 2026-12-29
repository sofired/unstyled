# Working on the provider

How the provider is built, and what to update with a configuration or contract
change. To add or drop a Keycloak minor, follow the
[Keycloak upgrade checklist](../keycloak-upgrade-checklist.md).

## How it is built

The provider is built once per supported Keycloak minor, as its own module and
artifact. The modules share their source,
`keycloak/providers/login-json/src`; the few Keycloak calls whose shape differs
between minors live in small compat folders beside it (`src/compat-26.6`,
`src/compat-26.7`), named for the Keycloak version that changed them. Each
module compiles the shared source plus one compat folder against its own
Keycloak release, so every supported version is checked by the compiler, and
declares Keycloak as provided (`compileOnly`), never as a runtime dependency.
A module is just its Keycloak version and compat folder
(`keycloak/providers/unstyled-keycloak-26.8/build.gradle.kts`); the rest is the
`unstyled.keycloak-provider` convention plugin in `keycloak/buildSrc`.

The Compose stack builds the Keycloak image from `keycloak/Dockerfile`, which
compiles the provider for the Keycloak it runs and bakes it in (`./gradlew
providerJar -PkeycloakVersion=<v>`: that minor's module, or the nearest one,
compiled against `<v>`), so there is no host-side JAR to build or go stale.
The e2e stack mounts one extra JAR over that image, the e2e fixtures
(`keycloak/providers/e2e-fixtures`: a custom required action, and a switch that
makes a filter fail on request, both for the e2e suite only, never shipped in an
image or a release); build it with `./gradlew
:providers:e2e-fixtures:jar` before starting the e2e stack. The e2e suite's
setup fails early, with a message saying so, if Keycloak is not serving the
JSON login contract.

## Changing configuration

A new, renamed or removed environment variable, or a change to a default or a
startup refusal, updates [docs/configuration.md](../configuration.md) in the
same pull request. The provider is configured through Keycloak: realm
attributes and `UNSTYLED_*` environment variables, which the reference lists
with their defaults and the refusals they can cause.

A new name is either public or internal. A public one goes in the configuration
reference and in [What 1.0 freezes](../versioning.md#what-10-freezes); an
internal one goes in the `INTERNAL` list in
[`check-frozen-names.mjs`](../../e2e/scripts/check-frozen-names.mjs), with what it
is for. The check finds a name by its prefix, so start every new one with
`UNSTYLED_`, `unstyled.` or `unstyled` followed by a capital letter, and write it
out in one string. Run it with `npm run check:frozen-names --workspace
@sofired/unstyled-e2e`.

## Changing the JSON login contract

The [JSON login contract](../contracts/json-login-v1.md), its
[schema](../../packages/contract/schema/json-login-v1.schema.json) and the provider
change together. A change that adds a page alias:

- adds its row to the contract's alias tables in
  `docs/contracts/json-login-v1.md`, and to
  [Page coverage](../contracts/json-login-v1.md#page-coverage) with the e2e
  tests that reach it (a change to which tests reach an alias updates its row
  there too);
- adds the alias to the schema's `page` enum, with the page's own rules;
- for a page the SPA renders (`handoff: "spa"`), adds the alias to
  [`spa-page-aliases.json`](../../packages/contract/schema/spa-page-aliases.json).

Any other contract change updates the contract doc and the schema together,
and regenerates the types (see [Generated types](testing.md#generated-types)).

The checks hold you to the schema and SPA-list parts; the doc tables are on
you. `JsonContractSchemaParityTest` fails when an alias
the provider can emit is missing from the schema's `page` enum, or when
`spa-page-aliases.json` is not exactly the router's list of SPA-rendered
aliases. In CI, `check:payloads` fails when an alias in
`spa-page-aliases.json` never appears as `handoff: "spa"` in the e2e run, so
an SPA page needs e2e coverage (the script names each exemption with its reason;
`error` is one). See
[How the schema is enforced](../contracts/json-login-v1.md#how-the-schema-is-enforced).
