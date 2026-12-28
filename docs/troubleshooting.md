# Troubleshooting

Find what you see, then the cause and the fix. Each fix links to the setting in
the [configuration reference](configuration.md). For an error code from the
client helper, see
[its troubleshooting table](../packages/client/README.md#troubleshooting).

- [Where to look](#where-to-look)
- [I get Keycloak's HTML](#i-get-keycloaks-html)
- [The hand-off does nothing](#the-hand-off-does-nothing)
- [A filter failed and Keycloak's response went through](#a-filter-failed-and-keycloaks-response-went-through)
- [The `unavailable` page, or Keycloak's own HTML where a form should be](#the-unavailable-page-or-keycloaks-own-html-where-a-form-should-be)
- [A client rejects the token's issuer](#a-client-rejects-the-tokens-issuer)
- [The `unstyled` theme isn't listed](#the-unstyled-theme-isnt-listed)
- [CORS errors, or the SPA loses its session](#cors-errors-or-the-spa-loses-its-session)

## Where to look

Unstyled runs inside Keycloak, so its messages are in Keycloak's log. The
filters write under the logger `io.sofired.unstyled.loginjson.filters`. Each
distinct filter message is written once, and after 100 distinct messages the
filters log nothing more until Keycloak restarts. The browser hand-off's
missing-URL warning has a separate budget of 50 on the same logger. The
theme and render warnings (`Unable to resolve the login theme`, `Failed to
render login form JSON`) come from the provider's own logger, not the filters',
so search the whole log for them. No filter line carries a URL's query, a
`flow` value or a token.

Everything between the browser and Keycloak (TLS, forwarded headers, timeouts,
limits, a `4xx` or `5xx` that carries no JSON) is your edge's or Keycloak's:
start from [production](production.md#what-keycloak-and-your-edge-own).

## I get Keycloak's HTML

**Symptom.** A JSON client gets Keycloak's HTML where it expected a login page,
or a browser is shown Keycloak's own page instead of your SPA.

**Cause.** The realm isn't using the provider: its login theme isn't
`unstyled` (or a theme extending it), or the JAR isn't built into Keycloak.
With any other theme the provider and its filters do nothing, by design.

**Fix.**
1. Set the realm's **Login theme** to `unstyled`. A custom theme must extend it
   (`parent=unstyled`), and so must a theme set on a client (its `login_theme`
   attribute overrides the realm's, except for mailed links). See
   [the login theme](configuration.md#login-theme-unstyled-and-unstyledjson).
2. If `unstyled` isn't offered, [register the JAR](#the-unstyled-theme-isnt-listed).
3. Look in Keycloak's log for `Unable to resolve the login theme for realm ...`.
   It is logged once per realm, when the theme can't be resolved at all.

If only some steps are Keycloak's, see
[the `unavailable` page](#the-unavailable-page-or-keycloaks-own-html-where-a-form-should-be).

## The hand-off does nothing

**Symptom.** A browser that opens a login page, or a mailed link (a password
reset, an email verification), gets Keycloak's page and is not sent to your SPA.

**Cause and fix.** Keycloak's log says why, in one of these lines.

| Log line | Cause and fix |
| --- | --- |
| `SEVERE` `The login UI URL from <setting> <reason>: the hand-off to the login SPA is off for it, and Keycloak's own response goes out` | The SPA URL is invalid, and the reason says how: for example it has a query, is under `/realms/`, or is on another origin. An invalid value turns the hand-off off; it does not fall through to a lower setting. The line names the setting, not the realm, and never the value, so when the setting is the realm attribute `unstyled.loginUiUrl`, check it in every themed realm. Fix that setting. See [the SPA URL](configuration.md#the-spa-url). Logged once. |
| `WARNING` `Realm <name> uses the unstyled login theme but has no login UI URL (...)`, or `The action-token hand-off: realm <name> uses the unstyled login theme but has no login UI URL, so its mailed links are not handed off` | No SPA URL is set for the realm, in any of the three places. Set one. Until then a scanner that follows a mailed link reaches Keycloak and spends the token. Logged once per realm. |
| `WARNING` `A login page's resume URL is not on Keycloak's frontend origin under its realms path: no hand-off to the login SPA. Check Keycloak's hostname settings.` | The URL Keycloak built for the page isn't on the origin it believes is public. Fix `KC_HOSTNAME` and the forwarded headers: see [a client rejects the token's issuer](#a-client-rejects-the-tokens-issuer). |

With none of these in the log:
- The realm's login theme isn't `unstyled`: see
  [I get Keycloak's HTML](#i-get-keycloaks-html). A mailed-link hand-off looks
  at the realm's theme only, so a client's `login_theme` doesn't turn it on or
  off. A realm with no theme of its own follows the server default
  (`--spi-theme--default`).
- The request wasn't a browser navigation. A client that asks for
  `application/json` gets JSON by design, and a request whose `Accept` doesn't
  list `text/html` isn't handed off.
- Your edge drops or rewrites `Accept`, so the provider can't tell a browser
  from a JSON client. See
  [what your edge must not break](production.md#what-your-edge-must-not-break).
- The page is one the SPA doesn't render (for example a result page, or one
  with the fallback on): see
  [the `unavailable` page](#the-unavailable-page-or-keycloaks-own-html-where-a-form-should-be).
- Keycloak was not restarted after a variable changed. Realm attributes apply
  on the next render; variables only at start.

## A filter failed and Keycloak's response went through

**Symptom.** A `WARNING` in Keycloak's log of the form:

```
The terminal redirect and form_post translation failed (java.lang.IllegalStateException at ...); Keycloak's response goes out unchanged
```

The line can instead begin `The action-token hand-off` (ending `the request goes
to Keycloak unchanged`) or `The browser hand-off`. The parentheses hold the
exception's class and its first stack frame, never its message.

**Cause.** One of Unstyled's filters threw. A filter that fails doesn't turn a
working login into an error: Keycloak's own response, or the request as it
arrived, goes through. The effect is that this one step isn't translated
(a JSON client gets Keycloak's redirect or form instead of `{"redirect"}` or
`{"formPost"}`) or handed off.

**Fix.** Report it with the line, the Keycloak version and the provider JAR's
version. If it started after a Keycloak upgrade, run through the
[upgrade checklist](keycloak-upgrade-checklist.md); the filters depend on
behaviour Keycloak doesn't document.

## The `unavailable` page, or Keycloak's own HTML where a form should be

**Symptom.** A step comes back as `page: "unavailable"` with `error`
`unsupported_page` or `incomplete_page`, or your SPA is sent to a Keycloak-styled
page you didn't build.

If every page is Keycloak's, not just one step, the provider isn't active for
the realm: see [I get Keycloak's HTML](#i-get-keycloaks-html).

**Cause.** The provider can't give the SPA a complete page: the realm's own
authenticator or required action renders its own template (`unsupported_page`),
or this render lacks something the submit needs (`incomplete_page`). What
happens next depends on the realm's
[page fallback](configuration.md#page-fallback): `none` (the default) shows the
`unavailable` page; `keycloak-html` hands the step to Keycloak's own HTML.

**Fix.**
- To keep the SPA in control, show the `unavailable` page's `messages`, and let
  the user start again from the application. `pageAlias` names the page.
- To let Keycloak render those steps, set the fallback to `keycloak-html`:
  the realm attribute `unstyled.pageFallback`, or `UNSTYLED_PAGE_FALLBACK` or
  `UNSTYLED_PAGE_FALLBACK_<REALM>` on Keycloak.
- If the fallback seems ignored, check Keycloak's log for
  `Ignoring unrecognised value`, and that you restarted Keycloak after changing
  a variable. The order the settings win in is under
  [Page fallback](configuration.md#page-fallback).

A 5xx that carries `page: "unavailable"` with `error: "render_failed"` is the
provider's own failure: the render failed. See the
[integrator guide](integrator-guide.md#errors) and Keycloak's log.

## A client rejects the token's issuer

**Symptom.** An OIDC client rejects Keycloak's tokens or discovery document with
an issuer mismatch, or redirects point at the wrong host.

**Cause.** Keycloak built its URLs at an origin other than the one clients use.

**Fix.** Check these in order, then restart Keycloak:
1. `KC_HOSTNAME` is the public origin clients use, in scheme, host and port
   ([Hostname guide](https://www.keycloak.org/server/hostname)).
2. `KC_PROXY_HEADERS` is set for the headers your edge sends, and
   `KC_PROXY_TRUSTED_ADDRESSES` is your edge's exact address, so Keycloak
   believes them ([Reverse proxy guide](https://www.keycloak.org/server/reverseproxy)).
   The Compose files give the edge a fixed address; see
   [Compose files](production.md#compose-files).

Then check the issuer at
`<public origin>/realms/<realm>/.well-known/openid-configuration`.

## The `unstyled` theme isn't listed

**Symptom.** `unstyled` isn't offered under the realm's **Login theme**.

**Cause.** The provider JAR isn't registered with Keycloak. There is one JAR per
Keycloak minor, and it must match the minor you run. See
[Keycloak version](../README.md#keycloak-version).

**Fix.** Copy the JAR for your Keycloak minor into `providers/` and run
`kc.sh build`. To diagnose only, never in production, start Keycloak without
`--optimized`, which builds at every start. Then select the theme.
If `start --optimized` exits with "A provider JAR was updated since the last
build", run `kc.sh build` again. See
[Installing a release](production.md#installing-a-release).

## CORS errors, or the SPA loses its session

**Symptom.** The browser blocks the login SPA's `fetch` calls with a CORS error,
or the auth-session cookies don't come back.

**Cause.** The SPA is hosted on another origin than Keycloak's. Keycloak's
auth-session cookies are first-party only on its own origin, and a client's Web
Origins setting doesn't apply to login pages. There is no cross-origin mode.

**Fix.** Serve the SPA on Keycloak's origin: route a path such as `/login/*` at
your edge to wherever the SPA is hosted, and set the SPA URL to a path on that
origin. See [same-origin hosting](integrator-guide.md#same-origin-hosting) and
[`e2e/edge/nginx.conf`](../e2e/edge/nginx.conf).
