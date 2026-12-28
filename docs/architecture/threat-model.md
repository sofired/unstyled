# Threat model

Unstyled is the `login-json` provider and two JAX-RS filters, all in the
provider JAR and running inside Keycloak. It opens no port and makes no outbound
request. The optional [client helper](../../packages/client/README.md#security-model)
runs in your login SPA, and its README lists the checks it makes; this page
covers the provider JAR. To report a vulnerability, see the
[security policy](../../SECURITY.md). [What Unstyled owns](responsibilities.md)
says who owns what.

## Trust boundary

The boundary is one origin: Keycloak, the two filters and the login SPA, served
together. Everything arriving from the network is untrusted, including
`Host`, `X-Forwarded-*` and every query string. Keycloak's own responses are
trusted: it has already checked `redirect_uri` against the client. The SPA is a
separate, cooperating component with its own
[security contract](../integrator-guide.md#the-login-spa-security-contract).

Unstyled makes six guarantees. Each is limited to what Unstyled's own response
handling could let someone get around, and each names the tests behind it and
its limit.

1. The hand-off passes a path only.
2. No `X-Unstyled-*` header reaches a client.
3. One `Cache-Control` line, `no-store`.
4. Every action-token spelling Keycloak routes is handed off.
5. A filter defect leaves Keycloak's response untouched.
6. A payload never discloses more than its page needs.

Each has a section below. Everything else is Keycloak's or your deployment's;
see [Not covered here](#not-covered-here).

The filters hand off and translate only for a request whose login theme sets
`unstyledJson=true`, as the `unstyled` theme does. The theme is the client's
`login_theme`, else the realm's, else the server default; the action-token
filter judges by the realm.

## 1. The hand-off passes a path only

**Attack and mitigation.** A forged `Host` or `X-Forwarded-Host`, or a hostile
mailed query, could point the hand-off at another origin or make the SPA post
credentials elsewhere. `flow` and the hand-off `Location` are a path plus query
that starts with a single `/`. No origin is emitted. A hand-off from a login
page carries no `session_code` or `execution`. The action-token hand-off's
`flow` carries the mailed link's own query unchanged, including its `key` and
`execution`, and the `Location` percent-encodes that `flow` as one value.

**Tests.** `e2e/guarantees.spec.ts` ("Guarantee 1", "A realm's own login UI
URL" and the hostile queries of "Guarantee 4"); `BrowserHandoffTest`,
`LoginUiUrlTest`, `FrontendOriginTest`. The smoke script checks the action-token
hand-off under a spoofed `Host`, and the browser hand-off for its status and a
`/login?flow=` `Location`.

**Limit.** A realm admin can set the SPA path to any same-origin path outside
Keycloak's own (`/realms`, `/admin`, `/resources`, `/.well-known`). The SPA must
still check `flow` itself.

## 2. No `X-Unstyled-*` header reaches a client

**Attack and mitigation.** An internal marker could leak to a client. The
provider emits none, and the response filter strips any that appears on a
response it handles, including after a failure.

**Tests.** `e2e/guarantees.spec.ts`, "Guarantee 2" and its `afterEach`, which
fails any test in the file whose response carries one; the marker checks in
`JsonLoginFormsProviderTest`, `TerminalResponseFilterTest`, `FailOpenTest`.

**Limit.** The strip runs only on responses the filters handle.

## 3. One `Cache-Control` line, `no-store`

**Attack and mitigation.** A cache could keep a hand-off, a `{"redirect"}` or a
`{"formPost"}`, each of which can carry a code or a token link. Each carries
`no-store` in one `Cache-Control` line. When a filter fails open, Keycloak's own
line goes out instead, or both lines if the hand-off's line fails to settle, and the
failure is logged.

**Tests.** `e2e/guarantees.spec.ts`, "Guarantee 3" and "Guarantee 3, OIDC
logout". `e2e/logout-handoff.browser.spec.ts` checks the logout hand-off, whose
endpoint Keycloak marks `@NoCache`, for one line. `e2e/saml-handoff.spec.ts`
checks the hand-off an SP-initiated SAML sign-in ends in, for one line. The smoke
script checks the action-token hand-off and `prompt=none` for one line.

**Limit.** An edge that adds its own line breaks the guarantee; see
[what your edge must not break](../production.md#what-your-edge-must-not-break).

## 4. Every action-token spelling Keycloak routes is handed off

**Attack and mitigation.** A mail scanner or link previewer could fetch a mailed
link and spend a verify-email token before the user does. A request filter
answers a `GET` or `HEAD` of the action-token path, plain or with one trailing
slash, whose `Accept` does not ask for JSON, with the hand-off redirect (`303`)
before Keycloak sees the token. Keycloak answers spellings it rejects (encoded
characters, matrix parameters, dot segments) with 400 or 404 before the filter
acts.

**Tests.** `e2e/guarantees.spec.ts`, "Guarantee 4" (a real mailed link in each
spelling, `Accept` variants, hostile queries); `ActionTokenPathTest`,
`ActionTokenRequestFilterTest`; the smoke script. The spellings were measured
on 26.6, 26.7 and 26.8 (26.6.4, 26.7.5 and 26.8.2): the same spellings get the
same answers on all three, and only the plain path and one trailing slash are
routed.

**Limit.** The hand-off keeps a scanner from reaching Keycloak; it does not
spend the link. A scanner that runs the SPA, or asks for JSON, reaches Keycloak.
A realm with no valid login UI URL gets no hand-off. A realm without the theme
is left alone by design (`e2e/page-fallback.spec.ts`).

## 5. A filter defect leaves Keycloak's response untouched

**Attack and mitigation.** A defect in a filter would break every endpoint,
`/token` included. On any `Throwable` except `VirtualMachineError`, the response
filter restores status, headers, media type and entity as Keycloak built them,
and the request filter lets the request go on. One line is logged, without
queries or tokens, once per distinct message per server start and not at all
after a hundred.

**Tests.** Unit tests with a mocked session: `FailOpenTest`,
`TerminalResponseFilterTest`, `ActionTokenRequestFilterTest`, `BoundedLogTest`.
On a running Keycloak, `e2e/fail-open.spec.ts` breaks each filter on purpose
(a fixture in the e2e stack only) and checks Keycloak's own response, no
`X-Unstyled-*` header and one log line.

A response the filters never act on is checked the same way, against a stock
Keycloak. `e2e/passthrough.spec.ts` sends one request to Keycloak with Unstyled
and to Keycloak without it, on the same database, and compares status, every
header line in order (bar `Date`) and the body, byte for byte. It covers
`/token` (errors, and a success compared by shape and claims, as its tokens
are new each time), `/userinfo`, `/certs`, discovery, and 40 KB, 70 KB and
1 MiB HTML and 1 MiB JSON responses under `/realms/`. The stock Keycloak is
`compose/docker-compose.stock-keycloak.yml`.

**Limit.** This trades guarantee 4 for availability: if the request filter
throws, the request reaches Keycloak and a scanner can spend the token. The log
line is the only signal, so alert on it in your log pipeline; a repeating fault
logs once. The `form_post` parse reads at most 64 KiB; a larger page is left as
Keycloak sent it and logged.

## 6. A payload never discloses more than its page needs

**Attack and mitigation.** The JSON could carry more than the equivalent HTML
page embeds, such as a submitted password echoed back. Each page builder copies
documented fields through an allowlist. `formData`, the echo of a submission,
drops any key containing `password`, `secret`, `token` or `credential`. The TOTP
setup builder alone emits `totpSecret`, the secret Keycloak generated, as
Keycloak's own page embeds it.

Mechanism: the hand-off saves a page's messages in an existing auth session so
the SPA's fetch can show them once. The note is bounded (five messages, five
parameters each, 2048 bytes), expires after 60 seconds, belongs to one step and
holds no rendered text.

**Tests.** `npm run check:payloads` validates every payload the e2e suite
recorded against the schema and the message rules, and fails on a payload it
could not record.
`e2e/contract.ts` rejects a `formData` that echoes `password`,
`password-confirm`, `secret`, `credentialId` or `totpSecret`;
`login-flow.spec.ts` checks a failed login's `password` field has no value.
`JsonValueSanitizerTest` covers the `password`, `secret`, `token` and
`credential` keys, matched case-insensitively;
`CarriedMessagesTest` the note.

**Limit.** The schema allows extra properties, and no test fails on an extra
field: the builders' allowlists hold that line by construction.

## What the filters cost

Both filters see every request under `/realms/`, `/token` included, and most
return at their first check: the request does not accept JSON, the path is not
under `/realms/`, or the status is not one they translate. The cost is measured
against a stock Keycloak (the same version and database, without Unstyled) on
the e2e stack, on Keycloak 26.8.2. Each sample sends one request to each side,
back to back, alternating which goes first. There are 300 samples a side after
50 of warm-up (600 for `/token`), and the table gives each side's median and
p95 in milliseconds.

| Step | Run | With Unstyled | Stock | Paired difference (ms), median (95% interval) |
| --- | --- | --- | --- | --- |
| `/token`, client credentials | 1 | 10.6 / 16.8 | 11.2 / 17.5 | -0.50 (-0.77 to -0.29) |
| | 2 | 8.3 / 12.0 | 8.4 / 13.2 | -0.11 (-0.26 to 0.12) |
| Login credentials, POST | 1 | 46.7 / 64.6 | 53.2 / 71.5 | -7.17 (-8.09 to -6.36) |
| | 2 | 55.8 / 83.3 | 60.2 / 92.2 | -6.54 (-8.21 to -5.11) |
| Login page, GET | 1 | 10.2 / 17.0 | 25.1 / 38.4 | -14.34 (-14.80 to -13.91) |
| | 2 | 11.8 / 20.7 | 28.3 / 50.1 | -15.73 (-16.49 to -14.62) |

The paired difference is the median, over the samples, of the time with Unstyled
minus the time without it for the two requests of one sample, with a bootstrap
interval; an interval that holds 0 is no measurable difference. The machine was
shared, so the two runs differ from each other; compare within a run. On
`/token` the paired difference is under 1 ms and never in the slower
direction. The Unstyled side is also faster on the credentials step, which is
dominated by Keycloak's password check and where the filter answers
`200 {"redirect"}` in place of a 302. A filter cannot make a request faster,
so that gap comes from the two Keycloak processes differing, not from Unstyled;
the measurement shows no cost, not a gain. The login page is faster with
Unstyled because the provider builds JSON where the stock Keycloak renders
HTML, which is not a filter's work. The filters add no cost the measurement can
see, so no regression threshold is set.

To repeat it, run these from the repository root. The script is manual and
never part of CI.

```sh
(cd keycloak && ./gradlew :providers:e2e-fixtures:jar)   # the fixtures JAR the overlay mounts
export COMPOSE_FILE=compose/docker-compose.yml:compose/docker-compose.override.yml:compose/docker-compose.e2e.yml:compose/docker-compose.stock-keycloak.yml
docker compose up -d --build --wait
KEYCLOAK_URL=http://localhost:8080 KEYCLOAK_STOCK_URL=http://localhost:8081 \
  node e2e/scripts/benchmark-filters.mjs --samples 300
```

## Not covered here

These belong to Keycloak or to whoever deploys it. Unstyled adds no check or
test for them.

| Concern | Where to read |
| --- | --- |
| Forwarded-header and client-address spoofing | [Reverse proxy guide](https://www.keycloak.org/server/reverseproxy) |
| `Host` poisoning of issuer, redirect and mail links | [Hostname guide](https://www.keycloak.org/server/hostname) |
| TLS and cookie flags | [TLS guide](https://www.keycloak.org/server/enabletls) |
| Admin console and `master` realm exposure | [Reverse proxy guide](https://www.keycloak.org/server/reverseproxy#_exposed_path_recommendations) |
| CORS and Web Origins | [Server administration guide](https://www.keycloak.org/docs/latest/server_admin/index.html), OpenID Connect clients |
| Rate limiting, brute force, resource exhaustion | [Brute force attacks](https://www.keycloak.org/docs/latest/server_admin/index.html#password-guess-brute-force-attacks) for Keycloak's; the edge's own documentation |
| Client-certificate header spoofing | [Enabling client certificate lookup](https://www.keycloak.org/server/reverseproxy#_enabling_client_certificate_lookup) |
| Framing and referrer headers on the SPA | Whoever serves the SPA: [security contract](../integrator-guide.md#the-login-spa-security-contract) |
