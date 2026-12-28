# Unstyled

**Bring your own login UI to Keycloak.**

Unstyled is a Keycloak login provider that serves login as **JSON to a custom
SPA** instead of Keycloak's themed HTML. It runs inside Keycloak, as a provider
JAR with two JAX-RS filters, and the realm stays standard OIDC and SAML.

**No UI ships with Unstyled, and no Keycloak image.** You write the login SPA
that renders the JSON contract, and you run your own Keycloak with the provider
JAR installed. A [client helper](packages/client/README.md) can do the SPA's
plumbing: fetching each step, posting forms and checking the URLs. The
[Fieldwork React example](examples/react-login/README.md) shows how a
custom login UI uses that helper.

- **What keeps working, unchanged:** every flow Keycloak owns. Unmodified OIDC
  clients complete Authorization Code + PKCE, SAML SSO and single logout, the
  OAuth grants and the Account REST API run in Keycloak as before.
- **What changes:** only the pages a user sees. Sign-in, registration and the
  other login steps reach your SPA as JSON, down to the SAML POST-binding page
  and the device grant's code-entry page. A step JSON can't carry fails closed
  with an `unavailable` error, or shows Keycloak's own HTML if the realm opts
  in.
- **What's off by default:** every login page. A realm answers JSON only
  after you select the `unstyled` login theme for it; other realms behave as
  stock Keycloak.
