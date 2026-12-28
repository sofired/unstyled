# @sofired/unstyled-keycloak-contract

The machine-readable half of the `json-login-v1` contract that the Unstyled
Keycloak login provider speaks to login clients:

- `schema/json-login-v1.schema.json`, the JSON Schema every login payload
  validates against;
- `schema/spa-page-aliases.json`, the pages the provider hands to the login SPA;
- `src/json-login-v1.ts`, TypeScript types generated from the schema, exported
  as the package's types (`import type { JsonLoginPayload } from
  "@sofired/unstyled-keycloak-contract"`). It needs `moduleResolution`
  `bundler`, `node16` or `nodenext`. The package has no runtime code, so
  import it only with `import type`: a value import does not resolve.

The prose contract, with the page tables and the rules behind the schema, is
[docs/contracts/json-login-v1.md](../../docs/contracts/json-login-v1.md).

Three builds read the schema files: the provider's Gradle tests take the schema
directory as a test resource, the e2e suite validates the payloads it records
against it, and the repository's checks compare the page list with the contract.

## The generated types

Never edit `src/json-login-v1.ts`. After a change to the schema, regenerate it
and commit the result:

```bash
npm run generate:types --workspace @sofired/unstyled-keycloak-contract
```

`check:types` fails when the file differs from what the schema generates; CI
runs it. `typecheck` and `test` cover the generator:

```bash
npm run check:types --workspace @sofired/unstyled-keycloak-contract
npm run typecheck --workspace @sofired/unstyled-keycloak-contract
npm test --workspace @sofired/unstyled-keycloak-contract
```

## Publishing

The package is private and is not published.

The client helper, [`packages/client`](../client/README.md), bundles these types
into its own build as `dist/json-login-v1.d.ts`, so nothing it builds imports
this package.
