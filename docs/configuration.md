# Configuration reference

Unstyled has two settings, both read by the provider inside Keycloak: where
the login SPA lives, and what to do with a page the SPA can't render. A realm
opts in by selecting a login theme, and a few Keycloak features are involved.
Nothing else needs configuring. Keycloak's own
settings (hostname, forwarded headers, TLS, limits) are Keycloak's, and
[production](production.md) points to the page for each.

[What 1.0 freezes](versioning.md#what-10-freezes) lists the names here that stay
the same from 1.0 until the next major version.

- [The SPA URL](#the-spa-url)
- [The login theme `unstyled` and `unstyledJson`](#login-theme-unstyled-and-unstyledjson)
- [Page fallback](#page-fallback)
- [Keycloak features](#features)

When a setting isn't working, see [Troubleshooting](troubleshooting.md).

## How the provider reads its settings

- **Environment variables are Keycloak's.** Set them on the Keycloak process,
  and restart it to change them. Nothing outside Keycloak reads them.
- **A realm attribute applies on the next render.** Set it through the admin
  REST API, `kcadm.sh` or realm import.
- **A blank value is unset.** Values are trimmed.
- **The first setting found wins**, from the most specific to the least:
  the realm's variable, the realm's attribute, the global variable.
- **`<REALM>` in a variable name** is the realm name upper-cased, with every
  character other than A-Z and 0-9 replaced by `_`: `test-realm` gives
  `UNSTYLED_LOGIN_UI_URL_TEST_REALM`. Realm names that differ only in those
  characters share a variable.

## The SPA URL

**Needed by every themed realm.** No default. Where Unstyled sends a browser
that lands on a login page, and a browser that follows a mailed link (a
password reset, an email verification): a `303` to the SPA, with the Keycloak
page it replaces in `?flow=`.

| Where | Name | Scope |
| --- | --- | --- |
| Environment variable | `UNSTYLED_LOGIN_UI_URL_<REALM>` | one realm |
| Realm attribute | `unstyled.loginUiUrl` | one realm |
| Environment variable | `UNSTYLED_LOGIN_UI_URL` | every realm with no setting of its own |

The order is the table's, top first.

**The value** is a path on Keycloak's own origin, such as `/login`, or an
absolute `http(s)` URL whose origin is Keycloak's public one (the one
`KC_HOSTNAME` gives). Only the path is kept: a hand-off is always a path on the
origin the browser is already on, so a realm admin can pick a path but never
another host. The value is refused when it:

- has user info, a query, a fragment, a `;`, a backslash, a space, a control or
  non-ASCII character;
- has an empty segment (`//`), a dot segment (`.` or `..`), or an encoded dot,
  slash, backslash, semicolon or NUL (`%2e`, `%2f`, `%5c`, `%3b`, `%00`);
- is under `/realms/`, `/admin/`, `/resources/` or `/.well-known/`, also under
  Keycloak's own base path and after percent-decoding;
- is an absolute URL on another origin, or an absolute URL at all when
  Keycloak can't tell its own origin (a path always works).

**An invalid value turns the hand-off off for that setting.** It does not fall
through to a lower one: a realm attribute that is wrong doesn't quietly use the
global variable. Keycloak's own page goes out, and the log has one `SEVERE`
line naming the setting and what is wrong with it, never the value. See
[the hand-off does nothing](troubleshooting.md#the-hand-off-does-nothing).

**A themed realm with no value at all** hands nothing off. The provider logs a
`WARNING`, once per realm. A scanner that follows a mailed link then reaches
Keycloak and spends the token, so set it for every realm that uses the theme.

The SPA must be served on Keycloak's origin: the auth-session cookies are
first-party only there. [Production](production.md#what-the-provider-needs) says
what that asks of the edge.

## Login theme `unstyled` and `unstyledJson`

**Required for JSON login and the hand-off, per realm.** Set the realm's
**Login theme** to `unstyled` (Realm settings, Themes in the admin console, or
`"loginTheme": "unstyled"` in the realm representation).

The provider JAR bundles the `unstyled` theme. Its `theme.properties` sets
`unstyledJson=true`, and that flag, not the theme's name, is what the provider
and its filters check. A theme that extends `unstyled` (`parent=unstyled`)
inherits the flag, so a custom child theme keeps JSON login. A client's
`login_theme` attribute overrides the realm's for that client, and the theme it
names needs the flag too; the exception is a mailed-link hand-off, which judges
by the realm's theme only. The theme is also the off switch: a realm whose
resolved login theme (the client's, else the realm's, else the server default,
`--spi-theme--default`) lacks the flag behaves as stock Keycloak. A realm with no
login theme of its own is active when the server default is `unstyled`.

If `unstyled` isn't offered as a login theme, the JAR isn't registered: see
[Installing a release](production.md#installing-a-release).

**Warns**, once per realm, when the realm's login theme can't be resolved:
`Unable to resolve the login theme for realm ...; the json-login-v1 contract is
inactive and Keycloak renders HTML`.

## Page fallback

**Optional.** Default: `none`. Values: `none` or `keycloak-html`, case-insensitive.

What happens when the provider can't give a JSON client a complete page: the
contract has no form for it (a realm's own authenticator or required action
rendering its own template), or the render lacks something the submit needs.

| Value | JSON client | Browser navigation |
| --- | --- | --- |
| `none` | the `unavailable` error | handed to the login SPA, which shows it |
| `keycloak-html` | `handoff: "browser"` with a `browserUrl` | Keycloak's own HTML |

`none` fails closed. `keycloak-html` opts in to Keycloak's server-rendered pages
for those steps, which your SPA doesn't style. The full behaviour is in
[Page fallback](contracts/json-login-v1.md#page-fallback).

| Where | Name | Scope |
| --- | --- | --- |
| Environment variable | `UNSTYLED_PAGE_FALLBACK_<REALM>` | one realm |
| Realm attribute | `unstyled.pageFallback` | one realm |
| Environment variable | `UNSTYLED_PAGE_FALLBACK` | every realm with no setting of its own |

The order is the table's, top first, and with none set the value is `none`.
With Keycloak's `declarative-ui` feature on, the admin console's realm settings
also have an [Unstyled tab](contracts/json-login-v1.md#admin-console-tab) that
edits the attribute and says which setting is in force.

**Unlike the SPA URL, an unrecognised value falls through.** It is logged as a
`WARNING` and skipped, so a typo never turns the fallback on:
`Ignoring unrecognised value "..." for ...; expected none or keycloak-html`.

## Features

Keycloak features are build-time options (`kc.sh build --features=...`, or
`KC_FEATURES` under `start-dev`). A runtime value that disagrees with a
build-time one is ignored by `start --optimized`.

| Feature | Needed for | Default in Keycloak 26.6-26.8 |
| --- | --- | --- |
| `recovery-codes` | the `recovery-codes` and `recovery-codes-config` pages | on |
| `update-email` | the `update-email` page and the `UPDATE_EMAIL` required action | on |
| `declarative-ui` | the admin console's Unstyled tab for the page fallback | off (experimental) |

`recovery-codes` and `update-email` are on by default in Keycloak 26.6 to 26.8,
so a deployment needs no `--features` for them. Only `declarative-ui` is off,
and you turn it on only for the tab.

[`keycloak/Dockerfile`](../keycloak/Dockerfile) builds with `--db=postgres`,
`--health-enabled=true` (the health endpoint its Compose health check uses) and
`--features=recovery-codes,update-email`. It names the two default features
explicitly, which changes nothing on these minors. A realm that predates
`update-email` has to register the `UPDATE_EMAIL` required action itself; see
[the contract](contracts/json-login-v1.md).
