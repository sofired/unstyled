# Changelog

All notable changes to Unstyled are recorded here, newest first, in the
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) format. Versions follow
[docs/versioning.md](docs/versioning.md). To install, swap or roll back a
release, see [docs/releasing.md](docs/releasing.md).

## [Unreleased]

The first public release of Unstyled: bring your own login UI to Keycloak.
Unstyled runs inside Keycloak as a provider JAR with two JAX-RS filters. A realm
that selects the `unstyled` login theme serves its login pages as JSON, and your
own login SPA renders them. No UI and no Keycloak image ship with it, and the
realm stays standard OIDC and SAML.

**Start here.** To see a login work, run the [quick start](README.md#quick-start).
To install Unstyled in your own Keycloak, follow
[Installing a release](docs/releasing.md#install-or-upgrade). To build your login
page, read the [integrator guide](docs/integrator-guide.md) and the
[`json-login-v1` contract](docs/contracts/json-login-v1.md).

As a 0.x release, it is published as a GitHub prerelease. Before 1.0, a minor
release may change settings and defaults, and its release notes say what
([versioning](docs/versioning.md#before-10)).

### Added

- **JSON login pages.** For a realm that uses the `unstyled` theme, a client
  that asks for JSON gets each login page as a `json-login-v1` payload: its
  fields, messages and next steps, with a
  [JSON schema](docs/contracts/json-login-v1.md#machine-readable-schema). That
  covers sign-in, registration and the other login steps, down to the SAML
  POST-binding page and the device grant's code-entry page. A realm that uses
  another theme is untouched.
- **Keycloak's own messages, in the user's language.** Page titles,
  labels, button texts and messages are Keycloak's, so they follow the realm's
  locale and its message overrides. Each one also carries Keycloak's
  [message key](docs/contracts/json-login-v1.md#message-keys-for-labels-and-titles)
  where it has one, so your page can write its own text. To tell what a button
  or field does, match on `page`, field names and `submitName`, never on label
  text. When the realm has internationalization
  enabled, a [`locale`](docs/contracts/json-login-v1.md#locale) block names the
  page's language and the ones the user can switch to, and registering saves the
  page's language as the user's.
- **Browser hand-off.** When a browser opens a login page, or a realm's logout
  endpoint, Keycloak answers `303` to your login SPA and passes the page's path
  in the `flow` query parameter. Set the SPA's address before first use
  ([configuration](docs/configuration.md#the-spa-url)).
- **Two JAX-RS filters in the provider JAR:**
  - the first sends a browser that opens a mailed link (password reset, verify
    email) to your SPA before Keycloak uses the token;
  - the second answers a `fetch` that would be redirected out of the login flow
    with `{"redirect": "<url>"}`, or with `{"formPost": {"url", "fields"}}` for
    Keycloak's `form_post` page, so the SPA can finish the login itself.
- **A login client helper**, `@sofired/unstyled-keycloak-client` on npm. It
  loads each step, submits forms, finishes the login, and checks every URL it
  fetches, posts to or navigates to. See
  [its README](packages/client/README.md).
- **Fieldwork**, a [React example](examples/react-login/README.md) built on the
  client helper.
- **Page fallback** for a page the contract has no form for, such as a custom
  authenticator's own template: a structured `unavailable` error (the default),
  or Keycloak's own page
  ([configuration](docs/configuration.md)). When Keycloak's experimental
  `declarative-ui` feature is on, the admin console has a tab for it.
- **One provider JAR per supported Keycloak minor**, each compiled against that
  minor's latest patch: 26.6 (26.6.4), 26.7 (26.7.5) and 26.8 (26.8.4). Run
  26.8.4 or later on the 26.8 line: 26.8.3 and 26.8.4 fix security issues in
  Keycloak itself, including an account takeover (CVE-2026-127227). Download the
  JAR for your minor from this release's assets, and check it against
  `SHA256SUMS`.

### Security

Unstyled makes these guarantees for the responses it handles. Each one's tests
and limits are in the [threat model](docs/architecture/threat-model.md).

- `flow` and every hand-off `Location` are a path and query, never an origin,
  so a forged `Host` or `X-Forwarded-Host` cannot change where a browser is sent.
- No response carries an `X-Unstyled-*` header.
- Each hand-off, `{"redirect"}` and `{"formPost"}` response carries one
  `Cache-Control` line, with `no-store`.
- Every spelling of the action-token path that Keycloak routes is handed off.
- If a filter fails, Keycloak's own response goes out unchanged.
- A JSON payload carries only the fields its page needs. An echoed submission
  drops any key containing `password`, `secret`, `token` or `credential`, and
  only the TOTP setup page carries the TOTP secret, as Keycloak's own page does.

A failed login also doesn't tell a caller whether the account exists: an unknown
username, a locked account and a wrong password get the same answer, unless you
give Keycloak's locked message its own text
([messages and errors](docs/contracts/json-login-v1.md#messages-and-errors)).

### Known issues

- In a browser, a SAML single logout reaches your SPA for its first step only;
  Keycloak's own pages show the later hops. A client that drives the logout
  with `fetch` gets every step as JSON
  ([single logout](docs/architecture/saml-support-matrix.md#single-logout)).

[Unreleased]: https://github.com/sofired/unstyled/commits/main
