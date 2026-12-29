# Integrator guide

How to build a login UI for Unstyled: the path from your application's OIDC
request to the final `{"redirect"}`, and what your UI has to do on the way.
The [JSON login contract](contracts/json-login-v1.md) is the reference for
every field and page. This guide does not repeat it: it says how the pieces
fit and links to the contract for the detail.

- [Status and quick start](#status-and-quick-start)
- [The whole flow](#the-whole-flow)
- [Rendering the contract](#rendering-the-contract)
- [Same-origin hosting](#same-origin-hosting)
- [State and CSRF](#state-and-csrf)
- [Errors](#errors)
- [Logout](#logout)
- [Account pages](#account-pages)
- [Types](#types)
- [Locale and accessibility](#locale-and-accessibility)
- [The login SPA security contract](#the-login-spa-security-contract)

## Status and quick start

**No login UI ships with Unstyled.** You write the SPA (or any web page with
script) that renders the contract. The
[client helper](../packages/client/README.md) does the plumbing for it:
fetching each step, posting forms, finishing the login and checking the URLs.
Use it unless you have a reason not to. It is not on npm yet; its
[Install](../packages/client/README.md#install) section says how to use it.
The [React example](../examples/react-login/README.md) is a small login page
on the helper, so the helper is the only code you need to read.
The fixture SPA in [`e2e/fixtures/login-ui`](../e2e/fixtures/login-ui/) is built
on the helper and renders the contract generically. It completes every
page the contract's [Page coverage](contracts/json-login-v1.md#page-coverage)
table marks `spa`, in Chromium. It is a conformance fixture and the harness
for the SPA security contract below. It is **not a theme and not a supported
UI**, and not an example to copy whole: take only the parts its README names,
and don't deploy it. The e2e stack's nginx edge serves it at `/login` so the
e2e suite and you can try the flow.
Beside it, a raw contract page (`raw.js`) drives the contract by hand, without
the helper, for anyone writing a SPA without it.

To see the flow work, follow the
[fixture's README](../e2e/fixtures/login-ui/README.md): it starts the
Compose stack, signs in as a test user and completes a one-time-password step.
To run your own SPA's dev server against the same stack, follow the client
helper's [Run it locally](../packages/client/README.md#run-it-locally).

To run a UI of your own you need:

1. Login theme `unstyled` for the realm (or a theme of yours that extends it),
   so that a request with `Accept: application/json` gets the contract.
2. A login UI URL for the realm: `UNSTYLED_LOGIN_UI_URL` on Keycloak, or the
   realm attribute `unstyled.loginUiUrl`, set to your SPA's path (`/login`), so
   browser logins are handed to it. The contract's
   [SPA hand-off](contracts/json-login-v1.md#spa-hand-off) section has the
   precedence and the rules for the value.
3. The SPA served on Keycloak's origin at that path: see
   [Same-origin hosting](#same-origin-hosting).
4. A SPA that upholds the
   [security contract](#the-login-spa-security-contract): read it before you
   write the `flow` handling in step 3 of the flow below.

The contract is versioned (`json-login-v1`).

## The whole flow

Your application starts an ordinary OIDC request. The SPA only drives the
login steps in between, and your application finishes the flow.

1. **The application sends the browser to the authorization endpoint** on
   Keycloak's origin, `/realms/<realm>/protocol/openid-connect/auth?...`,
   exactly as it would without Unstyled. Any OIDC client library does this. The
   same holds for the other starting points: registration, the logout endpoint
   (see [Logout](#logout)) and email links.
2. **Keycloak answers `303` to `<login UI path>?flow=<path>`.** The provider
   does this when the request was a browser navigation (its `Accept` includes
   `text/html` and lists no explicit JSON type, `application/json` or `+json`)
   and the contract can complete the page. Only a `200` page is handed off; a
   page with an error status stays Keycloak's own. `<path>` is the path and
   query of Keycloak's login-step URL. It starts with
   [the realms path](contracts/json-login-v1.md#urls-a-spa-acts-on) (`/realms/`,
   or `/auth/realms/` under `--http-relative-path=/auth`). Read it with
   `URLSearchParams`, not by splitting the string: it carries its own query.
   The response carries Keycloak's auth-session cookies. A request that asks for
   JSON, even as `text/html, application/json`, is never redirected: it gets
   the contract directly.
3. **The browser loads the SPA** from Keycloak's origin. The SPA validates
   `flow` (see the [security contract](#the-login-spa-security-contract)) and
   fetches it with `Accept: application/json`, following redirects. The answer
   is a contract payload, for example `page: "login"`.
4. **The SPA renders the payload and the user submits it.** The SPA POSTs the
   fields, form-encoded and again with `Accept: application/json`, to the
   payload's `actionUrl`. The answer is the next payload: another step (an MFA
   code, a required action, consent), or the same step again with its errors.
   The SPA repeats step 4 for every payload.
5. **A terminal payload ends the login.** `{"redirect": "<url>"}` means
   navigate the top-level browser to the URL, usually the application's
   `redirect_uri` with `code` and `state`. `{"formPost": {"url", "fields"}}`
   (the client uses `response_mode=form_post`) means submit a top-level POST
   to `url` with `fields` as hidden inputs. See
   [Terminal-step translations](contracts/json-login-v1.md#terminal-step-translations),
   and check the URL's scheme first (see the
   [security contract](#the-login-spa-security-contract)).
6. **The application exchanges the code** at the token endpoint, as in any
   authorization code flow. The SPA never sees a token, and neither does the
   translation: it only carries the code to the browser, with
   `Cache-Control: no-store`.

The first payload can already be terminal: the user may have signed in in
another tab since the hand-off, so the SPA's first fetch answers
`{"redirect"}`. Handle every payload the same way and the SPA needs no special
case.

The first payload can also carry a message that Keycloak set only on the page
the browser first asked for, such as a verification mail's resend refused
inside its cooldown. It arrives once, in `messages` or `fieldErrors` like any
other, so render from the step's first response and do not fetch it
again: a second fetch (a remount, a development double effect, a retry) gets no
message. Keep the first response in memory, such as a module-level promise.
The bounds the provider applies to a carried message are in the
[contract](contracts/json-login-v1.md#spa-hand-off).

A login can also leave the SPA and come back: identity-provider logins and
[email action-token links](contracts/json-login-v1.md#email-action-token-links)
are top-level navigations, and the provider hands the resulting step to the SPA
again.

## Rendering the contract

Read the envelope first, then act on what the payload says rather than on the
page name. [Common response envelope](contracts/json-login-v1.md#common-response-envelope)
lists every field. Read it in this order:

1. **`contractVersion`.** If it is present and not one the SPA supports,
   don't interpret the payload: see [Errors](#errors). A payload without it is
   `json-login-v1`.
2. **Terminal shapes**: `redirect` and `formPost`, described in
   [the flow](#the-whole-flow). They come from the filters in the provider JAR,
   carry no `contractVersion`, and must pass the scheme check before the SPA
   navigates to them.
3. **`handoff`.** `"spa"`: the payload has everything the step submits.
   `"browser"`: send the browser to `browserUrl`, or show `messages` when
   there is none. See [SPA hand-off](contracts/json-login-v1.md#spa-hand-off).
4. **`messages` and `fieldErrors`**: see [Errors](#errors).
5. **The page's content**: `title` for the heading (it can contain HTML:
   [show it as text or sanitize it](contracts/json-login-v1.md#titles-can-contain-html)),
   then `form`, `links`, and the page-specific blocks. On an `info` page
   with `titleFromMessages: true`, the title repeats the text of `messages`.
   Keycloak's own page shows that text twice; yours can
   [show it once or twice](contracts/json-login-v1.md#when-the-title-is-the-message).

**Forms.** `form.fields` is the whole form. Render each `Field` by its `type`
(`text`, `password`, `hidden`, `checkbox`, `select`, `radio` and so on; see
[`Field`](contracts/json-login-v1.md#field)) and take names, labels, defaults and
constraints from it. Don't hard-code field names: the same page alias carries
different fields in different steps (`otp` asks for `otp` when challenging and
for `totp` when setting up).

Submit a form as follows:

- Send every control's value under its `name`, as a browser form would:
  `hidden` fields with their `value` unchanged, a `checkbox` only when checked,
  a `multivalued` field once per value. Leave out `readOnly` fields.
- Add the pressed button. The primary button sends `form.submitName` and
  `form.submitValue` when they are set. Each entry of the page's
  **`secondaryActions`** (consent's "No", "Try Another Way", "Cancel") is
  another submit button, `{ name, type: "submit", label, value }`, and sends
  `name=value` along with the fields.
- `form.method` is `POST`, except `GET` for device-code entry: the fields go in
  the query string of `actionUrl`.
- POST to `actionUrl`, the field set encoded as
  `application/x-www-form-urlencoded`.
- Submit one request at a time. A second POST with the same `session_code`
  races the first.

**Your own wording.** Titles, labels and button texts come already worded, in
the user's language. To write your own, match on the message key beside it
(`titleKey`, `labelKey`, `submitLabelKey`) together with `page`, and fall back
to the text for a key you don't know. See
[Message keys for labels and titles](contracts/json-login-v1.md#message-keys-for-labels-and-titles).

**Pages without a form.** The result pages and a few steps (`verify-email`, the
identity-provider linking mail page) continue through `links`:
`{ type, url, label }`. Render each as a plain anchor. Following a link is a
top-level navigation the user chooses, never a `fetch`, because a link such as
`proceed` can be a one-time action-token URL. See
[Links](contracts/json-login-v1.md#links). An empty `links` means the flow is
over.

**Pages with more than a form.** Some pages carry data the SPA must act on
beyond rendering fields. Two examples are the WebAuthn and passkey blocks (run
the browser's WebAuthn API and put the result in the form's fields) and
`saml-post-form` (a top-level POST to the service provider). The contract's
[page-specific sections](contracts/json-login-v1.md#page-specific-field-details)
describe each.

**Which pages exist.** The contract's
[Page coverage](contracts/json-login-v1.md#page-coverage) table lists every page
alias, its `handoff` and the tests that cover it. This guide keeps no list of
its own: a CI check (`npm run check:page-coverage --workspace
@sofired/unstyled-e2e`) keeps that table equal to
`packages/contract/schema/spa-page-aliases.json`, the list of pages the provider
hands to a SPA. A page the fixture completes is a page the table lists.

**Unknown fields.** Ignore fields you don't know: additive changes don't
change `contractVersion`
([Versioning](contracts/json-login-v1.md#versioning-and-compatibility)).

## Same-origin hosting

The login SPA must be served from Keycloak's origin. Keycloak sends no CORS
headers on its login pages, so a SPA on another origin can't read the
responses to its `fetch` calls. There is no supported cross-origin mode. Do not
try to work around it with a client's Web Origins: they apply to Keycloak's API
endpoints (token, userinfo, logout and the like), not to login pages.

Your edge, the load balancer or CDN in front of Keycloak, routes the login UI
path (`/login`, say) to wherever the SPA is hosted and everything else to
Keycloak, so browsers see one origin. Set the login UI URL to that path. The
SPA's host sends the [security headers](#the-login-spa-security-contract)
itself, because Keycloak never sees these responses. For development, the e2e
stack's nginx edge, [`e2e/edge/nginx.conf`](../e2e/edge/nginx.conf), is the
smallest example of this: it serves the fixture at `/login` and sends the rest
to Keycloak. It is not a deployment.

Unstyled can't check that your edge routes the login UI path: a missing route
is a failed page load at that path. The rest of the
edge (forwarded headers, which paths to expose, TLS) is Keycloak's and the
deployer's: see Keycloak's
[reverse proxy guide](https://www.keycloak.org/server/reverseproxy).

## State and CSRF

The SPA is stateless. It holds no token and no CSRF value, and it stores
nothing between pages.

- **Keycloak keeps the state.** The login's progress lives in Keycloak's
  auth session, found through the auth-session cookies Keycloak sets
  (`AUTH_SESSION_ID`, `KC_RESTART`; the browser keeps them and sends them with
  same-origin requests). The cookies are `HttpOnly`: the SPA never reads them.
- **Keycloak binds each step.** `session_code`, `execution` and `tab_id` ride
  in the `actionUrl` and, where the template has them, in hidden fields. The
  SPA's whole CSRF duty is to submit the hidden fields exactly as given and to
  send them only to an `actionUrl` it received in a response. It makes up no
  value and keeps none. The `session_code` is what binds a submit to the step,
  and a page on another origin cannot read it, because Keycloak sends no CORS
  headers on login pages.
- **A reload resumes the login.** Fetching the same `flow` URL renders the
  current step again; the SPA keeps nothing that a reload would lose. An email
  action-token link is the exception, and Keycloak decides when it is spent. A
  reset-password link is spent when the password is set, so a second fetch
  before then renders the same step and one after gets a bare
  `{ "error": ... }`. A verify-email link is never spent: until it expires, a
  fetch confirms the address (or renders a confirm step whose `proceed` link
  does), and a later fetch gets an `info` page saying the address is already
  verified. The SPA removes an action-token `flow` from the address bar before
  fetching it
  ([Email action-token links](contracts/json-login-v1.md#email-action-token-links)).
- **Lifetimes are Keycloak's.** How long an auth session and its steps stay
  valid is set by the realm (Realm settings, Sessions: the login timeout and the
  login action timeout). Unstyled sets no lifetimes of its own. When a session
  has run out, Keycloak answers in one of two ways. With a usable session cookie
  it renders the **`expired`** page, whose `restart` link starts the login again
  and whose `continue` link tries the current step. Without the cookie it
  answers a bare `{ "error": "<message>" }` (see [Errors](#errors)), and the
  user starts again from the application. Show an `expired` page's links as
  anchors like any other: following `restart` is a navigation, and the provider
  hands the new login to the SPA.

## Errors

Check each of these. The first group arrives in an ordinary contract payload,
the second as Keycloak's own answers, the third from whatever sits in front of
Keycloak.

**In the payload**

| What | What the SPA does |
| --- | --- |
| `messages` | Show each entry's `text` above the form, styled by its `type` (`error`, `warning`, `info` or `success`). When `titleFromMessages` is `true`, the title repeats their text: [skip them or show both](contracts/json-login-v1.md#when-the-title-is-the-message). |
| `fieldErrors` | Show each entry's `text` beside the field with that name. Every name is a visible field in `form.fields`, and no error is also in `messages`. |
| A message's `key` | Match on it to show your own wording, and fall back to `text`. See [Messages and errors](contracts/json-login-v1.md#messages-and-errors). |
| `handoff: "browser"` with `browserUrl` | The realm falls back to Keycloak's HTML for a step the contract has no form for. Check `browserUrl` as the [security contract](#the-login-spa-security-contract) says, then navigate the top-level browser to it. |
| `handoff: "browser"` without `browserUrl` | There is no safe URL to re-render the step. Show `messages`; the user starts again from the application. |
| `page: "unavailable"` with `error` `unsupported_page` or `incomplete_page` | The provider couldn't give a complete page and the realm does not fall back to HTML. Show why (`pageAlias` names the page) together with `messages`. There is no form and nothing to continue. See [Page fallback](contracts/json-login-v1.md#page-fallback). |
| `page: "unavailable"` with `error: "render_failed"` | The provider's own 5xx: rendering the JSON failed. It has a 5xx status and this JSON body, and doesn't depend on the realm's fallback. Read the body before treating the status as a gateway error; show that the step can't be shown right now and let the user start again from the application. |
| An unknown `contractVersion` | A breaking change the SPA can't read. Don't render or submit anything from the payload, and follow no `redirect` or `formPost` in it. Go to its `browserUrl` if there is one (same checks as any `browserUrl`), otherwise show an error naming the version. See [Unknown contract versions](contracts/json-login-v1.md#unknown-contract-versions). |

**Not a contract payload**

| What | What the SPA does |
| --- | --- |
| A bare `{ "error": "<message>" }` from Keycloak, with no `contractVersion` | Keycloak rejected the request outright: an expired or invalid email link, an unknown client or redirect URI, a login action whose auth-session cookie is missing. Show the message. There is nothing to continue from, and the user starts again from the application. See [Keycloak's error responses](contracts/json-login-v1.md#keycloaks-error-responses). |
| HTML (`text/html`) where the fetch asked for JSON, on a login path | The realm's login theme isn't `unstyled` or a theme that extends it, so Keycloak rendered its own page. A deployment error that retrying won't fix: show a generic failure and tell whoever runs the deployment. See [Page fallback](contracts/json-login-v1.md#page-fallback). |

**From the edge or the network.** Your edge, a CDN or the browser can answer
with a `502`, a `504`, an HTML error page or an empty `431` (request headers too
large: Keycloak's cookies for several realms, or other applications' cookies on
the same host, add up, so tell the user to clear the site's cookies). None of
these is a contract payload. Branch on a JSON body and its `contractVersion` or
`error`, not on the status alone, and treat any error status without one as a
generic failure with a retry. After a failed POST, don't assume the step wasn't
taken: re-fetch the step and render what Keycloak returns, or have the user
start again from the application.

Map these cases to your own wording.

## Logout

A browser navigation to the realm's logout endpoint,
`<realms path><realm>/protocol/openid-connect/logout`, is handed to the SPA
like a login page: Keycloak answers `303` to
`<login UI path>?flow=<URL-encoded logout path and query>`, so Keycloak's own
confirmation page never shows. The match is that exact path. The application
sends the user there as it would without Unstyled, with `client_id`, and
`post_logout_redirect_uri` and `state` if it wants them. The SPA can also be
sent there directly:

```text
<login UI path>?flow=<URL-encoded <realms path><realm>/protocol/openid-connect/logout?client_id=...&post_logout_redirect_uri=...>
```

The SPA treats it like any other `flow`, with the same checks (so the realms
path applies here too): validate, fetch with `Accept: application/json`,
render.

The logout button now lives on the SPA's page, so send the anti-framing headers
from [The login SPA security contract](#the-login-spa-security-contract) on it
too. The whole logout query is copied into `flow` (a long `id_token_hint`
included), so the SPA's edge must accept long request lines.

### Logout through the SPA

The steps are:

1. **`logout-confirm`.** Keycloak asks for confirmation when the request has no
   `id_token_hint`. Render it and let the user press the button; don't submit
   it on load. Keycloak asks so that a link or an image tag on another site
   can't log a user out, and an SPA that submits on load gives that protection
   up. On the button, submit the form as usual: its hidden `session_code` and
   `confirmLogout=Log out`.
2. **The end of the logout.** Depending on the clients in the session, the
   answer is either `{"redirect"}` to the application's
   `post_logout_redirect_uri`, or a `frontchannel-logout` result page. For
   the latter, load each `frontChannelLogout[].url` in a hidden iframe (they are
   the clients' own URLs, on their origins; check they are `http(s)`), then
   follow its `back-to-application` link. The fixture waits for each frame, at
   most five seconds, then navigates.
3. **`state`.** The application's `state` parameter belongs to the logout
   request and Keycloak appends it to the post-logout redirect; the fixture
   SPA carries it only by following that redirect, and keeps none of its own.
   The e2e suite asserts the round trip for a SAML single logout: `state` comes
   back on the redirect, in a browser and as the JSON client's `{"redirect"}`.

### `id_token_hint`

**`id_token_hint` skips the confirmation.** A logout request that carries a
valid `id_token_hint` ends the session and redirects at once, with no
`logout-confirm`. A URL that carries the token logs the user out without
asking, so build one only in code that means to log the user out, with a token
from the current SSO session.

### SAML single logout

SAML single logout is covered in the
[SAML support matrix](architecture/saml-support-matrix.md#single-logout). To
end one in your SPA:

1. Send `post_logout_redirect_uri` with `client_id` or `id_token_hint` (and
   `state`, if you use one). With `client_id`, go through the flow above. With
   `id_token_hint`, use a top-level navigation, with a token from the current
   SSO session.
2. Register the URI on the OIDC client, under Valid post logout redirect URIs,
   for every origin the SPA is served from.
3. Leave that client's logout confirmation (`logout.confirmation.enabled`) off,
   which is the default. It is not the `logout-confirm` page the SPA submits
   in step 1 of the flow above.
4. Serve a page at that URI that renders without a `flow`, as the fixture SPA
   does at `/login?loggedout=1`.

Keycloak runs the SAML hops, then redirects to the URI. What was tested is in
[Ending a SAML logout in the SPA](architecture/saml-support-matrix.md#ending-a-saml-logout-in-the-spa).
An `id_token_hint` from an earlier session was not run: Keycloak may show its
logout confirmation, and what the SPA sees then wasn't checked.

### The end of a logout

At the end of a logout, the SPA at that URI should:

- compare `state` with the one you stored and, on a mismatch, act on nothing
  in the URL; an SPA that stores none, like the fixture SPA, ignores it.
  Either way, never render `state` (the fixture SPA shows it only so the
  tests can read it);
- clear its client-side session state;
- remove `state` from the address bar with `history.replaceState`;
- treat the URL as proof of nothing about the server session, and never as a
  redirect target;
- offer a way to sign in again.

## Account pages

Account pages are your application's; the login SPA doesn't build them, and
there is no JSON contract for them. The Account REST API
(`/realms/<realm>/account/*`) is Keycloak's own, and Keycloak enforces
authorization, so a SPA that holds an access token for it calls it as it would
call Keycloak, with the CORS headers Keycloak sends following each client's Web
Origins. No e2e test covers it.

## Types

The contract has a JSON Schema
([`json-login-v1.schema.json`](../packages/contract/schema/json-login-v1.schema.json)) and
TypeScript types generated from it, checked in at
[`packages/contract/src/json-login-v1.ts`](../packages/contract/src/json-login-v1.ts):
`JsonLoginPayload` is every page, discriminated on `page`, and `TerminalStep` is
the `redirect` and `formPost` bodies. They are types only. A client in this
repository depends on `@sofired/unstyled-keycloak-contract`; the package is
private and not published, so a client outside it reads the schema
(`json-login-v1.schema.json`), writes its own types, or uses the client helper,
which bundles them. See
[TypeScript types](contracts/json-login-v1.md#typescript-types).

[`packages/client`](../packages/client/README.md) is a browser helper that loads,
submits and finishes login steps. It checks `flow`, `actionUrl`, `browserUrl`,
the terminal URLs and the page's links as the
[security contract](#the-login-spa-security-contract) requires. The helper is
not on npm yet. Each release publishes it as
`@sofired/unstyled-keycloak-client`, at the release's version, for
`npm install @sofired/unstyled-keycloak-client`. Until then its
[Install](../packages/client/README.md#install) section says how to use it.
The [React example](../examples/react-login/README.md) shows it in use.

## Locale and accessibility

**Locale: Keycloak picks the language; the payload reports it.** The texts in a
payload (titles, labels, messages, field errors, link labels) are Keycloak's own resolved
strings, in the language Keycloak picked for the page. When the realm has
internationalization enabled, the payload's `locale` block names that language
and lists the realm's locales with a URL that switches to each. Your SPA:

- sets `lang` on the document from `locale.current`, and `dir="rtl"` when
  `locale.rtl` is true;
- builds a language switcher from `locale.supported`, and shows none when the
  page has no `locale` block;
- checks each `url` as it checks an `actionUrl`, because the client helper
  does not check them, and shows an entry without a usable `url` as plain
  text;
- expects `current` to be missing from `supported` now and then, and compares
  tags ignoring case.

The rules, and the `url`s Keycloak leaves out, are in
[Locale](contracts/json-login-v1.md#locale). To switch, your SPA can fetch the
`url` as JSON, as the contract describes, or navigate to it: Keycloak sets
`KEYCLOAK_LOCALE` and hands the browser back to the SPA with a new `flow` in
that language.

The fixture navigates. It draws the switcher from `locale.supported`, links
each entry whose `url` passes the `actionUrl` check and carries no
action-token path or `key` or `token` parameter, shows any other entry as plain
text, and marks the entry for `current` with `aria-current`. Without the block
there is no switcher, and `lang` and `dir` stay as in `index.html`. The
fixture has English text of its own for the few things the payload sends no
text for, such as the labels in the X.509 confirmation, and its error messages
are the client helper's fixed English sentences, such as the one for an
`unavailable` step.

**Accessibility is your SPA's; the fixture is not reviewed.** It has labelled
controls and an `alert` role on its error area, and no focus management or
screen-reader review. Don't treat it as an accessible model.

## The login SPA security contract

A login SPA is a cooperating but separate component. It **must** uphold this
contract. In `e2e/fixtures/login-ui`, the fixture SPA meets it through the
client helper, and the raw contract page (`raw.js`) meets it by hand, with the
one difference noted under the scheme check; the e2e suite runs the same
security checks against both. The SPA accepts `flow`
only as a path under the realms path on its own origin, and posts credentials
only to URLs from Keycloak's responses.

The [client helper](../packages/client/README.md) does each of these checks
for you, except the response headers, which come from whatever serves the SPA.
Without the helper, your SPA does each of them itself.

- **Check every URL before you act on it.** The contract's
  [URLs a SPA acts on](contracts/json-login-v1.md#urls-a-spa-acts-on) table is
  the one statement of the rules for `flow`, `actionUrl`, `browserUrl`, links
  and terminal URLs. An absolute or off-path `flow` is an attacker trying to
  make the SPA POST credentials to their server: reject it.
- **Only ever POST to an `actionUrl` that came back in a response body from
  Keycloak**, never one derived from a URL parameter.
- **Check the scheme of a terminal URL before navigating or posting to it.**
  The rule is the contract's: refuse `javascript:`, `data:`, `vbscript:`,
  `blob:` and `file:`, and allow every other scheme, because a native
  application's `redirect_uri` uses a custom one. Unstyled does not apply the
  rule, so your SPA must. The raw contract page is stricter and accepts only
  `http(s)`: do not copy that check if you serve native applications.
- **Let `fetch` follow redirects.** Keycloak redirects within its `/realms/`
  tree between steps (for example to a pending required action). Fetching with
  `redirect: "manual"` yields an empty opaque response in browsers and breaks
  those logins.
- **Render only `handoff: "spa"` pages**; for `"browser"` pages (a realm that
  falls back to Keycloak's HTML), navigate to `browserUrl` and let Keycloak
  render the step. Show the `unavailable` page's error rather than a form.
- **Send anti-framing and referrer headers on every response, and
  `Cache-Control: no-store` on the HTML document.** The page holds a credential
  form and its URL carries Keycloak's `session_code` in `?flow=`:

  ```text
  X-Frame-Options: DENY
  Content-Security-Policy: frame-ancestors 'none'
  Referrer-Policy: no-referrer
  X-Content-Type-Options: nosniff
  Cache-Control: no-store   # the HTML document only
  ```

  Your hashed JS and CSS assets can keep their normal caching. Unstyled doesn't
  host the SPA, so these come from whatever serves it: your edge or CDN (see
  [Same-origin hosting](#same-origin-hosting)). The e2e fixture's are in
  `e2e/edge/login-headers.conf`. A page with a credential form also deserves a
  `script-src` policy: see MDN's
  [Content Security Policy guide](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CSP).
  If that policy sets `form-action`, include the origins of your applications'
  `redirect_uri`s and SAML assertion consumer URLs: a `formPost` or SAML
  hand-off posts there, and a browser that blocks the post shows no error.

The fixture also holds to these rules, which the contract states where they
belong: read `contractVersion` first and don't interpret an unknown one;
follow a link only as a top-level navigation, never with `fetch`; show text
from a payload as text, never as unsanitized markup (`title` and `terms.text`
may contain HTML); and remove an action-token `flow` from the address bar before
fetching it.
