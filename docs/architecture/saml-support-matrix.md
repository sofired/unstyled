# SAML support matrix

SAML support is whatever Keycloak supports: every SAML endpoint under
`/realms/*/protocol/saml` is Keycloak's own. Unstyled adds two things on top.
The provider renders the SAML POST-binding auto-submit page as the
`saml-post-form` JSON page, so the login SPA can complete the POST binding
without parsing HTML. The response filter turns a redirect that leaves
`/realms/` (a redirect-binding logout reply, a post-logout redirect) into
`{"redirect"}` for a JSON client.

Every row below is served by Keycloak. Only the first table is proven by tests;
the second lists what should work because Unstyled changes none of it, but no
test exercises it yet.

## Tested end to end

| Capability | Test | Notes |
| --- | --- | --- |
| IdP-initiated SSO (`/realms/{realm}/protocol/saml/clients/{name}`) | `e2e/saml.spec.ts`, `e2e/saml.browser.spec.ts` | Login through the SPA, then the SAMLResponse is delivered to the SP's ACS. |
| SP-initiated SSO, HTTP-Redirect binding (`GET /realms/{realm}/protocol/saml`) | `e2e/saml-handoff.spec.ts` | A browser is handed to the login SPA with a `303`: a path-only `Location`, one `no-store` line, no `X-Unstyled-*` header. A JSON client gets the `login` page. |
| SP-initiated SSO, HTTP-POST binding (`POST /realms/{realm}/protocol/saml`) | `e2e/saml-handoff.spec.ts` | Keycloak redirects the POST to its login action; the browser's next request gets the same hand-off. |
| SAML response POST binding to the SP ACS | `e2e/saml.spec.ts`, `e2e/saml.browser.spec.ts` | Keycloak's auto-submit page is rendered as the `saml-post-form` JSON shape; the SPA (or a JSON client) posts it to the ACS. |
| SP-initiated SLO, POST and redirect bindings, with `RelayState` | `e2e/saml-logout.spec.ts`, `e2e/saml-logout.browser.spec.ts` | See [Single logout](#single-logout). A JSON client sees each hop; in a browser, Keycloak's own pages carry the exchange and the SPA sees none of it. |
| IdP-initiated SLO (realm logout with SAML clients in the session) | `e2e/saml-logout.spec.ts`, `e2e/saml-logout.browser.spec.ts` | For a JSON client, each SAML client's `LogoutRequest` arrives as `saml-post-form` carrying `SAMLRequest`; a browser SPA that starts the logout through its flow route gets only the first, and Keycloak's own pages carry the rest; with `id_token_hint`, they carry all of them (see [Single logout](#single-logout)). |
| Logout from the realm's logout endpoint with `post_logout_redirect_uri` and `state`, SAML clients in the session | `e2e/saml-logout.spec.ts`, `e2e/saml-logout.browser.spec.ts` | Keycloak runs the SAML hops, then redirects to the URI with `state`; same on 26.6 and 26.8. See [Ending a SAML logout in the SPA](#ending-a-saml-logout-in-the-spa). |
| SAML back-channel logout | `e2e/saml-logout.spec.ts` | Keycloak's server-to-server `LogoutRequest` reaches an SP behind the compose network. |
| SLO failure cases | `e2e/saml-logout.spec.ts` | Artifact binding, a redirect request that is not deflated, no SAML message, a `LogoutResponse` when no logout is in progress, and (26.8, for a client with signatures off) a `LogoutRequest` with no SSO cookie all answer `400`. A missing `RelayState` is not an error. |

## Keycloak's own, untested

| Capability | Notes |
| --- | --- |
| IdP metadata (`GET /realms/{realm}/protocol/saml/descriptor`) | Keycloak's own endpoint; Unstyled does not touch it. |
| SLO with a signed `LogoutRequest` (`saml.client.signature` true) | Not tested: the e2e SAML clients do not require client signatures, and Unstyled never reads the message, so signature checking is Keycloak's. |
| SLO over the artifact binding | Rejected for a client without `saml.artifact.binding`; the enabled case is not tested. |
| Artifact binding | Unstyled does not restrict bindings; availability follows the Keycloak client configuration. |

## Single logout

SLO is ordinary `/realms/*/protocol/saml` traffic; Unstyled keeps no SAML
session state and adds no route. The tests use the relying-party fixture
(`e2e/fixtures/relying-party/server.mjs`) as the SP: it builds a
`LogoutRequest` for a user it has seen at `/acs`, answers one with a
`LogoutResponse`, and records every logout message at `/slo-log`. The realm
import has four SAML clients for this: `saml-test-client` (POST binding
forced), `saml-peer-client` (a second front-channel client), `saml-redirect-client`
(redirect binding only) and `saml-backchannel-client` (front-channel logout off).

What the tests establish:

- **Front-channel.** For SAML, Keycloak's front-channel logout is the SAML
  exchange itself: it asks each other SAML client to log out through the
  browser. The OIDC `frontchannel-logout` page is a separate case, covered by
  `e2e/frontchannel-logout*.spec.ts`; the SAML exchange does not use it, so the
  "browser" hand-off of that page does not apply here. The hops, and who
  sees them as `saml-post-form`:
  - *A JSON (fetch-driven) client* sees every hop as `saml-post-form`, `handoff:
    "spa"`, and loops: one page with `samlPost.SAMLRequest` (and `relayState`
    when there is one) per other SAML client, each answered by posting that
    SP's `LogoutResponse` to `/realms/{realm}/protocol/saml`; then, for an
    SP-initiated logout, the page with `SAMLResponse` for the initiating SP
    (for a logout started at the realm's logout endpoint there is no initiating
    SP, and the last hop is an `info` page, "You are logged out", when the
    logout has no `post_logout_redirect_uri`). This holds
    for POST and redirect `LogoutRequest`s. `RelayState` round-trips unchanged.
    A client that takes only the redirect binding gets its `LogoutResponse` as a
    redirect, which a JSON client receives as `{"redirect": ...}`.
  - *A browser* (observed with the fixture SPA, KC 26.8.2, and
    26.6.4 for the logouts with a `post_logout_redirect_uri`): the SPA sees only
    a hop it fetches itself. In an SP-initiated logout the SP's `LogoutRequest`
    is a top-level POST (or GET) to Keycloak, and every page that comes back,
    the other client's `SAMLRequest` and the final `SAMLResponse`, is Keycloak's
    own HTML auto-submit page; no request reaches the SPA. In a logout the SPA
    starts at the realm's logout endpoint, the confirmation is the SPA's fetch,
    so the first SAML client's `SAMLRequest` reaches it as `saml-post-form`;
    the SP's `LogoutResponse` is then a top-level POST, and each later page,
    including the closing "You are logged out" (with no
    `post_logout_redirect_uri`), is Keycloak's HTML. The browser tests pin this
    and that the logout completes either way.
  - **Known limitation:**
    a browser SPA cannot take over a SAML logout once the SP's message arrives
    by browser POST or GET, because the provider hands a Keycloak page to the SPA
    only when it carries a flow the SPA can resume by GET. An application that
    needs the SPA to render every hop must drive the exchange with fetch, as a
    JSON client does. What is solved: a logout with a registered
    `post_logout_redirect_uri` ends in the SPA, through a redirect (see
    [Ending a SAML logout in the SPA](#ending-a-saml-logout-in-the-spa)). What
    is still open: the SPA cannot render the middle hops, and with no redirect
    URI the logout ends on Keycloak's page.
- **Reply binding.** The POST binding is forced when `saml.force.post.binding`
  is on and the client has a POST SLO URL; otherwise Keycloak answers in the
  request's binding. Tested: a POST or redirect request to a force-POST client
  is answered by POST page, and a redirect request to a redirect-only client is
  answered by redirect. A POST request to a client that is not force-POST is
  untested.
- **Back-channel.** A client with front-channel logout off is sent the
  `LogoutRequest` by Keycloak itself (a form POST of `SAMLRequest`), during
  either kind of logout, with no page for the SPA. Keycloak's container cannot
  reach the host the e2e run starts the fixture on, so that client's SLO URL
  is a second copy of the fixture in `compose/docker-compose.e2e.yml` (`saml-sp`,
  published on `SAML_SP_HOST_PORT`, default 4002).
- **Unsigned `LogoutRequest`.** Keycloak accepts an unsigned `LogoutRequest`
  from `saml-test-client` (`saml.client.signature: false`) and ends the
  session. It also ignores the request's `SessionIndex` when choosing what to end:
  the session is the one in the user's SSO cookie.
  Without that cookie, for a client with `saml.client.signature` off, the
  minors differ: Keycloak 26.8 answers `400` and ends nothing; Keycloak 26.6
  ends the session the `SessionIndex` names and answers with a success
  `LogoutResponse` (so an unsigned request with a known `SessionIndex` ends
  that session there, Keycloak's behaviour). A client that requires signatures
  gets a check that the `SessionIndex` belongs to it instead. 26.7 was not
  recorded; the test accepts either outcome there.
- **Failures.** Keycloak answers `400` with `{"error":"Invalid Request"}`
  (not a contract page) for: the artifact binding on a client that has it off,
  a redirect-binding request that is not deflated, a request with no SAML
  message, a `LogoutResponse` when no logout is in progress (Keycloak checks
  that the session is logging out before it looks at `RelayState`, so a bogus
  `RelayState` gets the same answer), and, on 26.8 for a client with
  `saml.client.signature` off, a `LogoutRequest` with no SSO cookie.
- **RelayState is optional.** A `LogoutRequest` or a `LogoutResponse` without
  `RelayState` is accepted; the reply carries no `relayState` and the logout
  completes. Only a `LogoutResponse` outside a logout in progress is refused,
  and not for the missing `RelayState`.

### Ending a SAML logout in the SPA

A logout that includes SAML clients ends in your SPA when it carries a
registered `post_logout_redirect_uri`. The steps are the
[checklist in the integrator guide](../integrator-guide.md#logout).

#### What the tests show (Keycloak 26.6.4 and 26.8.2)

The two minors behaved the same. The tests use an OIDC client with no
front-channel logout URL, and two SAML clients in one SSO session.

- Every SAML client got its `LogoutRequest`, and the SSO session ended.
- Keycloak's "You are logged out" page never appeared in the browser.
- With `client_id` only, the SPA starts through its flow route
  (`/login?flow=<logout path>`) and submits `logout-confirm` by fetch. It gets
  the first SAML client's `LogoutRequest` as `saml-post-form`, and Keycloak's
  own pages run the rest. The browser ends on `/login?loggedout=1&state=...`.
  No token is needed.
- With `id_token_hint`, a top-level navigation to the logout endpoint has no
  confirmation, and Keycloak's own pages run every hop. The browser ends on the
  same URL. The ID token comes from the current SSO session.
- A JSON client answers each `saml-post-form` as above. After the last SAML
  client's `LogoutResponse`, the body is only
  `{"redirect": "<the post_logout_redirect_uri, with state added>"}` (in the
  tests, `http://localhost:13000/login?loggedout=1&state=...`), and the client
  navigates there.

#### Not tested

- The client's logout confirmation on. From Keycloak's code, it then shows its
  "You are logged out" page with a link to the URI (`LogoutUtil` sets
  `pageRedirectUri` and calls `createInfoPage`), and the JSON info page turns
  that into a `back-to-application` link.
- A SAML client that refuses its `LogoutRequest` mid-chain.
- A redirect-binding client in the session.
- A session that also holds a client with a front-channel logout URL.
- An `id_token_hint` from an earlier session: not run. Keycloak may show its
  logout confirmation; what the SPA sees then wasn't checked.

#### No redirect URI

Without a `post_logout_redirect_uri`, the logout ends on Keycloak's "You are
logged out" page. Having Unstyled recognise that page and redirect is not
recommended. A provider-side redirect is possible but low priority, because
passing a redirect URI already solves it: the provider would answer that page
with a 303 to a URL the operator sets on the realm. Unchecked: that
provider-side redirect is not built or run, and neither is whether the success
message is set when it would run or which other paths reach the same page.

## The `saml-post-form` JSON shape

When the login theme in force sets `unstyledJson=true` and the request accepts
JSON, the SAML POST-binding page is returned as:

```json
{
  "page": "saml-post-form",
  "handoff": "spa",
  "samlPost": {
    "url": "<SP Assertion Consumer Service URL>",
    "binding": "POST",
    "SAMLResponse": "<base64>",
    "relayState": "<optional>"
  },
  "realm": "<realm>", "clientId": "<SAML client>",
  "messages": [], "fieldErrors": {},
  "detachedAuthSession": true
}
```

`saml.spec.ts` asserts this shape for an IdP-initiated login. A logout that
asks another SP to log out carries `SAMLRequest` instead of `SAMLResponse`;
`saml-logout.spec.ts` asserts that variant for a JSON client, which sees every
logout hop; a browser SPA sees only the hops it fetches (see
[Single logout](#single-logout)). The login SPA builds and submits a POST
form to `samlPost.url` — the JSON-driven equivalent of Keycloak's
onload-submit HTML page. Without a URL and a SAML message to post, the page is
`handoff: "browser"` instead. See
[`docs/contracts/json-login-v1.md`](../contracts/json-login-v1.md).

## Consumer guidance

- Integrate with the standard Keycloak SAML endpoints under `/realms/*` on
  Keycloak's origin exactly as you would without Unstyled.
- A login SPA must handle the `saml-post-form` page by auto-submitting the POST
  binding to `samlPost.url`; the fixture SPA in
  `e2e/fixtures/login-ui` shows the pattern.
