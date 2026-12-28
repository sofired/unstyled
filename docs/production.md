# Production deployment

Unstyled runs inside your Keycloak, so a production deployment is a Keycloak
deployment. This page covers what the provider needs from it, the few things
your edge must not break, where each of the other duties lives in Keycloak's
documentation, how to install a release, and the Compose files that show the
setup. The provider's own settings are in the
[configuration reference](configuration.md). Who owns what is in
[What Unstyled owns](architecture/responsibilities.md).

## What the provider needs

- **One origin for Keycloak and the login SPA.** Keycloak's auth-session
  cookies are first-party only on its own origin, and the hand-off sends a
  browser to a path on that origin. The SPA is served at a path such as `/login`.
- **A public origin Keycloak knows.** The provider builds its hand-offs as paths
  and checks an absolute SPA URL against Keycloak's frontend origin, so a forged
  `Host` can't move them. Keycloak knows that origin from its hostname settings;
  the Compose files fix `KC_HOSTNAME`, and the
  [Hostname guide](https://www.keycloak.org/server/hostname) covers the
  options.
- **The SPA URL set for every realm that uses the theme**, as
  [`UNSTYLED_LOGIN_UI_URL`](configuration.md#the-spa-url) or the realm
  attribute. Without it, mailed links are not handed off: a scanner that follows
  one reaches Keycloak and spends the token. The provider logs a warning, once
  per realm.
- **The JAR built into the image.** Copy it to `providers/`, run `kc.sh build`,
  then `start --optimized`. Select the [`unstyled` login
  theme](configuration.md#login-theme-unstyled-and-unstyledjson) on each realm.
  Keycloak's [Configuring Keycloak](https://www.keycloak.org/server/configuration)
  guide covers the build step.

## What your edge must not break

Everything else the edge does is yours. These are the things that would undo
what the provider promises:

- **Don't cache `/realms/*`, and don't add a second `Cache-Control` line to a
  response.** Each hand-off and translated response carries exactly one
  `Cache-Control` line, normally `no-store`. If a filter fails, Keycloak's own
  single line goes out instead and the failure is logged (see
  [troubleshooting](troubleshooting.md#a-filter-failed-and-keycloaks-response-went-through)).
- **Forward `Accept` and cookies.** `Accept` is how the provider tells a browser
  from a JSON client; the auth-session cookie is how a step finds its session.
- **Serve `/login` (or your SPA's path) on Keycloak's origin**, not on another
  host.
- **Don't rewrite `Location`.** A hand-off is a path, and the browser resolves
  it against the origin it is on.

[`e2e/edge/nginx.conf`](../e2e/edge/nginx.conf) is the smallest edge that does
this, and the worked example. It isn't a deployment: it ends no TLS and sets no
limits.

## What Keycloak and your edge own

One line each, with the page that covers it.

| Duty | Where to read |
| --- | --- |
| Forwarded headers, `KC_PROXY_HEADERS`, and trusting only your edge's exact address (`KC_PROXY_TRUSTED_ADDRESSES`) | [Reverse proxy guide](https://www.keycloak.org/server/reverseproxy) |
| TLS, and `https://` for the public origin | [TLS guide](https://www.keycloak.org/server/enabletls) |
| Which paths and realms the public can reach, including `/admin` and the `master` realm | [Reverse proxy guide](https://www.keycloak.org/server/reverseproxy#_exposed_path_recommendations), "Exposed path recommendations" |
| Request header and body limits, timeouts, connection settings | [All configuration](https://www.keycloak.org/server/all-config) for Keycloak's, your edge's own documentation for the edge's |
| Rate limiting by client address. Keycloak's own brute-force detection is per user | [Server administration guide](https://www.keycloak.org/docs/latest/server_admin/index.html#password-guess-brute-force-attacks), "Brute force attacks" |
| Audience validation in the APIs that accept your tokens | [Server administration guide](https://www.keycloak.org/docs/latest/server_admin/index.html#audience-support), "Audience support" |
| Client-certificate headers: isolate Keycloak so only your edge reaches it, and have the edge overwrite the headers | [Reverse proxy guide](https://www.keycloak.org/server/reverseproxy#_enabling_client_certificate_lookup), "Enabling client certificate lookup" |
| Passing `Accept-Language` and the `KEYCLOAK_LOCALE` cookie, which Keycloak reads to choose the page's language | [Server administration guide](https://www.keycloak.org/docs/latest/server_admin/index.html#_user_locale_selection), "User locale selection" |
| Compression: keep it off `/realms/*` | your edge's own documentation |

The SPA's side (checking `flow`, posting only to URLs from the responses) is in
the [integrator guide](integrator-guide.md#the-login-spa-security-contract).

## Installing a release

A release has the provider JARs, one per supported Keycloak minor, with their
sources JARs and a `SHA256SUMS` file. These steps install the JAR in your own
Keycloak; Unstyled doesn't distribute one. A GitHub release is created only after
its release gate passes. The
[client helper](../packages/client/README.md#install) for your login SPA is
published to npm at the same version.

1. **Get the JAR for your Keycloak's minor.** Download it from a release's
   assets: `unstyled-keycloak-<minor>-<version>.jar`, for example
   `unstyled-keycloak-26.6-1.2.0.jar`. Each is compiled and tested against that
   minor. Download the release's `SHA256SUMS` too, and check the JAR with
   `sha256sum --ignore-missing -c SHA256SUMS`. Or build one yourself: run
   `cd keycloak && ./gradlew jar -PreleaseVersion=<version>`; it writes one JAR per minor to
   `keycloak/providers/unstyled-keycloak-<minor>/build/libs/`.
2. **Copy it into Keycloak's `providers/` directory**, and run
   `kc.sh build` ([Registering provider
   implementations](https://www.keycloak.org/docs/latest/server_development/index.html)).
   Pass the same build-time options you start with, such as `--db=postgres`,
   and `--health-enabled=true` if you probe health. The Unstyled pages need no
   `--features` on Keycloak 26.6 to 26.8 ([Features](configuration.md#features)).
3. **Start with `kc.sh start --optimized`.**
4. **Select the `unstyled` login theme** on each realm that should serve JSON.
5. **Set the SPA URL**: [`UNSTYLED_LOGIN_UI_URL`](configuration.md#the-spa-url)
   on Keycloak, or the realm attribute `unstyled.loginUiUrl`.
6. **Check it worked.** Open an authorization request for a realm using the
   theme:
   `<origin>/realms/<realm>/protocol/openid-connect/auth?client_id=<client>&response_type=code&redirect_uri=<uri>`.
   With `Accept: application/json` it answers with a payload that carries
   `"contractVersion": "json-login-v1"`. In a browser (`Accept: text/html`) it
   answers `303` to the SPA, `<spa path>?flow=...`. If either is Keycloak's
   own page, see [troubleshooting](troubleshooting.md#i-get-keycloaks-html).

A start that exits with Keycloak's "A provider JAR was updated since the last
build" means the JAR changed after the build: run `kc.sh build` again.

To bake the provider into your own image, [`keycloak/Dockerfile`](../keycloak/Dockerfile)
is a working example, and the image the Compose stack builds. For an upgrade
or a rollback, see [what an upgrade promises](versioning.md#what-an-upgrade-promises).

## Compose files

[`docker-compose.production.yml`](../docker-compose.production.yml) is a
production-shaped example. Copy [`production.env.example`](../production.env.example)
to `production.env`, fill it in, and start it as the file's header shows. It
is Keycloak and PostgreSQL only: the edge is yours.

- Keycloak starts with `--optimized` from the image `keycloak/Dockerfile` builds,
  with a fixed `KC_HOSTNAME`.
- Its port is published on loopback only, for a TLS-terminating load balancer on
  the same host.
- The management port (9000, health and metrics) is not published; see
  Keycloak's [management interface guide](https://www.keycloak.org/server/management-interface).
- `KC_PROXY_TRUSTED_ADDRESSES` is the network gateway, the one address traffic
  to the published port arrives from. It is set from `UNSTYLED_TRUSTED_PROXIES`
  in `production.env`. With a load balancer on another host, set that variable to
  its exact addresses and change the file's `127.0.0.1` port binding to an
  address the load balancer can reach.
- Passwords have no defaults, and the file refuses to start without them.

`compose/docker-compose.yml` is not a production deployment: it runs `start-dev` with
`admin`/`admin`, the e2e test realm and fixture mounts, behind the nginx edge
on `http://localhost:3000`. `compose/docker-compose.override.yml` is a dev-only addition: it
publishes Keycloak's port, adds Mailpit (`http://localhost:8025`, loopback
only) to catch the mail Keycloak sends, such as action-token links, and adds
the quick start's demo app (`http://localhost:4000`).