- **Known gap:** in a browser, your SPA renders at most the first step of a
  SAML single logout, and Keycloak's own pages show the middle hops
  ([details](docs/architecture/saml-support-matrix.md#single-logout)). A client that
  drives the logout with fetch gets every step as JSON. With a registered
  `post_logout_redirect_uri`, Keycloak redirects to your SPA when the chain
  ends ([how](docs/integrator-guide.md#logout));
  without one, the logout ends on Keycloak's page.

The [SAML support matrix](docs/architecture/saml-support-matrix.md) records what
each test covers and what is not tested yet.

## Quick start

Try a complete sign-in with Fieldwork, the React login example. You need Docker
with Compose 2.24.4 or later. From the repository root, run:

```bash
docker compose -f examples/react-login/compose.yml up --build --wait
```

The first build takes a few minutes. If another Unstyled stack is running, see
[how to switch stacks](examples/react-login/README.md#troubleshooting).

1. Open the [demo app](http://localhost:4000) and choose **Sign in**. The demo
   app starts the login and shows the result.
2. Sign in on **Fieldwork**, where the React UI renders Keycloak's steps. Use
   `testuser@example.com` and `testpassword`.
3. Back in the demo app, confirm it shows your email. **Sign out** returns
   you to the start page.

Stop the demo with:

```bash
docker compose -f examples/react-login/compose.yml down
```

The [React example guide](examples/react-login/README.md) walks through
registration and recovery. For raw JSON requests or the E2E test UI, see the
[contributor guide](docs/development/testing.md#inspect-the-json-contract). For deployment,
see the [production notes](docs/production.md).

## Building a login UI

You write the SPA; the [integrator guide](docs/integrator-guide.md) walks the
path from your app's OIDC request to the final `{"redirect"}`, and what the SPA
has to do on the way. The SPA is served on Keycloak's origin, by your own edge
routing a path (`/login`) to it. Unstyled adds no CORS headers, so a SPA on
another origin can't work
([same-origin hosting](docs/integrator-guide.md#same-origin-hosting)).

The [React example](examples/react-login/README.md) uses the
[client helper](packages/client/README.md) to render common sign-in steps and
group registration fields into two stages. The
[E2E test UI](e2e/fixtures/login-ui/README.md) exercises the broader contract
for conformance testing.

A login SPA must uphold a security contract: validate `flow`, post only to URLs
Keycloak's pages gave it, and send anti-framing headers. See
[The login SPA security contract](docs/integrator-guide.md#the-login-spa-security-contract)
and the threat model's
[guarantee 1](docs/architecture/threat-model.md#1-the-hand-off-passes-a-path-only).

## How it works

**Keycloak owns every flow.** Unstyled changes how its responses reach your SPA
and nothing about what Keycloak decides. It keeps no state of its own.

1. **A theme and JSON pages.** The provider in `keycloak/providers/login-json`
   bundles an `unstyled` login theme. A realm that selects it answers requests
   with `Accept: application/json` with a
   [`json-login-v1`](docs/contracts/json-login-v1.md) payload instead of HTML.
   Realms without the theme get stock Keycloak behavior.
2. **Browser hand-off.** When a browser navigation lands on a login page your
   SPA can complete, Keycloak answers `303` to the realm's login UI URL with
   `?flow=<resume path>`. Set that URL per realm or once for all realms
   ([configuration](docs/configuration.md)); the quick start's Compose file
   sets it. The SPA fetches that path as JSON, renders it and
   posts to the `actionUrl`. JSON clients are never handed off. A step the
   contract has no form for fails closed with an `unavailable` error unless the
   realm opts into Keycloak's HTML
   ([SPA hand-off](docs/contracts/json-login-v1.md#spa-hand-off),
   [Page fallback](docs/contracts/json-login-v1.md#page-fallback),
   [Page coverage](docs/contracts/json-login-v1.md#page-coverage)).
3. **Terminal-step translation.** When a JSON request would be redirected out
   of Keycloak's realms path (the client's `redirect_uri` with the code), a
   filter answers `200` with `{"redirect": <target>}`, or `{"formPost": ...}`
   for `response_mode=form_post`
   ([Terminal-step translations](docs/contracts/json-login-v1.md#terminal-step-translations)).
4. **Action-token hand-off.** A browser that opens a mailed link (reset
   password, verify email) is handed to the SPA by a second filter before
   Keycloak reads the token.
5. **SAML.** SAML flows run in Keycloak, including single logout, and the POST
   binding page is rendered as the
   [`saml-post-form`](docs/architecture/saml-support-matrix.md) JSON shape.

Unstyled makes six guarantees. The
[threat model](docs/architecture/threat-model.md) lists the tests that pin
each one and its limits, and
[What Unstyled owns](docs/architecture/responsibilities.md) explains the
boundary:

1. The hand-off passes a path only, never an origin.
2. No `X-Unstyled-*` header reaches a client.
3. Hand-off and translation responses carry `Cache-Control: no-store`.
4. Every spelling of the action-token path Keycloak routes is handed off.
5. A filter defect leaves Keycloak's response untouched.
6. A payload never discloses more than its page needs.

Keycloak and your edge own the rest: forwarded headers, TLS, path exposure,
limits, rate limiting and CORS.
[Production deployment](docs/production.md#what-keycloak-and-your-edge-own)
points each duty at Keycloak's documentation.

## Keycloak version

**Supported: the three most recent Keycloak minor releases, today
26.6–26.8,** each at its latest patch, whatever their major version. When
Keycloak ships a new minor, it is added and the oldest drops. Run the latest
patch of your minor, and move to the newest minor when you can.

The provider is built once per minor (`unstyled-keycloak-26.6`, `unstyled-keycloak-26.7`,
`unstyled-keycloak-26.8`), and you install the one for your Keycloak. How each
minor is tested, and the weekly run against the newest release, are in
[Supported Keycloak versions](docs/versioning.md#supported-keycloak-versions).
The Compose stack runs the newest by default (`KEYCLOAK_VERSION` in
[`.env`](.env)). Adding a minor follows the
[Keycloak upgrade checklist](docs/keycloak-upgrade-checklist.md).

## Installing a release

No release has been published yet; until one is, build from source as in the
quick start. A release publishes one provider JAR per supported Keycloak minor,
and the [client helper](packages/client/README.md#install) to npm at the same
version. You run your own Keycloak with the JAR installed. The steps, and the
settings Keycloak needs, are in
[Installing a release](docs/production.md#installing-a-release) and the
[configuration reference](docs/configuration.md).

## Documentation

- [Integrator guide](docs/integrator-guide.md) — building a login UI on the JSON contract, with the login SPA security contract.
- [Client helper](packages/client/README.md) — the npm package that does a login SPA's plumbing: quick start, framework recipes and reference.
- [Configuration reference](docs/configuration.md) — every environment variable and Keycloak-side setting, with defaults and startup refusals.
- [Production deployment notes](docs/production.md) — what the provider needs from a deployment, what your edge must not break, and the production Compose example. Read it before you deploy.
- [Troubleshooting](docs/troubleshooting.md) — Keycloak's HTML where JSON was expected, a hand-off that does nothing, and the log lines to look for.
- [What Unstyled owns](docs/architecture/responsibilities.md) — what is Unstyled's job, what is Keycloak's or your deployment's, and what the design depends on.
- [Threat model](docs/architecture/threat-model.md) — the six guarantees, the tests that pin them, their limits, and what is not covered.
- [JSON login contract](docs/contracts/json-login-v1.md) and its [schema](packages/contract/schema/json-login-v1.schema.json).
- [SAML support matrix](docs/architecture/saml-support-matrix.md) — SAML coverage and the `saml-post-form` shape.
- [Authenticator ordering semantics](docs/architecture/authenticator-ordering.md).
- [Versioning and upgrades](docs/versioning.md) — what the version numbers mean, the supported Keycloak minors, and what an upgrade promises.
- [Changelog](CHANGELOG.md) — what changed in each release.
- [Installing, swapping and rolling back a release](docs/releasing.md) — the operator runbook.
- [Security policy](SECURITY.md) — what is in scope, supported versions and how to report a vulnerability.

## Contributing

Contributions are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers how to
propose a change, what a pull request needs and the rules for using AI tools.
How to build and test Unstyled is in
[Building and testing](docs/development/testing.md).

## License

Apache License 2.0; see [LICENSE](LICENSE) and [NOTICE](NOTICE).

---

Keycloak is a trademark of The Linux Foundation. Unstyled is not affiliated with or endorsed by the Keycloak project.
